/**
 * 极小的 IndexedDB 封装：只有 voice 需要的四个动作（读写单条、按前缀列出、删除）。
 *
 * 为什么不用库：这个脚本要能被第三方直接 import，多一个依赖就多一个版本冲突的风险；
 * 而且这里只需要 60 行。
 *
 * 三个表（v0.2.12 起 DB_VERSION = 2，加了 `voices`）：
 * - `audio`  音频缓存 { key, blob, meta, at, size, favorite? }
 * - `ledger` 账本    { id, day, engine, lines, chars, at }
 * - `voices` 音色库  { id, engine, voice, name, note, tags, lang, exclusiveTo, at }
 */

const DB_NAME = 'st-voice';
const DB_VERSION = 3;
export const STORE_AUDIO = 'audio';
export const STORE_LEDGER = 'ledger';
export const STORE_VOICES = 'voices';
export const STORE_SOUNDS = 'sounds';

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (opening) return opening;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      opening = null;
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_AUDIO)) {
        const store = db.createObjectStore(STORE_AUDIO, { keyPath: 'key' });
        store.createIndex('at', 'at');
      }
      if (!db.objectStoreNames.contains(STORE_LEDGER)) {
        const store = db.createObjectStore(STORE_LEDGER, { keyPath: 'id' });
        store.createIndex('day', 'day');
      }
      // v2：音色库（收藏的音色，含标签 / 语种 / 独占绑定）
      if (!db.objectStoreNames.contains(STORE_VOICES)) {
        const store = db.createObjectStore(STORE_VOICES, { keyPath: 'id' });
        store.createIndex('at', 'at');
      }
      // v3：音效库（导入的音频文件，同名多版本）
      if (!db.objectStoreNames.contains(STORE_SOUNDS)) {
        const store = db.createObjectStore(STORE_SOUNDS, { keyPath: 'id' });
        store.createIndex('name', 'name');
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => {
        if (opening === promise) opening = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          /* ignore */
        }
        if (opening === promise) opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      if (opening === promise) opening = null;
      reject(request.error || new Error('打不开本地数据库'));
    };
    request.onblocked = () => {
      if (opening === promise) opening = null;
      reject(new Error('本地数据库被另一个标签页占用，请关掉多余的酒馆页面'));
    };
  });
  opening = promise;
  return promise;
}

function exec<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    let request: IDBRequest<T>;
    try {
      request = fn(tx.objectStore(store));
    } catch (error) {
      reject(error);
      return;
    }
    let result!: T;
    let hasResult = false;
    request.onsuccess = () => {
      result = request.result;
      hasResult = true;
      if (mode === 'readonly') resolve(result);
    };
    request.onerror = () => reject(request.error || new Error('本地数据库读写失败'));
    tx.oncomplete = () => {
      if (mode !== 'readonly') resolve(hasResult ? result : (undefined as unknown as T));
    };
    tx.onerror = () => reject(tx.error || request.error || new Error('本地数据库事务失败'));
    tx.onabort = () => reject(tx.error || new Error('本地数据库事务中断'));
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await exec(db, store, mode, fn);
  } catch (error) {
    // iOS Safari 切后台可能回收连接，抛 InvalidStateError 时重连重试一次
    const name = error instanceof DOMException ? error.name : (error as any)?.name;
    if (name === 'InvalidStateError') {
      opening = null;
      const fresh = await open();
      return exec(fresh, store, mode, fn);
    }
    throw error;
  }
}

export function idbGet<T>(store: string, key: string): Promise<T | undefined> {
  return run<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
}

/**
 * 写库前把"Vue 响应式代理"拆成普通对象。
 *
 * 用户实机报的 `Failed to execute 'put' on 'IDBObjectStore': An object could not be cloned`
 * 就是这里来的：界面上传进来的行是 `reactive()` 的代理，代理（以及代理里的数组 / Blob）
 * **不能被结构化克隆**。Vue 的代理上挂着 `__v_raw` 指向原始对象，这里递归拆一层：
 * Blob / ArrayBuffer / Date 原样保留（它们本身可以克隆），数组和普通对象重建。
 */
function toPlain<T>(value: T, depth = 0): T {
  if (!value || typeof value !== 'object' || depth > 8) return value;
  const inner = (value as any).__v_raw;
  const target = inner && typeof inner === 'object' ? inner : (value as any);
  if (target instanceof Blob || target instanceof ArrayBuffer || target instanceof Date) return target as T;
  if (Array.isArray(target)) return target.map((item) => toPlain(item, depth + 1)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(target)) {
    if (typeof item === 'function') continue;
    out[key] = toPlain(item, depth + 1);
  }
  return out as T;
}

export function idbPut<T>(store: string, value: T): Promise<void> {
  const plain = toPlain(value);
  return run<IDBValidKey>(store, 'readwrite', (s) => s.put(plain as any)).then(() => undefined);
}

export function idbDelete(store: string, key: string): Promise<void> {
  return run<undefined>(store, 'readwrite', (s) => s.delete(key) as IDBRequest<undefined>).then(() => undefined);
}

export function idbAll<T>(store: string): Promise<T[]> {
  return run<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export function idbClear(store: string): Promise<void> {
  return run<undefined>(store, 'readwrite', (s) => s.clear() as IDBRequest<undefined>).then(() => undefined);
}

export function idbCount(store: string): Promise<number> {
  return run<number>(store, 'readonly', (s) => s.count());
}
