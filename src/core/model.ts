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

const PRESET_NAME = 'voice 配音标注';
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
 * 标注用的系统提示词：只做标注、不改字、不改顺序；音效一并标出来（一次请求拿两样）。
 * `soundNames` = 音效库里**已有的**名字：给模型当白名单，避免标出库里没有的音效。
 */
export function annotationRules(dialogueFormat: string, rulesText: string, soundNames: string[] = []): string {
  return [
    '你只做一件事：给用户给出的正文**加配音标记**，然后**原样返回整段正文**。',
    '不许改写、删减、增写、调序、翻译正文里的任何一句话；不许加解释、前言、标题、代码块。',
    '',
    '规则一 · 台词：每一句真正说出口的对白都要加标记，格式是：',
    dialogueFormat,
    '译文是完整自然的中文，文本是同一句台词的完整原文，两句逐句对应、不概括、不漏译。',
    '旁白、动作、心理描写不加标记。换说话者另起一组。',
    '',
    ...(soundNames.length
      ? [
          '规则二 · 音效：需要声音的地方插音效标记（最多 3 处，宁可少）：',
          '<sfx>名字|轻重</sfx>，轻重写 轻 或 重；氛围音用 <ambience>名字</ambience>。',
          '**名字只能从下面这个清单里挑，一个字都不要改**，清单里没有的声音就不要标：',
          `清单：${soundNames.join('、')}`,
          '如果正文里没有任何声音对得上清单，那就不加音效标记，不要硬凑。',
        ]
      : ['规则二 · 音效：这次**不要**加任何音效标记（音效库是空的，标了也播不出来）。']),
    '',
    '规则三 · 情绪写法（按说话者的引擎）：',
    rulesText || '（没有特别规则）',
    '',
    '输出：直接输出标注后的完整正文，第一个字就是正文的第一个字。',
  ].join('\n');
}

/** 找不到就用 `createTextPreset` 建一个只有我们这条规则的预设 */
function ensurePreset(rules: string): string | null {
  const bridge = api();
  if (!bridge?.listTextPresets || !bridge.createTextPreset || !bridge.saveTextPreset) return null;
  try {
    const list = bridge.listTextPresets() || [];
    const found = list.find((preset) => preset.name === PRESET_NAME);
    if (found) {
      const detail = (bridge as any).getTextPreset?.(found.id);
      if (detail?.entries?.length === 1 && detail.entries[0]?.content === rules) return found.id;
      const entry = { id: 'voice_annotate', name: '配音标注规则', enabled: true, role: 'system', kind: 'text', content: rules, builtin: false };
      if (detail) {
        detail.entries = [entry];
        bridge.saveTextPreset(detail, { activate: false });
        return found.id;
      }
      // 老版本没有 getTextPreset：拿列表里那条记录直接整份写回，不然音效白名单永远不更新
      try {
        bridge.saveTextPreset({ ...found, entries: [entry] }, { activate: false });
      } catch (error) {
        console.warn('[voice] 更新配音标注预设失败（音效白名单可能是旧的）', error);
      }
      return found.id;
    }
    const base = list.find((preset) => preset.builtin)?.id;
    const created = bridge.createTextPreset(PRESET_NAME, base);
    if (!created?.id) return null;
    created.entries = [
      { id: 'voice_annotate', name: '配音标注规则', enabled: true, role: 'system', kind: 'text', content: rules, builtin: false },
    ];
    bridge.saveTextPreset(created, { activate: false });
    return String(created.id);
  } catch (error) {
    console.warn('[voice] 建配音标注预设失败', error);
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
  options: { format: string; rulesText: string; channel?: 'sub' | 'main'; soundNames?: string[] },
): Promise<AnnotateResult> {
  const bridge = api();
  if (!bridge?.generateText) throw new Error('没找到柏宝绘（百宝汇）的接口：请先启用柏宝绘扩展');
  const text = String(story || '').trim();
  if (!text) throw new Error('这一楼没有正文可标');
  if (text.length > MAX_BRIEF) throw new Error('这一楼太长（超过 12000 字），建议拆楼再配');

  const rules = annotationRules(options.format, options.rulesText, options.soundNames || []);
  const presetId = ensurePreset(rules);
  if (!presetId) throw new Error('柏宝绘的文字预设接口不可用（版本太旧？需要 0.6.0+）');

  const result = await bridge.generateText({
    presetId,
    brief: text,
    channel: options.channel === 'main' ? 'main' : 'sub',
  });
  const annotated = clean(result?.text || '');
  if (!annotated) throw new Error('模型没有返回内容');
  if (!keepsStory(annotated, text)) throw new Error('模型把正文改写了（没有原样返回），这次不要用；可以重试一次');
  return { text: annotated, channel: String(result?.channel || options.channel || 'sub'), model: String(result?.model || '') };
}
