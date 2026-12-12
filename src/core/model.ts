import { hostWindow } from './env';

/**
 * 调文字模型（WORK.md §11.2 / 用户 2026-12-12 定案）：**走柏宝绘（ST-BaiBai-Image）的公开接口**，
 * 自己不接模型、不读酒馆的 generateRaw。
 *
 * 为什么这么走：
 * - 柏宝绘已经有 `generateText({ presetId, brief, channel })`，副 API / 主 API 都接好了；
 * - 它的文字预设可以第三方读、改、写回（`createTextPreset` / `saveTextPreset`），
 *   所以我们能塞一份**自己的**「配音标注」预设进去，不污染用户已有的文字预设。
 *
 * 用法：`annotateReply(正文)` → 返回**标注好的整楼正文**（台词带 tts 标签、音效带 sfx 标签）。
 */

const PRESET_NAME = 'voice 台词标注';
/** v0.3.8 之前叫这个名字：老用户库里已经有一份，改个名继续用，不另建一份 */
const LEGACY_PRESET_NAME = 'voice 配音标注';
const ENTRY_NAME = '台词标注规则';
const MAX_BRIEF = 12000;

interface BaiBaiImage {
  apiVersion?: number;
  listTextPresets?: () => Array<{ id: string; name: string; builtin?: boolean; output?: string }>;
  createTextPreset?: (name?: string, baseId?: string) => any;
  saveTextPreset?: (preset: any, options?: { activate?: boolean }) => any;
  generateText?: (request: { presetId: string; brief: string; seed?: number; channel?: 'sub' | 'main' }) => Promise<{
    text: string;
    channel?: string;
    model?: string;
  }>;
}

function api(): BaiBaiImage | null {
  const host = hostWindow as any;
  const found = host.STBaiBaiImage || (host.parent && host.parent.STBaiBaiImage);
  return found && typeof found.generateText === 'function' ? (found as BaiBaiImage) : null;
}

export function modelReady(): boolean {
  return !!api();
}

/**
 * 标注用的 system 提示词：**由用户在「提示词」页编辑的那几块拼出来**（v0.3.0 起）。
 * 变量（台词格式 / 朗读规则 / 朗读风格 / 音效清单 / 角色表）在 core/prompts.ts 里替换。
 */
export function annotationRules(): Promise<{ system: string; afterStory: string }> {
  return import('./prompts').then(({ annotationParts, loadBlocks, promptVars }) =>
    promptVars().then((vars) => annotationParts(loadBlocks(), vars)),
  );
}

/** 找不到就用 `createTextPreset` 建一个只有我们这条规则的预设 */
function ensurePreset(rules: string): string | null {
  const bridge = api();
  if (!bridge?.listTextPresets || !bridge.createTextPreset || !bridge.saveTextPreset) return null;
  try {
    const list = bridge.listTextPresets() || [];
    const found = list.find((preset) => preset.name === PRESET_NAME) || list.find((preset) => preset.name === LEGACY_PRESET_NAME);
    if (found) {
      const detail = (bridge as any).getTextPreset?.(found.id);
      if (detail?.entries?.length === 1 && detail.entries[0]?.content === rules && detail.entries[0]?.name === ENTRY_NAME) return found.id;
      const entry = { id: 'voice_annotate', name: ENTRY_NAME, enabled: true, role: 'system', kind: 'text', content: rules, builtin: false };
      if (detail) {
        detail.name = PRESET_NAME;
        detail.entries = [entry];
        bridge.saveTextPreset(detail, { activate: false });
        return found.id;
      }
      // 老版本没有 getTextPreset：拿列表里那条记录直接整份写回，不然音效白名单永远不更新
      try {
        bridge.saveTextPreset({ ...found, name: PRESET_NAME, entries: [entry] }, { activate: false });
      } catch (error) {
        console.warn('[voice] 更新台词标注预设失败（音效白名单可能是旧的）', error);
      }
      return found.id;
    }
    const base = list.find((preset) => preset.builtin)?.id;
    const created = bridge.createTextPreset(PRESET_NAME, base);
    if (!created?.id) return null;
    created.entries = [
      { id: 'voice_annotate', name: ENTRY_NAME, enabled: true, role: 'system', kind: 'text', content: rules, builtin: false },
    ];
    bridge.saveTextPreset(created, { activate: false });
    return String(created.id);
  } catch (error) {
    console.warn('[voice] 建台词标注预设失败', error);
    return null;
  }
}

/** 去掉模型爱加的代码围栏和前言 */
function clean(raw: string): string {
  let text = String(raw || '').trim();
  const fence = /^```[a-z]*\n([\s\S]*?)\n```$/i.exec(text);
  if (fence) text = fence[1].trim();
  return text.replace(/^(好的|以下是|这是)[^\n]*\n+/, '').trim();
}

/** 模型有没有真的"原样返回"：用正文里最长的那句做锚点 */
function keepsStory(annotated: string, original: string): boolean {
  const sentences = original
    .split(/[。！？…\n]/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 8)
    .sort((a, b) => b.length - a.length)
    .slice(0, 3);
  if (!sentences.length) return annotated.length > original.length * 0.6;
  return sentences.every((sentence) => annotated.includes(sentence.slice(0, Math.min(12, sentence.length))));
}

export interface AnnotateResult {
  text: string;
  channel: string;
  model: string;
}

/**
 * 给一楼正文加配音/音效标记。返回标注好的整楼正文。
 * 失败会抛人话错误（界面直接 toast 出来）。
 */
export async function annotateReply(
  story: string,
  options: { format?: string; rulesText?: string; channel?: 'sub' | 'main'; soundNames?: string[] } = {},
): Promise<AnnotateResult> {
  const bridge = api();
  if (!bridge?.generateText) throw new Error('没找到柏宝绘（百宝汇）的接口：请先启用柏宝绘扩展');
  const text = String(story || '').trim();
  if (!text) throw new Error('这一楼没有正文可标');
  if (text.length > MAX_BRIEF) throw new Error('这一楼太长（超过 12000 字），建议拆楼再配');

  // v0.3.0：提示词不再是写死在代码里的常量，而是「提示词」页里那几块（变量在这里替换）
  const parts = await annotationRules();
  if (!parts.system.trim()) throw new Error('提示词页里一块启用的都没有：先去把「任务与铁律」那块打开');
  const presetId = ensurePreset(parts.system);
  if (!presetId) throw new Error('柏宝绘的文字预设接口不可用（版本太旧？需要 0.6.0+）');

  // 正文后面还有内容（插槽之后那些块）→ 接在正文末尾一起当 user 发，这就是"先正文、再强调"
  const brief = parts.afterStory ? `${text}\n\n${parts.afterStory}` : text;

  const result = await bridge.generateText({
    presetId,
    brief,
    channel: options.channel === 'main' ? 'main' : 'sub',
  });
  const annotated = clean(result?.text || '');
  if (!annotated) throw new Error('模型没有返回内容');
  if (!keepsStory(annotated, text)) throw new Error('模型把正文改写了（没有原样返回），这次不要用；可以重试一次');
  return { text: annotated, channel: String(result?.channel || options.channel || 'sub'), model: String(result?.model || '') };
}
