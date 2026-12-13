import { hostWindow } from './env';
import { maskExtraBlocks, stripExtraText } from './outgoing';
import { activeDialogueFormat } from './settings';
import { applyPlan } from './protocol';

/**
 * 调文字模型（WORK.md §11.2 / 用户 2026-12-12 定案）：**走柏宝绘（ST-BaiBai-Image）的公开接口**，
 * 自己不接模型、不读酒馆的 generateRaw。
 *
 * 为什么这么走：
 * - 柏宝绘已经有 `generateText({ presetId, brief, channel })`，副 API / 主 API 都接好了；
 * - 它的文字预设可以第三方读、改、写回（`createTextPreset` / `saveTextPreset`），
 *   所以我们能塞一份**自己的**「台词标注」预设进去，不污染用户已有的文字预设。
 *
 * 2026-12-13 修的一个大坑：柏宝绘的 `brief` 只替换预设里的 `{{request}}`，
 * 不会自己作为 user 消息发出去。我们原来只塞了一条 system 规则、没写 `{{request}}`，
 * 等于**正文根本没发给模型**——模型只能瞎编，于是每次都报「正文被改写」。
 * 现在预设固定两条：system = 标注规则，user = `{{request}}`（正文），正文后的要求再一条 user。
 *
 * 用法：`annotateReply(正文)` → 返回 `{ text, voices, sounds, speakers }`。
 * 模型只回「原句 ⇒ 标签」的行，`applyPlan()` 拿原句精确匹配插回正文。
 */

const PRESET_NAME = 'voice 台词标注';
/** v0.3.8 之前叫这个名字：老用户库里已经有一份，改个名继续用，不另建一份 */
const LEGACY_PRESET_NAME = 'voice 配音标注';
const ENTRY_NAME = '台词标注规则';
const STORY_ENTRY_NAME = '这一楼的正文';
const AFTER_ENTRY_NAME = '正文后的要求';
const PICK_PRESET_NAME = 'voice 挑音色';
const MAX_BRIEF = 12000;
const CHUNK = 3500;

interface BaiBaiImage {
  apiVersion?: number;
  listTextPresets?: () => Array<{ id: string; name: string; builtin?: boolean; output?: string }>;
  createTextPreset?: (name?: string, baseId?: string) => any;
  saveTextPreset?: (preset: any, options?: { activate?: boolean }) => any;
  getTextPreset?: (id: string) => any;
  generateText?: (request: { presetId: string; brief: string; seed?: number; channel?: 'sub' | 'main' }) => Promise<{
    text: string;
    channel?: string;
    model?: string;
  }>;
}

interface PresetEntry {
  id: string;
  name: string;
  enabled: boolean;
  role: 'system' | 'user';
  kind: 'text';
  content: string;
  builtin: boolean;
}

function api(): BaiBaiImage | null {
  const host = hostWindow as any;
  const found = host.STBaiBaiImage || (host.parent && host.parent.STBaiBaiImage);
  return found && typeof found.generateText === 'function' ? (found as BaiBaiImage) : null;
}

export function modelReady(): boolean {
  return !!api();
}

/** 标注预设的条目：规则（system）+ 正文（user，`{{request}}` 会被 brief 填上）+ 正文后的要求 */
function annotationEntries(system: string, afterStory: string): PresetEntry[] {
  const entries: PresetEntry[] = [
    { id: 'voice_annotate', name: ENTRY_NAME, enabled: true, role: 'system', kind: 'text', content: system, builtin: false },
    { id: 'voice_story', name: STORY_ENTRY_NAME, enabled: true, role: 'user', kind: 'text', content: '{{request}}', builtin: false },
  ];
  if (afterStory.trim()) {
    entries.push({ id: 'voice_after', name: AFTER_ENTRY_NAME, enabled: true, role: 'user', kind: 'text', content: afterStory, builtin: false });
  }
  return entries;
}

