/**
 * 正文配音的台词格式与解析（WORK.md §7-D1/D2/D3/D4/D5/D6）。
 *
 * 这里是**照小手机 `core/protocol.js` 原样搬过来的纯函数部分**（去掉了 promptPlan / preset 那些耦合），
 * 目的是"模型怎么写歪都还能读出来"，不要自己重写规则：
 *
 * - **成对格式**：`“{译文}”<tts>{角色}|{情绪}|{文本}</tts>`
 * - **自由正文**：`<tts>郁森|平静|台词</tts>`（也可能只有 `角色|原文` 两段）
 * - **标签内文的两种写法**（`<tts>` 和 `<i-tts>` 都一样）：
 *   3 段 `角色|情绪|原文`；4 段 `角色|情绪|译文|原文`。
 *   模型两种都爱写，**两种都必须读得出来**（用户 2026-12-13 明确要求）。
 * - **旧格式**：`<tts role="郁森" emotion="平静">台词</tts>`
 * - **短标签**：`<i-tts>…</i-tts>` 和 `<tts>` **完全等价**（小手机「使用小手机短标签」开关的产物，
 *   两套必须都能读；`i-tts` 只是标签名短，语义一模一样）
 *
 * 读的时候还会顺手修这些常见毛病（都是小手机踩出来的）：
 * 全角 `｜`、`<TTS>` 大写、引号写成 `"…"` / 「…」 / 『…』 / ＂…＂、引号被斜体包住、
 * 心声写在 `*…*` 或 `（…）` 里、代码块里的示例不当台词、中文台词被拆成两半。
 *
 * 全是纯字符串函数：没有 DOM、没有网络。
 */

export const TAGS = ['{译文}', '{角色}', '{情绪}', '{文本}'] as const;
export type Tag = (typeof TAGS)[number];

/** 成对格式（默认） */
export const DEFAULT_FORMAT = '“{译文}”<tts>{角色}|{情绪}|{文本}</tts>';
/** 自由正文格式：正文原样，只把标签换成声波 */
export const FREE_FORMAT = '<tts>{角色}|{情绪}|{文本}</tts>';
/** 更早的默认格式（带属性）——老楼层还是这个写法 */
export const LEGACY_FORMATS: string[] = ['“{译文}”<tts role="{角色}" emotion="{情绪}">{文本}</tts>'];
/** 小手机的「短标签」写法 */
export const SHORT_TAG = 'i-tts';

export interface DialogueLine {
  role: string;
  emotion: string;
  text: string;
  translation: string;
  /** 在原文里的起止位置（原地替换用） */
  start: number;
  end: number;
  /** 只有标签、前面没有译文（自由正文模式） */
  tagOnly?: boolean;
  /** 连译文一起算的显示起点（自由正文里前面那句引号话） */
  displayStart?: number;
  /** 译文写在标签里（4 段写法：角色|情绪|译文|原文），正文里没有再写一遍 */
  translationFromTag?: boolean;
  /** 心声用 `*…*` / `*“…”*` 标出来的（情绪里没写「心声·」也要按心声处理） */
  innerMark?: boolean;
}

/**
 * 标签内文的分段（`|` 和全角 `｜` 都认）：
 * - 3 段 = `角色|情绪|原文`
 * - 4 段 = `角色|情绪|译文|原文`
 *
 * 两段式（`角色|原文`）只给 `looseLines` 的老楼层兜底用，不在这里认。
 */
export interface VoiceFields {
  role: string;
  emotion: string;
  translation: string;
  text: string;
  /** 是不是 4 段写法（译文就在标签里） */
  four: boolean;
}

export function splitVoiceFields(inner: string): VoiceFields | null {
  const parts = String(inner ?? '').replace(/｜/g, '|').split('|');
  if (parts.length < 3 || parts.length > 4) return null;
  const role = decodeText(parts[0]).trim();
  const emotion = decodeText(parts[1]).trim();
  const four = parts.length === 4;
  const translation = four ? decodeText(parts[2]).trim() : '';
  const text = decodeText(parts[parts.length - 1]);
  if (!role || role.length > 100 || emotion.length > 100) return null;
  if (isPlaceholderRole(role) || !text.trim()) return null;
  return { role, emotion, translation, text, four };
}

