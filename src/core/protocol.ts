/**
 * 正文配音的台词格式（WORK.md §7-D1/D2/D3/D4/D5/D6，对照小手机 `core/protocol.js` 的纯函数部分）。
 *
 * 一段正文里，台词写成：
 * ```
 * “雨还没停。”<tts>柏宝|平静|雨还没停。再坐一会儿吧。</tts>
 * ```
 * 格式是**可编译**的：必须含且仅含 `{译文} {角色} {情绪} {文本}` 各一次，
 * 字段之间要有固定文字（否则解析时分不开）。编译不过就明确告诉用户哪里不对。
 *
 * 另外两种也要认：
 * - **自由正文模式**：`<tts>柏宝|平静|台词</tts>` 单独成段，正文原样不动
 * - **旧格式**：`<tts role="柏宝" emotion="平静">台词</tts>`（小手机 0.x 的写法）
 *
 * 这里全是纯字符串函数：没有 DOM、没有网络，任何一层都能用。
 */

export const TAGS = ['{译文}', '{角色}', '{情绪}', '{文本}'] as const;
export type Tag = (typeof TAGS)[number];

/** 默认格式（和文档 §9.9 一致） */
export const DEFAULT_FORMAT = '“{译文}”<tts>{角色}|{情绪}|{文本}</tts>';
export const SHORT_TAG = 'i-tts';

export interface DialogueLine {
  role: string;
  emotion: string;
  text: string;
  translation: string;
  /** 在原文里的起止位置，原地替换用 */
  start: number;
  end: number;
  raw: string;
}

export type CompileResult = { ok: true; format: string } | { ok: false; error: string };

/** 编译/校验台词格式：四个字段各一次，且不能相邻到分不开（相邻也允许，但要有字面量分隔）。 */
export function compileFormat(input: string): CompileResult {
  const format = String(input || '').trim();
  if (!format) return { ok: false, error: '格式不能为空' };
  for (const tag of TAGS) {
    const count = format.split(tag).length - 1;
    if (count === 0) return { ok: false, error: `缺少 ${tag}` };
    if (count > 1) return { ok: false, error: `${tag} 出现了 ${count} 次，只能一次` };
  }
  const left = format.replace(/\{译文\}|\{角色\}|\{情绪\}|\{文本\}/g, '');
  if (!left.trim()) return { ok: false, error: '四个字段之间要有固定文字，否则解析时分不开' };
  return { ok: true, format };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NAMES: Record<Tag, string> = { '{译文}': 'tr', '{角色}': 'role', '{情绪}': 'emotion', '{文本}': 'text' };

/** 把格式变成「带命名捕获组」的正则 */
function formatToRegex(format: string): RegExp {
  const parts = format.split(/(\{译文\}|\{角色\}|\{情绪\}|\{文本\})/g);
  let source = '';
  for (const part of parts) {
    if (!part) continue;
    if ((TAGS as readonly string[]).includes(part)) source += `(?<${NAMES[part as Tag]}>[\\s\\S]*?)`;
    else source += escapeRegExp(part);
  }
  return new RegExp(source, 'g');
}

/** 解析正文 → 台词行（按格式；也认自由模式和旧格式） */
export function parseDialogue(source: string, format = DEFAULT_FORMAT): DialogueLine[] {
  const text = String(source || '');
  const lines: DialogueLine[] = [];

  const compiled = compileFormat(format);
  if (compiled.ok) {
    const regex = formatToRegex(compiled.format);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text))) {
      const groups = match.groups || {};
      lines.push({
        role: String(groups.role || '').trim(),
        emotion: String(groups.emotion || '').trim(),
        text: String(groups.text || '').trim(),
        translation: String(groups.tr || '').trim(),
        start: match.index,
        end: match.index + match[0].length,
        raw: match[0],
      });
      if (match[0].length === 0) regex.lastIndex++;
    }
    return lines;
  }

  // 格式坏了也要尽量读：自由模式 + 旧格式
  const free = /<(?:tts|i-tts)>([^<]*?)\|([^<]*?)\|([^<]*?)<\/(?:tts|i-tts)>/g;
  let freeMatch: RegExpExecArray | null;
  while ((freeMatch = free.exec(text))) {
    lines.push({
      role: freeMatch[1].trim(),
      emotion: freeMatch[2].trim(),
      text: freeMatch[3].trim(),
      translation: '',
      start: freeMatch.index,
      end: freeMatch.index + freeMatch[0].length,
      raw: freeMatch[0],
    });
  }
  const legacy = /<tts\s+role=["'“]?([^"'”>]+)["'”]?\s+emotion=["'“]?([^"'”>]*)["'”]?\s*>([\s\S]*?)<\/tts>/g;
  let legacyMatch: RegExpExecArray | null;
  while ((legacyMatch = legacy.exec(text))) {
    lines.push({
      role: legacyMatch[1].trim(),
      emotion: legacyMatch[2].trim(),
      text: legacyMatch[3].trim(),
      translation: '',
      start: legacyMatch.index,
      end: legacyMatch.index + legacyMatch[0].length,
      raw: legacyMatch[0],
    });
  }
  return lines.sort((a, b) => a.start - b.start);
}

/** 哪一句写得不对（引号错位、少闭合、字段空缺），返回人话。 */
export function dialogueProblems(lines: DialogueLine[]): string[] {
  const problems: string[] = [];
  lines.forEach((line, index) => {
    const at = `第 ${index + 1} 句`;
    if (!line.role) problems.push(`${at}：没有角色名`);
    if (!line.text) problems.push(`${at}：没有台词正文`);
    if (/["'“”]\s*$/.test(line.role)) problems.push(`${at}：角色名后面多了引号`);
  });
  return problems;
}

/** 渲染成声波按钮（返回 HTML 字符串，交给正文注入层插进聊天 DOM）。 */
export function renderDialogue(lines: DialogueLine[]): string {
  return lines
    .map(
      (line) =>
        `<button class="vv-wave" data-vv-role="${escapeAttr(line.role)}" data-vv-emotion="${escapeAttr(line.emotion)}" data-vv-text="${escapeAttr(line.text)}" type="button">` +
        `<span class="vv-wave-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>` +
        `<span class="vv-wave-text">${escapeHtml(line.text || line.role)}</span>` +
        `</button>`,
    )
    .join('');
}

function escapeHtml(text: string): string {
  return String(text).replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char] || char);
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;');
}

/** 把原文里的台词原地换成声波按钮（没解析到的地方原样保留）。 */
export function replaceDialogue(source: string, lines: DialogueLine[]): string {
  let out = '';
  let cursor = 0;
  for (const line of lines) {
    out += source.slice(cursor, line.start);
    out += renderDialogue([line]);
    cursor = line.end;
  }
  return out + source.slice(cursor);
}
