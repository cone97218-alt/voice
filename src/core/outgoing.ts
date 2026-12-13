import { getSTContext } from './env';
import { activeDialogueFormat, getSettings } from './settings';
import { knownFormats, parseDialogue } from './protocol';

/**
 * 发给模型的正文副本（照小手机 `core/outgoing.js`）。
 *
 * 酒馆里的聊天记录**保留**标签（声波和 ♪ 都靠它们画出来），但交给模型的那份可以不带：
 * - 旧楼层的每句台词只留**中文译文**，标签和原文都不发（省上下文，模型也不会照着旧楼层学格式）；
 * - 音效标记整段不发（音效怎么写到规则里说）；
 * - 「保留最近一条做示范」打开时，最新那条带台词的回复原样发，让模型看到一次格式。
 *
 * 只替换、不改原对象：`chat[i] = { ...message, mes }`。
 * 挂的钩子是酒馆的 `CHAT_COMPLETION_PROMPT_READY`（交给模型的 prompt 数组），
 * 同时也认 `{role, content}` 这种形状，万一宿主给的就是 prompt。
 */

const TAG = /<(?:i-tts|tts)(?=[\s/>])/i;
const SOUND = /<(?:sfx|ambience)\b/i;

/** 一句台词还原成"只有译文" */
export function withoutVoice(message: string, formats: string[] = knownFormats(activeDialogueFormat())): string {
  const text = String(message ?? '');
  const hasCustom = formats.some((f) => !TAG.test(f));
  if (!hasCustom && !TAG.test(text) && !SOUND.test(text)) return text;
  for (const format of formats) {
    let lines;
    try {
      lines = parseDialogue(text, format);
    } catch {
      continue;
    }
    if (!lines.length) continue;
    let out = '';
    let at = 0;
    for (const line of lines) {
      out += text.slice(at, line.start) + (line.tagOnly ? '' : `“${line.translation}”`);
      at = line.end;
    }
    return (out + text.slice(at)).replace(/<(?:i-)?tts\b[^>]*>[\s\S]*?<\/(?:i-)?tts\s*>/gi, '');
  }
  return text.replace(/<(?:i-)?tts\b[^>]*>[\s\S]*?<\/(?:i-)?tts\s*>/gi, '');
}

/** 音效标记整段去掉（留着也没人念，只是 token） */
export function withoutSounds(message: string): string {
  return String(message ?? '').replace(/<(sfx|ambience)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}

export interface OutgoingOptions {
  /** 去掉配音标签 */
  voice?: boolean;
  /** 最新那条带台词的回复保留标签做示范 */
  keepLatest?: boolean;
  /** 去掉音效标记 */
  sounds?: boolean;
}

/** 把一份聊天/prompt 里的标签按设置改掉（原地替换数组元素，返回同一份） */
export function stripChat<T extends Record<string, any>>(chat: T[], options: OutgoingOptions = {}): T[] {
  if (!Array.isArray(chat)) return chat;
  const general = getSettings().general;
  const voice = options.voice ?? general.stripVoice !== false;
  // v0.3.4：用户自己填的额外剥离项（思维链 / 状态栏那些）
  const extra = compileExtra(String(general.stripExtra || ''));
  const sounds = options.sounds ?? true;
  const keepLatest = options.keepLatest ?? (voice && general.voiceExample === true);
  const formats = knownFormats(activeDialogueFormat());
  const hasCustom = formats.some((f) => !TAG.test(f));
  const isSystem = (item: any): boolean => item?.role === 'system';
  const isUserOrSystem = (item: any): boolean => Boolean(item?.is_user || item?.role === 'user' || item?.role === 'system');

  const field = (item: any): 'mes' | 'content' => (typeof item?.mes === 'string' ? 'mes' : 'content');
  const voiced = (item: any): boolean => {
    const raw = item?.[field(item)];
    return typeof raw === 'string' && (hasCustom || TAG.test(raw)) && withoutVoice(raw, formats) !== raw;
  };

  let keep = -1;
  if (voice && keepLatest) {
    for (let index = chat.length - 1; index >= 0; index--) {
      if (!isUserOrSystem(chat[index]) && voiced(chat[index])) {
        keep = index;
        break;
      }
    }
  }

  for (let index = 0; index < chat.length; index++) {
    const item = chat[index];
    if (!item || typeof item !== 'object' || isSystem(item)) continue;
    const key = field(item);
    let text = item[key];
    if (typeof text !== 'string') continue;
    if (sounds && SOUND.test(text)) text = withoutSounds(text);
    if (extra.length) text = stripExtraBlocks(text, extra);
    if (voice && index !== keep && (hasCustom || TAG.test(text))) text = withoutVoice(text, formats);
    if (text !== item[key]) chat[index] = { ...item, [key]: text } as T;
  }
  return chat;
}

/** `<tag>` → 成对整段删除；`/正则/flags` → 正则删除 */
function compileExtra(input: string): Array<{ tag: string } | { re: RegExp }> {
  const out: Array<{ tag: string } | { re: RegExp }> = [];
  for (const raw of input.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('/') && line.lastIndexOf('/') > 0) {
      const last = line.lastIndexOf('/');
      const body = line.slice(1, last);
      const flags = line.slice(last + 1).replace(/[^gimsuy]/g, '') || 'gs';
      try {
        out.push({ re: new RegExp(body, flags.includes('g') ? flags : `${flags}g`) });
      } catch {
        /* 写错的正则跳过，不影响别的 */
      }
      continue;
    }
    const name = line.replace(/[<>\/]/g, '').trim();
    if (name) out.push({ tag: name });
  }
  return out;
}