export interface TagProblem {
  at: number;
  role: string;
  reason: string;
  snippet: string;
}

export type CompileResult = { ok: true; format: string } | { ok: false; error: string };

/* ── 格式与短标签 ───────────────────────────────────────────────────── */

/** `<tts>` → `<i-tts>`（小手机的「使用小手机短标签」就干这一件事） */
export function shortVoiceFormat(format: string): string {
  return String(format || '')
    .split('<tts>')
    .join('<i-tts>')
    .split('</tts>')
    .join('</i-tts>');
}

/** 两种短写法都算自由正文 */
export function isFreeFormat(format: string): boolean {
  const text = String(format || '').trim();
  return text === FREE_FORMAT || text === shortVoiceFormat(FREE_FORMAT);
}

/** 内置格式认出来（两种标签写法都算），认不出就原样返回 */
export function builtinVoiceFormat(format: string, short = false): string {
  const text = String(format || '');
  for (const base of [DEFAULT_FORMAT, FREE_FORMAT]) {
    if (text === base || text === shortVoiceFormat(base)) return short ? shortVoiceFormat(base) : base;
  }
  return text;
}

/** 读一楼时依次尝试的格式：当前格式 → 内置默认 → 旧格式 */
export function knownFormats(format?: string): string[] {
  const out = [String(format || '').trim(), DEFAULT_FORMAT, FREE_FORMAT, ...LEGACY_FORMATS].filter(Boolean);
  return [...new Set(out)];
}

/* ── 占位符 / 实体 ─────────────────────────────────────────────────── */

/** 角色名还是占位符（{{角色}} / 名字 / 姓名 …）：这种标签不算台词 */
export function isPlaceholderRole(name: string): boolean {
  return /^(?:\{\{?\s*(?:角色|角色名|名字|姓名|名称|人物|人物名|对象|role|speaker|char|name)\s*\}?\}|名字|角色名|姓名|人物名|未配置角色)$/iu.test(
    String(name || '').trim(),
  );
}

export function escapeHTML(text: string): string {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char);
}

