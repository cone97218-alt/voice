/** 宿主环境：voice 跑在酒馆助手的 iframe 里，真正的页面是 window.parent。 */

export const hostWindow: Window & typeof globalThis =
  window.parent && window.parent !== window ? (window.parent as Window & typeof globalThis) : (window as Window & typeof globalThis);

export const hostDocument: Document = hostWindow.document;

export interface STContextLike {
  chat?: any[];
  chatId?: string;
  name2?: string;
  characters?: any[];
  characterId?: number;
  getRequestHeaders?: () => Record<string, string>;
  eventSource?: any;
  eventTypes?: any;
  [key: string]: any;
}

export function getSTContext(): STContextLike | null {
  try {
    const st = (hostWindow as any).SillyTavern;
    if (st && typeof st.getContext === 'function') return st.getContext() as STContextLike;
  } catch {
    /* ignore */
  }
  return null;
}

export function requestHeaders(): Record<string, string> {
  const ctx = getSTContext();
  try {
    if (ctx?.getRequestHeaders) return ctx.getRequestHeaders();
  } catch {
    /* ignore */
  }
  return { 'Content-Type': 'application/json' };
}

export function currentChatId(): string {
  try {
    return String(getSTContext()?.chatId || '');
  } catch {
    return '';
  }
}

/**
 * 当前**角色卡**的标识（作用域 §6.6.3 的 `scope='role'` 用它归属）。
 * 优先用 avatar 文件名（改名不会变），取不到退回角色名，再取不到空串。
 */
export function currentCardId(): string {
  try {
    const ctx = getSTContext();
    if (!ctx) return '';
    const index = Number(ctx.characterId);
    const character = Array.isArray(ctx.characters) && Number.isFinite(index) ? ctx.characters[index] : null;
    const avatar = String(character?.avatar || '').trim();
    if (avatar) return avatar;
    const name = String(character?.name || ctx.name2 || '').trim();
    return name;
  } catch {
    return '';
  }
}

export function currentCharacterName(): string {
  const ctx = getSTContext();
  try {
    const ch = ctx?.characters?.[ctx.characterId ?? -1];
    return String(ch?.name || ctx?.name2 || '').trim();
  } catch {
    return '';
  }
}

export type NotifyKind = 'info' | 'success' | 'warning' | 'error';

/** 宿主的 toastr；没有就退回 console（手机上开不了控制台时至少不炸）。 */
export function notify(kind: NotifyKind, message: string): void {
  try {
    const t = (hostWindow as any).toastr;
    if (t && typeof t[kind] === 'function') {
      t[kind](message);
      return;
    }
  } catch {
    /* ignore */
  }
  (kind === 'error' ? console.error : console.log)('[voice]', message);
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 宿主 localStorage（iframe 下优先取宿主的，保证配置跟着酒馆域名走） */
export function hostStorage(): Storage {
  return hostWindow.localStorage || localStorage;
}

export function uid(prefix = 'v'): string {
  try {
    if (globalThis.crypto?.randomUUID) return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 8)}`;
  } catch {
    /* ignore */
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

const DEVICE_KEY = 'st-voice:device';

/** 本设备的稳定 id：账本按「天 + 设备」分文档，多设备保存不会互相覆盖。 */
export function deviceId(): string {
  try {
    const store = hostWindow.localStorage;
    const found = store.getItem(DEVICE_KEY);
    if (found) return found;
    const made = uid('dev');
    store.setItem(DEVICE_KEY, made);
    return made;
  } catch {
    return 'unknown';
  }
}
