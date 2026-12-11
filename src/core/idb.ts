/**
 * 极小的 IndexedDB 封装：只有 voice 需要的四个动作（读写单条、按前缀列出、删除）。
 *
 * 为什么不用库：这个脚本要能被第三方直接 import，多一个依赖就多一个版本冲突的风险；
 * 而且这里只需要 60 行。
 *
 * 两个表：
 * - `audio`  音频缓存 { key, blob, meta, at, size }
 * - `ledger` 账本    { id, day, engine, lines, chars, at }
 */

const DB_NAME = 'st-baibai-voice';
const DB_VERSION = 1;
export const STORE_AUDIO = 'audio';
export const STORE_LEDGER = 'ledger';

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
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
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('打不开本地数据库'));
    request.onblocked = () => reject(new Error('本地数据库被另一个标签页占用，请关掉多余的酒馆页面'));
  });
  return opening;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let request: IDBRequest<T>;
        const tx = db.transaction(store, mode);
        try {
          request = fn(tx.objectStore(store));
        } catch (error) {
          reject(error);
          return;
        }
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('本地数据库读写失败'));
        tx.onabort = () => reject(tx.error || new Error('本地数据库事务中断'));
      }),
  );
}

export function idbGet<T>(store: string, key: string): Promise<T | undefined> {
  return run<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
}

export function idbPut<T>(store: string, value: T): Promise<void> {
  return run<IDBValidKey>(store, 'readwrite', (s) => s.put(value as any)).then(() => undefined);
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