function sameEntries(current: any, wanted: PresetEntry[]): boolean {
  if (!Array.isArray(current) || current.length !== wanted.length) return false;
  return JSON.stringify(current.map((entry: any) => [entry?.id, entry?.name, entry?.role, entry?.content, entry?.enabled])) ===
    JSON.stringify(wanted.map((entry) => [entry.id, entry.name, entry.role, entry.content, entry.enabled]));
}

/**
 * 找到（或建一个）只有我们这几条 entry 的文字预设。
 * 老版本没有 `getTextPreset` 时，拿列表里那条记录整份写回。
 */
function ensurePreset(name: string, legacyName: string, entries: PresetEntry[]): string | null {
  const bridge = api();
  if (!bridge?.listTextPresets || !bridge.createTextPreset || !bridge.saveTextPreset) return null;
  try {
    const list = bridge.listTextPresets() || [];
    const found = list.find((preset) => preset.name === name) || list.find((preset) => preset.name === legacyName);
    if (found) {
      const detail = bridge.getTextPreset?.(found.id);
      if (sameEntries(detail?.entries, entries)) return found.id;
      if (detail) {
        detail.name = name;
        detail.entries = entries;
        bridge.saveTextPreset(detail, { activate: false });
        return found.id;
      }
      try {
        bridge.saveTextPreset({ ...found, name, entries }, { activate: false });
      } catch (error) {
        console.warn('[voice] 更新文字预设失败（音效白名单可能是旧的）', error);
      }
      return found.id;
    }
    const base = list.find((preset) => preset.builtin)?.id;
    const created = bridge.createTextPreset(name, base);
    if (!created?.id) return null;
    created.entries = entries;
    bridge.saveTextPreset(created, { activate: false });
    return String(created.id);
  } catch (error) {
    console.warn('[voice] 建文字预设失败', error);
    return null;
  }
}

/** 去掉模型爱加的代码围栏和前言（带箭头的标注行不能误删） */
function clean(raw: string): string {
  let text = String(raw || '').trim();
  const fence = /^```[a-z]*\n([\s\S]*?)\n```$/i.exec(text);
  if (fence) text = fence[1].trim();
  const firstLine = text.split('\n')[0] || '';
  if (/^(好的|以下是|这是)/.test(firstLine) && !/(?:⇒|=>|→|➡)/.test(firstLine)) {
    text = text.replace(/^[^\n]*\n+/, '');
  }
  return text.trim();
}

/** 正文太长时按段落 / 句子切成 ≤3500 字的小块；柏宝绘的 brief 最多 4000 字 */
function chunkStory(text: string, limit = CHUNK): string[] {
  const source = String(text || '').trim();
  if (source.length <= limit) return source ? [source] : [];
  const pieces: string[] = [];
  let buffer = '';
  const push = () => {
    if (buffer.trim()) pieces.push(buffer);
    buffer = '';
  };
  for (const paragraph of source.split(/\n{2,}/)) {
    if (paragraph.length > limit) {
      for (const sentence of paragraph.split(/(?<=[。！？!?…\n])/)) {
        if (buffer.length + sentence.length > limit) push();
        if (sentence.length > limit) {
          for (let at = 0; at < sentence.length; at += limit) pieces.push(sentence.slice(at, at + limit));
        } else {
          buffer += sentence;
        }
      }
      continue;
    }
    if (buffer.length + paragraph.length + 2 > limit) push();
    buffer += `${buffer ? '\n\n' : ''}${paragraph}`;
  }
  push();
  return pieces.length ? pieces : [source.slice(0, limit)];
}

export interface AnnotateResult {
  /** 插好标签的整楼正文 */
  text: string;
  channel: string;
  model: string;
  voices: number;
  sounds: number;
  speakers: string[];
  unmatched: number;
}

/**
 * 给一楼正文加配音/音效标记。返回插入后的整楼正文。
 * 模型只输出台词行 / 音效行，代码按原句匹配插回；**不再要求模型整楼重写**。
 */