/** 字段里的 `&quot;` `&lt;` 这类实体换回字符 */
export function decodeText(text: string): string {
  return String(text).replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (entity) => {
    const names: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
    const lower = entity.toLowerCase();
    if (names[lower]) return names[lower];
    const hex = lower[2] === 'x';
    const code = parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

/* ── 编译格式 ──────────────────────────────────────────────────────── */

/** 自由正文模式不要 `{译文}`，其余三种各一次，字段之间（含首尾）要有固定文字 */
export function compileFormat(input: string): CompileResult {
  const format = String(input || '').trim();
  if (!format) return { ok: false, error: '格式不能为空' };
  if (format.length > 2000) return { ok: false, error: '格式太长了（超过 2000 字）' };
  const required: Tag[] = isFreeFormat(format) ? ['{角色}', '{情绪}', '{文本}'] : [...TAGS];
  for (const tag of required) {
    const count = format.split(tag).length - 1;
    if (count === 0) return { ok: false, error: `缺少 ${tag}` };
    if (count > 1) return { ok: false, error: `${tag} 出现了 ${count} 次，只能一次` };
  }
  const extra = format.match(/\{(?:译文|角色|情绪|文本)\}/g) || [];
  if (extra.length !== required.length) return { ok: false, error: '字段不能重复，也不能混用自由正文和成对格式' };
  // 每个字段之间都要有固定文字，否则分不开（首尾也要有）
  const literals: string[] = [];
  let at = 0;
  for (const match of format.matchAll(/\{(译文|角色|情绪|文本)\}/g)) {
    literals.push(format.slice(at, match.index));
    at = (match.index || 0) + match[0].length;
  }
  literals.push(format.slice(at));
  if (literals.some((part) => !part.length)) return { ok: false, error: '字段之间、开头和结尾都要有固定文字，否则解析时分不开' };
  return { ok: true, format };
}

interface FormatParts {
  literals: string[];
  names: Tag[];
}

/** 编译成"字段之间的固定文字" + "字段顺序"（小手机 exactLines 用的就是这两个数组） */
function partsOf(format: string): FormatParts {
  const result = compileFormat(format);
  if (!result.ok) throw new Error(result.error);
  const literals: string[] = [];
  const names: Tag[] = [];
  let at = 0;
  for (const match of result.format.matchAll(/\{(译文|角色|情绪|文本)\}/g)) {
    literals.push(result.format.slice(at, match.index));
    names.push(match[0] as Tag);
    at = (match.index || 0) + match[0].length;
  }
  literals.push(result.format.slice(at));
  return { literals, names };
}

/* ── 标签内文（3 段 / 4 段） ─────────────────────────────────────────── */

/** 把某一行的标签内文取出来；配对格式的译文本就在标签外面，这里只补角色 / 情绪 / 原文 */
function tagFieldsOf(source: string, line: DialogueLine): VoiceFields | null {
  const from = Math.max(0, line.displayStart ?? line.start);
  const slice = source.slice(from, line.end);
  const match = /<(?:i-)?tts\b[^>]*>([\s\S]*?)<\/(?:i-)?tts>/i.exec(slice);
  return match ? splitVoiceFields(match[1]) : null;
}

/**
 * 用标签内文校正一行：4 段写法把「译文」也读进来（显示用），3 段写法不动译文（
 * 配对格式的译文在标签前面那句引号里）。
 */
function withTagFields(source: string, line: DialogueLine): DialogueLine {
  const fields = tagFieldsOf(source, line);
  if (!fields) return line;
  const fixed: DialogueLine = { ...line, role: fields.role, emotion: fields.emotion, text: fields.text };
  if (fields.four && fields.translation) {
    fixed.translation = fields.translation;
    fixed.tagOnly = false;
    fixed.translationFromTag = true;
  }
  return fixed;
}

/** 译文是不是已经写在前面了（配对格式那句话 / 自由正文里标签前那句引号） */
export function translationShownBefore(prefix: string, translation: string): boolean {
  const said = String(translation || '').trim();
  if (!said) return true;
  const text = String(prefix || '').trim();
  if (!text) return false;
  if (text.endsWith(said)) return true;
  const quoted = /[“"「『＂]([^”"」』＂]{1,2000})[”"」』＂]\s*$/.exec(text);
  return !!quoted && quoted[1].trim() === said;
}

/** 心声是不是已经写在情绪里了（用户要求：前缀保持「心声·」，不要换成别的写法） */
function withInnerPrefix(line: DialogueLine): DialogueLine {
  if (!line.innerMark) return line;
  if (/^\s*(?:心声|内心|心里话|独白)/.test(line.emotion)) return line;
  return { ...line, emotion: `心声·${line.emotion || '平静'}` };
}

/* ── 修复与两种解析 ────────────────────────────────────────────────── */

/** 代码块和行内代码里的标签是示例，不当台词 */
function codeSpans(message: string): Array<[number, number]> {
  return [...message.matchAll(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g)].map((match) => [match.index || 0, (match.index || 0) + match[0].length]);
}

/** 默认那个「“{译文}”<tts>…」形状（空白不敏感），只有它才做那些激进修复 */
function tagFamily(format: string): boolean {
  return String(format).replace(/\s+/g, '') === '“{译文}”<tts>{角色}|{情绪}|{文本}</tts>';
}

// 心跳写在斜体/括号里、引号被斜体包住：位置不变（只换字符），所以修复后的下标在原串里同样有效。
const INNER_BEFORE = /(\*{1,3}|_{1,2})([^*_\n“”"「」]{1,1000}?)\1(?=<tts>[^<|]{1,100}\|\s*心声)|（([^（）\n“”"]{1,1000})）(?=<tts>[^<|]{1,100}\|\s*心声)/gi;

function innerQuoted(message: string): string {
  return message.replace(INNER_BEFORE, (_all, mark: string, said: string, paren: string) =>
    paren !== undefined ? `“${paren}”` : `“${mark.slice(1)}${said}${mark.slice(1)}”`,
  );
}

function repaired(message: string): string {
  return innerQuoted(message.replace(/<\/?tts\b/gi, (tag) => tag.toLowerCase()))
    .replace(/(\*{1,3}|_{1,2})(["「『＂“])([^"「」『』＂“”\n]{1,1000})(["」』＂”])\1(?=<tts>)/gi, '$2$1$3$1$4')
    .replace(/<tts>[^<]{0,6000}<\/tts>/g, (tag) => tag.split('｜').join('|'))
    .replace(/(["「『＂])([^"「」『』＂“”\n]{1,1000})(["」』＂])(?=<tts>)/g, (_all, _open, text: string) => `“${text}”`);
}

function exactLines(message: string, literals: string[], names: Tag[], excluded: Array<[number, number]>): DialogueLine[] {
  const result: DialogueLine[] = [];
  let cursor = 0;
  let tries = 0;
  while (cursor < message.length && result.length < 500 && tries++ < 2000) {
    const start = message.indexOf(literals[0], cursor);
    if (start < 0) break;
    const hidden = excluded.find(([from, to]) => from <= start && start < to);
    if (hidden) {
      cursor = hidden[1];
      continue;
    }
    let at = start + literals[0].length;
    let valid = true;
    const values: Record<string, string> = {};
    for (let index = 0; index < 4; index++) {
      const end = message.indexOf(literals[index + 1], at);
      if (end < 0) {
        valid = false;
        break;
      }
      values[names[index]] = decodeText(message.slice(at, end));
      at = end + literals[index + 1].length;
    }
    if (valid && message.slice(start + literals[0].length, at).includes(literals[0])) valid = false;
    cursor = valid ? at : start + literals[0].length;
    if (!valid) continue;
    if (excluded.some(([from, to]) => start < to && at > from)) continue;
    if (TAGS.some((tag) => !values[tag]?.trim())) continue;
    if (values['{角色}'].length > 100 || values['{情绪}'].length > 100) continue;
    if (isPlaceholderRole(values['{角色}'])) continue;

    // 「““你好””<tts>…」这种套两层引号的：从里面那层开始算，外面那层也归这一句
    let from = start;
    let said = values['{译文}'];
    const lead = literals[0];
    const close = literals[1] ? literals[1][0] : '';
    const previousEnd = result.length ? result[result.length - 1].end : 0;
    if (lead && close && start >= lead.length && message.slice(start - lead.length, start) === lead && said.endsWith(close) && previousEnd <= start - lead.length) {
      from = start - lead.length;
      said = said.slice(0, -close.length);
    }
    const bare = said.replace(/^\s*[“"]\s*([\s\S]*?)\s*[”"]\s*$/, '$1');
    if (bare.trim()) said = bare;
    const plain = said.replace(/^(\*{1,3}|_{1,2})(?=\S)([\s\S]*?\S)\1$/, '$2');
    const innerMark = plain !== said;
    if (plain.trim()) said = plain;
    result.push({
      start: from,
      end: at,
      translation: said,
      role: values['{角色}'].trim(),
      emotion: values['{情绪}'].trim(),
      text: values['{文本}'],
      ...(innerMark ? { innerMark: true } : {}),
    });
  }
  return result;
}

/** 只留下"读出来"的字（去掉 `[sigh]` `<break>` `(laughs)` 这些引擎标记），用来显示 */
function voiceOnly(text: string): string {
  return String(text).replace(/\[[^\]]*\]|<[^>]*>|\((?:[a-z][a-z\s'-]*)\)/gi, '');
}

/**
 * 精确读不到的标签里，还能救的那些：两段式（角色|原文）、三 / 四段式、前面没有引号译文。
 * 4 段（角色|情绪|译文|原文）的译文直接进 `translation`，显示时要用它。
 */
function looseLines(message: string, found: DialogueLine[], excluded: Array<[number, number]>): DialogueLine[] {
  const out: DialogueLine[] = [];
  for (const match of message.matchAll(/<tts>([^<]{1,6000}?)<\/tts>/g)) {
    const at = match.index || 0;
    const end = at + match[0].length;
    if (found.some((line) => at < line.end && end > line.start)) continue;
    if (excluded.some(([from, to]) => at < to && end > from)) continue;
    const parts = match[1].replace(/｜/g, '|').split('|');
    if (parts.length < 2 || parts.length > 4) continue;
    const fields = parts.length >= 3 ? splitVoiceFields(match[1]) : null;
    if (parts.length >= 3 && !fields) continue;
    const role = fields ? fields.role : decodeText(parts[0]).trim();
    const emotion = fields ? fields.emotion : '';
    const text = String(fields ? fields.text : decodeText(parts[1])).trim();
    if (!role || role.length > 100 || emotion.length > 100 || isPlaceholderRole(role) || !text) continue;
    const before = Math.max(
      0,
      ...found.map((line) => line.end).filter((position) => position <= at),
      ...out.map((line) => line.end),
    );
    const beforeText = message.slice(before, at);
    const quoted = /“([^“”]{1,2000})”\s*$/.exec(beforeText);
    const starred = /(\*{1,3}|_{1,2})([^*_\n“”"「」]{1,1000}?)\1\s*$/.exec(beforeText);
    const fromTag = !!fields?.four && fields.translation;
    out.push({
      start: starred ? at - starred[0].length : quoted && !fromTag ? at - quoted[0].length : at,
      end,
      translation: fromTag
        ? fields!.translation
        : starred
          ? decodeText(starred[2]).trim()
          : (quoted ? decodeText(quoted[1]) : voiceOnly(text)).trim() || text,
      role,
      emotion,
      text,
      ...(fromTag ? { tagOnly: false, translationFromTag: true } : {}),
      ...(starred ? { innerMark: true } : {}),
    });
  }
  return out;
}

const coreText = (text: string): string => voiceOnly(text).replace(/[\s\p{P}\p{S}]/gu, '');

function chineseText(text: string): boolean {
  const core = coreText(text);
  return /\p{Script=Han}/u.test(core) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(core) && !/[a-z]{3,}/i.test(core);
}

/** 中文台词被模型拆成两半（前半句在译文里、后半句只在标签里）→ 合成一整句 */
export function mendLine(line: DialogueLine): DialogueLine {
  const said = coreText(line.translation);
  const spoken = coreText(line.text);
  if (!said || !spoken || said === spoken || said.includes(spoken)) return line;
  if (!chineseText(line.text) || !chineseText(line.translation)) return line;
  if (spoken.includes(said)) return { ...line, translation: voiceOnly(line.text).trim() };
  const left = new Set(said);
  const right = new Set(spoken);
  const shared = [...left].filter((char) => right.has(char)).length / Math.min(left.size, right.size);
  if (shared >= 0.3) return line;
  const head = line.translation.trim();
  const joint = /[\p{P}]$/u.test(head) ? '' : '，';
  return { ...line, translation: head + joint + voiceOnly(line.text).trim(), text: head + joint + line.text.trim() };
}

/** 自由正文：标签和前面的话无关，成对的就认（也认 `<i-tts>`） */
function freeLines(message: string): DialogueLine[] {
  const excluded = codeSpans(message);
  const out: DialogueLine[] = [];
  let opening = -1;
  let contentStart = 0;
  for (const match of message.matchAll(/<\/?(?:i-)?tts\b[^<>]*>/gi)) {
    if (out.length >= 500) break;
    const tag = match[0].toLowerCase();
    const at = match.index || 0;
    if (tag[1] !== '/') {
      // 新的开标签就重来，别让前言里一个野标签吞掉后面完整的一句
      opening = tag === '<tts>' || tag === '<i-tts>' ? at : -1;
      contentStart = at + match[0].length;
      continue;
    }
    const start = opening;
    const end = at + match[0].length;
    const length = at - contentStart;
    opening = -1;
    const closes = tag === '</tts>' || tag === '</i-tts>';
    if (!closes || start < 0 || length < 1 || length > 6000) continue;
    if (excluded.some(([from, to]) => start < to && end > from)) continue;
    const fields = splitVoiceFields(message.slice(contentStart, at));
    if (!fields) continue;
    const { role, emotion, text } = fields;
    const before = message.slice(out.length ? out[out.length - 1].end : 0, start);
    const isInner = /^\s*心声/.test(emotion);
    // `*…*` / `_…_` 是正文自己的心声写法；`（…）` 只有在情绪写了「心声·」时才当译文
    const marked = !fields.four ? /(\*{1,3}|_{1,2})([^*_\n“”"「」]{1,1000}?)\1\s*$/.exec(before) : null;
    const paren = !fields.four && isInner ? /（([^（）\n“”"]{1,1000})）\s*$/.exec(before) : null;
    const visible = marked || paren || /(\*{0,3}|_{0,2})(?:“[^“”\n]+”|"[^"\n]+"|「[^「」\n]+」|『[^『』\n]+』)(?:\s*[（(][^()（）\n]*[）)])?\1\s*$/.exec(before);
    const shown = marked ? marked[2] : paren ? paren[1] : visible ? visible[0] : '';
    const innerMark = !!marked || (!!visible && /[*_]/.test(visible[1] || ''));
    out.push({
      start,
      end,
      translation: fields.four ? fields.translation : visible ? decodeText(String(shown).trim()).replace(/^[*_]+|[*_]+$/g, '') : voiceOnly(text).trim() || text,
      role,
      emotion,
      text,
      tagOnly: !fields.four,
      ...(fields.four ? { translationFromTag: true } : {}),
      ...(innerMark ? { innerMark: true } : {}),
      ...(visible && !fields.four ? { displayStart: start - visible[0].length } : {}),
    });
  }
  return out;
}

/**
 * 解析正文里的台词。**`<tts>` 和 `<i-tts>` 完全等价**；返回的下标永远指回传进来的原文。
 */
export function parseDialogue(source: string, format: string = DEFAULT_FORMAT): DialogueLine[] {
  const original = String(source ?? '');
  if (original.length > 500000) return [];
  const builtin = builtinVoiceFormat(format, false);

  // 短标签：先把 <i-tts> 换成 <tts> 复用一整套修复，再把下标挪回原文。
  // 自定义台词格式也照样先归一（里面写的 `<tts>` 和 `<i-tts>` 都当同一件事）。
  if (/<\/?i-tts(?=[\s>])/i.test(original)) {
    const offsets: number[] = [];
    const normalized = original.replace(/<(\/?)i-tts(?=[\s>])/gi, (_tag, slash: string, at: number) => {
      offsets.push(at + 1 + slash.length - 2 * offsets.length);
      return `<${slash}tts`;
    });
    const restore = (position: number): number => {
      let low = 0;
      let high = offsets.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (offsets[mid] < position) low = mid + 1;
        else high = mid;
      }
      return position + 2 * low;
    };
    return parseDialogue(normalized, builtin).map((line) => ({
      ...line,
      start: restore(line.start),
      end: restore(line.end),
      ...(line.displayStart === undefined ? {} : { displayStart: restore(line.displayStart) }),
    }));
  }

  if (builtin === FREE_FORMAT) {
    const free = freeLines(original).map((line) => {
      const fixed = withInnerPrefix(withTagFields(original, line));
      return fixed.translationFromTag ? fixed : mendLine(fixed);
    });
    if (free.length) return free;
  }

  let parts: FormatParts;
  try {
    parts = partsOf(builtin);
  } catch {
    // 格式还没标好：至少把自由写法认出来
    return freeLines(original)
      .concat(legacyLines(original))
      .map(withInnerPrefix)
      .sort((a, b) => a.start - b.start);
  }

  let message = original;
  // 弯引号外面又套了一层直引号（"“你好”"）也算一对：长度不变，位置照样对
  if (parts.literals[0] === '“') message = message.replace(/"(?=“)/g, '“').replace(/”"/g, '””');
  const family = tagFamily(builtin);
  if (family) message = repaired(message);
  const excluded = codeSpans(message);
  const found = exactLines(message, parts.literals, parts.names, excluded);
  // 精确读不到的，再用宽松规则补一遍（3 / 4 段、两段式、i-tts 都走这里）
  const rescued = looseLines(message, found, excluded);
  const merged = [...found, ...rescued].sort((a, b) => a.start - b.start);
  return merged.map((line) => {
    const fixed = withInnerPrefix(withTagFields(message, line));
    // 4 段写法是模型明确给了译文，不要再让 mendLine 去"补半句"
    return fixed.translationFromTag ? fixed : mendLine(fixed);
  });
}

/** 旧格式 `<tts role="…" emotion="…">…</tts>`（带属性；`i-tts` 同样认） */
function legacyLines(message: string): DialogueLine[] {
  const out: DialogueLine[] = [];
  const regex = /<(?:tts|i-tts)\s+role=["'“]?([^"'”>]+)["'”]?\s+emotion=["'“]?([^"'”>]*)["'”]?\s*>([\s\S]*?)<\/(?:tts|i-tts)>/gi;
  for (const match of message.matchAll(regex)) {
    const at = match.index || 0;
    out.push({
      role: match[1].trim(),
      emotion: match[2].trim(),
      text: match[3].trim(),
      translation: '',
      start: at,
      end: at + match[0].length,
      tagOnly: true,
    });
  }
  return out;
}

/* ── 诊断 ──────────────────────────────────────────────────────────── */

/**
 * 哪些标签没被当成台词读出来，以及为什么（给楼层下面的提示和自检用）。
 * `lines` 传 `parseDialogue()` 的结果，已经被读走的不再报。
 */
export function dialogueProblems(message: string, lines: DialogueLine[] = []): TagProblem[] {
  const text = String(message ?? '');
  if (!/<(?:i-tts|tts)(?=[\s/>])/i.test(text) || text.length > 500000) return [];
  const fixed = repaired(text.replace(/"(?=“)/g, '“').replace(/”"/g, '””'));
  const excluded = codeSpans(fixed);
  const problems: TagProblem[] = [];
  for (const match of fixed.matchAll(/<(?:i-tts|tts)(?=[\s/>])[^>]*>/gi)) {
    const at = match.index || 0;
    if (lines.some((line) => at >= line.start && at < line.end)) continue;
    if (excluded.some(([from, to]) => at >= from && at < to)) continue;
    const tagMatch = match[0].match(/^<([\w-]+)/);
    if (!tagMatch) continue;
    const tagName = tagMatch[1];
    const close = fixed.indexOf(`</${tagName}>`, at);
    const next = fixed.indexOf(`<${tagName}`, at + match[0].length);
    const open = close < 0 || (next >= 0 && next < close);
    const inner = open ? '' : fixed.slice(at + match[0].length, close);
    const parts = inner.split('|');
    const role = decodeText(open ? fixed.slice(at + match[0].length).split(/[|<\n]/)[0] : parts[0]).trim();
    let reason: string;
    if (open) reason = `标签没有闭合，少了 </${tagName}>`;
    else if (match[0] !== `<${tagName}>`) reason = `标签写法不对，应该是 <${tagName}>角色|情绪|原文</${tagName}>`;
    else if (parts.length < 3) reason = '缺少分隔符 |，应该写成 角色|情绪|原文 或 角色|情绪|译文|原文';
    else if (parts.length > 4) reason = `分成了 ${parts.length} 段，最多四段：角色|情绪|原文 或 角色|情绪|译文|原文`;
    else if (!role) reason = '没有写角色名';
    else if (isPlaceholderRole(role)) reason = `角色名还是占位符 ${role}`;
    else if (!parts[parts.length - 1].trim()) reason = '没有写原文';
    else reason = '格式没认出来';
    problems.push({
      at,
      role: role.slice(0, 40),
      reason,
      snippet: text.slice(at, Math.min(open ? at + 80 : (close as number) + tagName.length + 3, at + 120)),
    });
  }
  return problems;
}

/** 读出来的台词本身有没有毛病（角色空缺之类），人话数组 */
export function lineProblems(lines: DialogueLine[]): string[] {
  const problems: string[] = [];
  lines.forEach((line, index) => {
    const at = `第 ${index + 1} 句`;
    if (!line.role) problems.push(`${at}：没有角色名`);
    if (!line.text) problems.push(`${at}：没有台词正文`);
  });
  return problems;
}

/* ── 渲染 ──────────────────────────────────────────────────────────── */

function attr(text: string): string {
  return escapeHTML(String(text || ''));
}

/** 一条台词 → 声波按钮（只渲染按钮，译文留在正文里） */
export function renderLine(line: DialogueLine, extra = ''): string {
  const label = line.role ? `${line.role}：${line.text}` : line.text;
  return (
    `<button type="button" class="vv-wave" data-vv-play="1" data-vv-role="${attr(line.role)}"` +
    ` data-vv-emotion="${attr(line.emotion)}" data-vv-text="${attr(line.text)}"` +
    ` data-vv-state="ungenerated" title="${attr(label)}"${extra}>` +
    `<span class="vv-wave-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>` +
    `<span class="vv-wave-text">${escapeHTML(line.role || '念一句')}</span></button>`
  );
}

/** 预览用：译文 + 声波（试解析那块） */
export function renderDialogue(lines: DialogueLine[]): string {
  return lines
    .map((line) => {
      const said = line.tagOnly && !line.translationFromTag ? '' : `<span class="vv-demo-said">“${escapeHTML(line.translation)}”</span> `;
      return `<span class="vv-utterance">${said}${renderLine(line).replace('vv-wave"', 'vv-wave is-demo"')}</span>`;
    })
    .join(' ');
}

/** 把原文里的台词原地换成声波按钮（没解析到的地方原样保留） */
export function replaceDialogue(source: string, lines: DialogueLine[]): string {
  let out = '';
  let cursor = 0;
  for (const line of lines) {
    const prefix = source.slice(cursor, line.start);
    out += prefix;
    // 4 段写法把译文写在标签里：正文前面没有，就补出来给人看
    if (line.translationFromTag && !translationShownBefore(prefix, line.translation)) out += `“${escapeHTML(line.translation)}” `;
    out += renderLine(line);
    cursor = line.end;
  }
  return out + source.slice(cursor);
}

/**
 * 一行台词里**标签本身**的范围（不含前面那句译文）。
 * DOM 兜底注入只换这一段：译文继续留在正文里可读，声波接在它后面。
 */
export function tagRangeOf(source: string, line: DialogueLine): { start: number; end: number } {
  const from = Math.max(0, line.displayStart ?? line.start);
  let open = Number.MAX_SAFE_INTEGER;
  for (const token of ['<tts', '<i-tts']) {
    const at = source.toLowerCase().indexOf(token, from);
    if (at >= 0 && at < line.end && at < open) open = at;
  }
  return { start: open === Number.MAX_SAFE_INTEGER ? line.start : open, end: line.end };
}

/** 关掉配音时：只留译文，标签整段去掉（和小手机 plainDialogue 一致） */
export function plainDialogue(message: string, format: string = DEFAULT_FORMAT): string {
  const text = String(message ?? '');
  const lines = parseDialogue(text, format);
  if (!lines.length) return text;
  let out = '';
  let cursor = 0;
  for (const line of lines) {
    const prefix = text.slice(cursor, line.start);
    out += prefix;
    if (!line.tagOnly || line.translationFromTag) {
      if (!line.translationFromTag || !translationShownBefore(prefix, line.translation)) out += `“${escapeHTML(line.translation)}”`;
    }
    cursor = line.end;
  }
  return out + text.slice(cursor);
}
