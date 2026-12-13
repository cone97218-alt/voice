import { hostWindow } from './env';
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
  const parts = await annotationRules(text);
  if (!parts.system.trim()) throw new Error('提示词页里一块启用的都没有：先去把「任务与铁律」那块打开');
  const modeHint =
    mode === 'voice'
      ? '【这次只做】只标注台词，不要输出任何音效行。'
      : mode === 'sound'
        ? '【这次只做】只标注音效，不要输出任何台词行。'
        : '';
  const system = modeHint ? `${parts.system}\n\n${modeHint}` : parts.system;
  const presetId = ensurePreset(PRESET_NAME, LEGACY_PRESET_NAME, annotationEntries(system, parts.afterStory));
  if (!presetId) throw new Error('柏宝绘的文字预设接口不可用（版本太旧？需要 0.6.0+）');

  const chunks = chunkStory(text);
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

  const applied = applyPlan(text, reply, format, { voices: mode !== 'sound', sounds: mode !== 'voice' });
  if (applied.voices === 0 && applied.sounds === 0) {
    throw new Error('AI 没按「原句 ⇒ 标签」的格式返回，或者一句都对不上正文；这次不要用，可以重试一次');
  }
  return {
    text: applied.text,
    channel,
    model,
    voices: applied.voices,
    sounds: applied.sounds,
    speakers: applied.speakers,
    unmatched: applied.unmatched,
  };
}

/** 标注用的 system 提示词：由用户在「提示词」页编辑的那几块拼出来，最后硬追加输出契约 */
export function annotationRules(story?: string): Promise<{ system: string; afterStory: string }> {
  return import('./prompts').then(({ PLAN_CONTRACT, annotationParts, loadBlocks, promptVars }) =>
    promptVars(story).then((vars) => {
      const parts = annotationParts(loadBlocks(), vars);
      return { system: [parts.system, PLAN_CONTRACT].filter(Boolean).join('\n\n'), afterStory: parts.afterStory };
    }),
  );
}

/* ── 自动挑音色（标注完成后让 AI 从音色库里挑） ───────────────────────── */

export interface VoicePickCandidate {
  /** 给模型看的一行：名字 · 性别 · 年龄 · 风格 */
  label: string;
}

const PICK_RULES = [
  '你在给故事里的角色挑配音音色。',
  '按角色的性别、年龄、身份、性格和说话方式挑。性别和大致年龄必须对得上（小孩不用成年人的声音，男性不用女声）；其次看气质和语气。',
  '只能从候选里选，选最接近的一个；都对不上就只输出「无」，不要硬选。',
  '只输出一行：编号｜一句话理由（例如「3｜少女音，清亮活泼，和她的性格对得上」）。不要输出别的。',
].join('\n');

/**
 * 让 AI 从候选音色里挑一个，返回 0 起的编号；「无」或解析失败返回 null。
 * 用的是另一份文字预设，不动标注预设。
 */
export async function pickVoiceWithAI(
  name: string,
  profile: string,
  candidates: VoicePickCandidate[],
  options: { channel?: 'sub' | 'main' } = {},
): Promise<{ index: number; reason: string } | null> {
  const bridge = api();
  if (!bridge?.generateText) throw new Error('没找到柏宝绘的接口：请先启用柏宝绘扩展');
  if (!candidates.length) return null;
  const list = candidates.map((candidate, index) => `${index + 1}. ${candidate.label}`).join('\n');
  const entries: PresetEntry[] = [
    { id: 'voice_pick_rule', name: '挑音色规则', enabled: true, role: 'system', kind: 'text', content: PICK_RULES, builtin: false },
    { id: 'voice_pick_ask', name: '角色与候选', enabled: true, role: 'user', kind: 'text', content: '{{request}}', builtin: false },
  ];
  const presetId = ensurePreset(PICK_PRESET_NAME, PICK_PRESET_NAME, entries);
  if (!presetId) throw new Error('柏宝绘的文字预设接口不可用（版本太旧？需要 0.6.0+）');
  const brief = `【角色】${name}\n${profile}\n\n【候选音色】\n${list}\n\n挑一个：`;
  const result = await bridge.generateText({ presetId, brief, channel: options.channel === 'main' ? 'main' : 'sub' });
  const body = clean(result?.text || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  const line = body.split('\n').map((row) => row.trim()).filter(Boolean).find((row) => /^(?:\d+|无)/.test(row.replace(/^[^\d无]*/, ''))) || '';
  const cleanLine = line.replace(/^[^\d无]*/, '');
  if (!cleanLine || /^无/.test(cleanLine)) return null;
  const index = Number(cleanLine.match(/^\d+/)?.[0]) - 1;
  if (!(index >= 0 && index < candidates.length)) return null;
  return { index, reason: cleanLine.replace(/^\d+\s*[|｜:：.、]?\s*/, '').slice(0, 80) };
}
