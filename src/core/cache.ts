import { STORE_AUDIO, idbAll, idbClear, idbDelete, idbGet, idbPut } from './idb';
import { getSettings } from './settings';

/**
 * 音频缓存。
 *
 * 一条记录：{ key, blob, meta, at, size }
 * - key  请求哈希（见 core/hash.ts）
 * - meta { engine, model, voice, text, emotion } —— 只给界面显示用，不参与判断
 *
 * 淘汰策略：按 at（最近使用）从旧到新删，直到总量回到上限以内。
 * 上限来自设置（默认 200MB）；设成 0 等于关闭缓存。
 */

export interface CacheMeta {
  engine: string;
  model: string;
  voice: string;
  text: string;
  /** 说话人名字：跨音色缓存复用时限定匹配同名角色 */
  role?: string;
  /** 所属角色卡与聊天档：跨音色缓存复用严格限定在同一张角色卡、同一个聊天档内 */
  cardId?: string;
  chatId?: string;
  /** 第三方独立作用域（如相册留声的 workId）：有值时仅在同一篇留声内复用，不与正文或其他留声混用 */
  scopeId?: string;
  emotion?: string;
  /** 从小手机（或别的脚本）搬过来时，记一笔它原来的 key，方便核对 */
  legacyKey?: string;
}

export interface CacheRow {
  key: string;
  blob: Blob;
  meta: CacheMeta;
  at: number;
  size: number;
  /** 收藏标记（收藏的声音不会被"按最旧淘汰"优先删掉，界面上也能单独筛） */
  favorite?: boolean;
}

export interface CacheStats {
  count: number;
  bytes: number;
  limitBytes: number;
}

const MAX_BYTES = 200 * 1024 * 1024;

export function cacheLimitBytes(): number {
  const mb = getSettings().general.cacheLimitMB;
  return mb > 0 ? mb * 1024 * 1024 : 0;
}

export function cacheEnabled(): boolean {
  const general = getSettings().general;
  return general.cacheEnabled && general.cacheLimitMB > 0;
}

export async function cacheGet(key: string): Promise<Blob | null> {
  if (!cacheEnabled()) return null;
  try {
    const row = await idbGet<CacheRow>(STORE_AUDIO, key);
    if (!row?.blob) return null;
    // 命中就刷新时间，LRU 才不会把常用的删掉
    void idbPut(STORE_AUDIO, { ...row, at: Date.now() }).catch(() => {});
    return row.blob;
  } catch (error) {
    console.warn('[voice] 缓存读取失败', error);
    return null;
  }
}

export async function cachePut(key: string, blob: Blob, meta: CacheMeta): Promise<void> {
  if (!cacheEnabled()) return;
  try {
    await idbPut<CacheRow>(STORE_AUDIO, { key, blob, meta, at: Date.now(), size: blob.size });
    await trim();
  } catch (error) {
    // 缓存失败不能影响播放
    console.warn('[voice] 缓存写入失败', error);
  }
}

/** 这条已经有了吗（不取 blob，只点亮"可播放"状态用；比 cacheGet 轻得多） */
export async function cacheHas(key: string): Promise<boolean> {
  if (!cacheEnabled() || !key) return false;
  try {
    const row = await idbGet<CacheRow>(STORE_AUDIO, key);
    return !!row?.blob;
  } catch {
    return false;
  }
}

/** 超出上限就按最旧的删（**收藏的不删**：收藏是用户特意留下的）。 */
export async function trim(): Promise<number> {
  const limit = cacheLimitBytes() || MAX_BYTES;
  let removed = 0;
  try {
    const rows = await idbAll<CacheRow>(STORE_AUDIO);
    let total = rows.reduce((sum, row) => sum + (row.size || 0), 0);
    if (total <= limit) return 0;
    rows.sort((a, b) => (a.at || 0) - (b.at || 0));
    for (const row of rows) {
      if (total <= limit) break;
      if (row.favorite === true) continue;
      await idbDelete(STORE_AUDIO, row.key);
      total -= row.size || 0;
      removed += 1;
    }
  } catch (error) {
    console.warn('[voice] 缓存清理失败', error);
  }
  return removed;
}

export async function cacheStats(): Promise<CacheStats> {
  try {
    const rows = await idbAll<CacheRow>(STORE_AUDIO);
    return {
      count: rows.length,
      bytes: rows.reduce((sum, row) => sum + (row.size || 0), 0),
      limitBytes: cacheLimitBytes(),
    };
  } catch {
    return { count: 0, bytes: 0, limitBytes: cacheLimitBytes() };
  }
}

/** 音频库列表（新的在前），不含 blob，避免一次读几百兆进内存。 */
export async function cacheList(): Promise<Array<Omit<CacheRow, 'blob'>>> {
  const rows = await idbAll<CacheRow>(STORE_AUDIO);
  return rows
    .map(({ blob: _blob, ...rest }) => rest)
    .sort((a, b) => (b.at || 0) - (a.at || 0));
}

/** 收藏 / 取消收藏一条缓存（只动标记，不动音频）。 */
export async function cacheSetFavorite(key: string, favorite: boolean): Promise<void> {
  const row = await idbGet<CacheRow>(STORE_AUDIO, key);
  if (!row) return;
  await idbPut(STORE_AUDIO, { ...row, favorite });
}

export async function cacheRemove(key: string): Promise<void> {
  await idbDelete(STORE_AUDIO, key);
}

export async function cacheClear(): Promise<void> {
  await idbClear(STORE_AUDIO);
}

export async function cacheBlob(key: string): Promise<Blob | null> {
  const row = await idbGet<CacheRow>(STORE_AUDIO, key);
  return row?.blob || null;
}

/**
 * 按台词原文 + 角色名 + 角色卡/聊天档查找其他音色下已有的缓存音频（跨音色复用提示用）。
 * 严格限定在同一张角色卡、同一个聊天档内；开了新聊天档即使角色/台词相同也返回 null（正常重新生成）。
 */
export async function cacheFindByText(
  text: string,
  excludeKey = '',
  role = '',
  scope: { cardId?: string; chatId?: string; scopeId?: string } = {},
): Promise<CacheRow | null> {
  if (!cacheEnabled()) return null;
  const target = String(text || '').trim();
  if (!target) return null;
  const wantedRole = String(role || '').trim();
  const wantedCard = String(scope.cardId || '').trim();
  const wantedChat = String(scope.chatId || '').trim();
  const wantedScope = String(scope.scopeId || '').trim();
  try {
    const rows = await idbAll<CacheRow>(STORE_AUDIO);
    let best: CacheRow | null = null;
    for (const row of rows) {
      if (!row?.blob || row.key === excludeKey) continue;
      if (String(row.meta?.text || '').trim() !== target) continue;
      const rowScope = String(row.meta?.scopeId || '').trim();
      if (wantedScope) {
        // 留声/第三方独立作用域：严格限定同一篇作品
        if (rowScope !== wantedScope) continue;
      } else {
        // 正文聊天：不混入留声，且严格限定同一张角色卡、同一个聊天档
        if (rowScope) continue;
        const rowCard = String(row.meta?.cardId || '').trim();
        const rowChat = String(row.meta?.chatId || '').trim();
        if (wantedChat && rowChat !== wantedChat) continue;
        if (wantedCard && rowCard !== wantedCard) continue;
      }
      const rowRole = String(row.meta?.role || '').trim();
      if (wantedRole && rowRole !== wantedRole) continue;
      if (!best || (row.at || 0) > (best.at || 0)) best = row;
    }
    return best;
  } catch {
    return null;
  }
}