export async function annotateReply(
  story: string,
  options: { format?: string; channel?: 'sub' | 'main'; soundNames?: string[]; mode?: 'voice' | 'sound' | 'both' } = {},
): Promise<AnnotateResult> {
  const bridge = api();
  if (!bridge?.generateText) throw new Error('没找到柏宝绘（百宝汇）的接口：请先启用柏宝绘扩展');
  const text = String(story || '').trim();
  if (!text) throw new Error('这一楼没有正文可标');
  if (text.length > MAX_BRIEF * 2) throw new Error('这一楼太长了（超过 24000 字），建议拆楼再标');

  const mode = options.mode || 'both';
  const format = options.format || activeDialogueFormat();
  // 按「额外剥离」把思维链/状态栏等标签剥掉再发给标注模型；原文用占位符保护，插回时原样保留
  const forModel = stripExtraText(text).trim() || text;
  const parts = await annotationRules(forModel, mode);
  if (!parts.system.trim()) throw new Error('提示词页里一块启用的都没有：先去把「任务」那块打开');
  const system = parts.system;
  const presetId = ensurePreset(PRESET_NAME, LEGACY_PRESET_NAME, annotationEntries(system, parts.afterStory));
  if (!presetId) throw new Error('柏宝绘的文字预设接口不可用（版本太旧？需要 0.6.0+）');

  const chunks = chunkStory(forModel);
  const replies: string[] = [];
  let channel = options.channel === 'main' ? 'main' : 'sub';
  let model = '';
  for (const chunk of chunks) {
    const result = await bridge.generateText({
      presetId,
      brief: chunk,
      channel: options.channel === 'main' ? 'main' : 'sub',
    });
    replies.push(clean(result?.text || ''));
    channel = String(result?.channel || channel);
    model = String(result?.model || model);
  }
  const reply = replies.join('\n').trim();
  if (!reply) throw new Error('模型没有返回内容');
  // 模型按要求对纯旁白/无音效楼层返回「无」：视为正常 0 条，不报错
  if (/^(?:无|none|无台词|无音效)[。.]?$/i.test(reply)) {
    return { text, channel, model, voices: 0, sounds: 0, speakers: [], unmatched: 0 };
  }

  const { masked, restore } = maskExtraBlocks(text);
  const applied = applyPlan(masked, reply, format, { voices: mode !== 'sound', sounds: mode !== 'voice' });
  if (applied.voices === 0 && applied.sounds === 0) {
    throw new Error('AI 没按「原句 ⇒ 标签」的格式返回，或者一句都对不上正文；这次不要用，可以重试一次');
  }
  return {
    text: restore(applied.text),
    channel,
    model,
    voices: applied.voices,
    sounds: applied.sounds,
    speakers: applied.speakers,
    unmatched: applied.unmatched,
  };
}

/** 标注用的 system 提示词：按 mode 自动跳过不相关的槽位（只标台词不发音效块，只标音效不发台词块） */
export function annotationRules(story?: string, mode: 'voice' | 'sound' | 'both' = 'both'): Promise<{ system: string; afterStory: string }> {
  return import('./prompts').then(({ PLAN_CONTRACT, annotationParts, blocksForMode, loadBlocks, promptVars }) =>
    promptVars(story).then((vars) => {
      const parts = annotationParts(blocksForMode(loadBlocks(), mode), vars);
      return { system: [parts.system, PLAN_CONTRACT].filter(Boolean).join('\n\n'), afterStory: parts.afterStory };
    }),
  );
}

/* ── 自动挑音色（标注完成后让 AI 从音色库里挑） ───────────────────────── */

export interface VoicePickCandidate {
  /** 给模型看的一行：名字 · 性别 · 年龄 · 风格 */
  label: string;
}

export interface VoicePickRole {
  name: string;
  profile: string;
}