function stripExtraBlocks(text: string, list: Array<{ tag: string } | { re: RegExp }>): string {
  let out = text;
  for (const item of list) {
    if ('re' in item) out = out.replace(item.re, '');
    else {
      const safe = item.tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`<${safe}\\b[^>]*>[\\s\\S]*?<\\/${safe}>`, 'gi'), '');
      out = out.replace(new RegExp(`<${safe}\\b[^>]*\\/>`, 'gi'), '');
    }
  }
  return out === text ? text : out.replace(/\n{3,}/g, '\n\n').trim();
}

/** 按设置里的「额外剥离」规则删掉指定标签/正则块（发给标注模型前用） */
export function stripExtraText(text: string): string {
  const list = compileExtra(String(getSettings().general.stripExtra || ''));
  return list.length ? stripExtraBlocks(text, list) : text;
}

/**
 * 把「额外剥离」命中的段落先换成占位符，让 applyPlan 不会把标签插进被剥离的块里，
 * 插完再原样还原，既不发给标注模型、又不破坏原文里的 <details>/<status> 等内容。
 */
export function maskExtraBlocks(text: string): { masked: string; restore: (input: string) => string } {
  const list = compileExtra(String(getSettings().general.stripExtra || ''));
  if (!list.length) return { masked: text, restore: (input) => input };
  const saved: string[] = [];
  let masked = text;
  const hide = (match: string): string => {
    const idx = saved.length;
    saved.push(match);
    return `\uE00E${idx}\uE00F`;
  };
  for (const item of list) {
    if ('re' in item) {
      masked = masked.replace(item.re, hide);
    } else {
      const safe = item.tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      masked = masked.replace(new RegExp(`<${safe}\\b[^>]*>[\\s\\S]*?<\\/${safe}>`, 'gi'), hide);
      masked = masked.replace(new RegExp(`<${safe}\\b[^>]*\\/>`, 'gi'), hide);
    }
  }
  if (!saved.length) return { masked: text, restore: (input) => input };
  return {
    masked,
    restore: (input: string) => input.replace(/\uE00E(\d+)\uE00F/g, (_, idx) => saved[Number(idx)] ?? ''),
  };
}

let off: (() => void) | null = null;

/** 挂上"发给模型的副本"钩子。酒馆不支持就算了，不影响别的。 */
export function attachOutgoing(): void {
  if (off) return;
  const ctx = getSTContext() as any;
  const types = ctx?.eventTypes;
  const source = ctx?.eventSource;
  if (!source?.on || !types) return;
  const events = [types.CHAT_COMPLETION_PROMPT_READY, types.GENERATE_AFTER_DATA].filter((name: unknown) => typeof name === 'string');
  const handlers: Array<() => void> = [];
  for (const name of events) {
    const handler = (payload: any): void => {
      try {
        const list = Array.isArray(payload) ? payload : payload?.chat;
        if (Array.isArray(list)) stripChat(list);
      } catch (error) {
        console.warn('[voice] 发送前处理失败', error);
      }
    };
    try {
      const remove = source.on(name, handler);
      handlers.push(typeof remove === 'function' ? remove : () => source.removeListener?.(name, handler));
    } catch {
      /* 这个版本没有这个事件，跳过 */
    }
  }
  if (!handlers.length) return;
  off = () => {
    for (const remove of handlers) {
      try {
        remove();
      } catch {
        /* ignore */
      }
    }
    handlers.length = 0;
  };
}

export function detachOutgoing(): void {
  off?.();
  off = null;
}