/** 构造自动挑音色的 user 消息（供实际调用和提示词页预览共用） */
export function formatPickBrief(roles: VoicePickRole[], candidates: VoicePickCandidate[]): string {
  const roleBlock = roles.map((r, i) => `【角色 ${i + 1}：${r.name}】\n${r.profile}`).join('\n\n');
  const list = candidates.map((candidate, index) => `${index + 1}. ${candidate.label}`).join('\n');
  return `${roleBlock}\n\n【收藏音色候选列表】\n${list}\n\n请按「角色名｜编号｜一句话理由」（不合适写「角色名｜无」）逐行输出：`;
}

/**
 * 批量让 AI 一次请求为多个缺音色角色挑音色（不再每个角色单独发一次请求）。
 * 返回 `角色名 → { index, reason }`；兼容单角色只回「编号｜理由」的写法。
 */
export async function pickVoicesBatchWithAI(
  roles: VoicePickRole[],
  candidates: VoicePickCandidate[],
  options: { channel?: 'sub' | 'main' } = {},
): Promise<Map<string, { index: number; reason: string }>> {
  const out = new Map<string, { index: number; reason: string }>();
  const bridge = api();
  if (!bridge?.generateText) throw new Error('没找到柏宝绘的接口：请先启用柏宝绘扩展');
  if (!roles.length || !candidates.length) return out;
  const { loadPickPrompt } = await import('./prompts');
  const entries: PresetEntry[] = [
    { id: 'voice_pick_rule', name: '挑音色规则', enabled: true, role: 'system', kind: 'text', content: loadPickPrompt(), builtin: false },
    { id: 'voice_pick_ask', name: '角色与候选', enabled: true, role: 'user', kind: 'text', content: '{{request}}', builtin: false },
  ];
  const presetId = ensurePreset(PICK_PRESET_NAME, PICK_PRESET_NAME, entries);
  if (!presetId) throw new Error('柏宝绘的文字预设接口不可用（版本太旧？需要 0.6.0+）');
  const brief = formatPickBrief(roles, candidates);
  const result = await bridge.generateText({ presetId, brief, channel: options.channel === 'main' ? 'main' : 'sub' });
  const body = clean(result?.text || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  const roleNames = roles.map((r) => r.name);

  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•·\d.、)）\s]+/, '');
    if (!line) continue;
    const parts = line.split(/[|｜]/).map((p) => p.trim());
    if (parts.length >= 2) {
      const matchedName = roleNames.find((n) => n === parts[0] || parts[0].includes(n) || n.includes(parts[0]));
      if (matchedName) {
        if (/^无/.test(parts[1])) continue;
        const idx = Number(parts[1].match(/\d+/)?.[0]) - 1;
        if (idx >= 0 && idx < candidates.length) {
          out.set(matchedName, { index: idx, reason: parts.slice(2).join('｜').slice(0, 80) });
        }
        continue;
      }
    }
    // 只有 1 个角色时兼容旧格式「编号｜理由」
    if (roles.length === 1 && !out.size) {
      const cleanLine = line.replace(/^[^\d无]*/, '');
      if (!cleanLine || /^无/.test(cleanLine)) continue;
      const idx = Number(cleanLine.match(/^\d+/)?.[0]) - 1;
      if (idx >= 0 && idx < candidates.length) {
        out.set(roles[0].name, { index: idx, reason: cleanLine.replace(/^\d+\s*[|｜:：.、]?\s*/, '').slice(0, 80) });
      }
    }
  }
  return out;
}

/** 单角色兼容包装 */
export async function pickVoiceWithAI(
  name: string,
  profile: string,
  candidates: VoicePickCandidate[],
  options: { channel?: 'sub' | 'main' } = {},
): Promise<{ index: number; reason: string } | null> {
  const map = await pickVoicesBatchWithAI([{ name, profile }], candidates, options);
  return map.get(name) || null;
}
