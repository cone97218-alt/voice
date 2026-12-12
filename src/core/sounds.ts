import { idbAll, idbDelete, idbPut, STORE_SOUNDS } from './idb';

/**
 * 音效库（WORK.md §6.9）：全部放 IndexedDB，音频是二进制，更不能进 localStorage。
 *
 * 分类照抄原小手机（`_refs/ST-iPhonie/core/sounds.js`），不自己发明：
 * - `kind` 类型：`sfx` 音效（响一下就完）/ `ambience` 氛围音（循环的底色）
 * - `layer` 层（只有氛围音用）：`bed` 底子（一直循环）/ `dot` 点缀（偶尔冒一下）
 * - `strength` 轻重：`light` 轻 / `heavy` 重
 *
 * **同一个名字下可以挂多个文件**，播放时随机挑一个（多版本随机，避免每次都一样）。
 */

export type SoundKind = 'sfx' | 'ambience';
export type SoundLayer = 'bed' | 'dot';
export type SoundStrength = 'light' | 'heavy';

export interface SoundRow {
  id: string;
  /** 名字，同名 = 同一个音效的不同版本 */
  name: string;
  group: string;
  kind: SoundKind;
  layer: SoundLayer;
  strength: SoundStrength;
  mime: string;
  size: number;
  at: number;
  blob: Blob;
}

export const KIND_TEXT: Record<SoundKind, string> = { sfx: '音效', ambience: '氛围音' };
export const LAYER_TEXT: Record<SoundLayer, string> = { bed: '底子', dot: '点缀' };
export const STRENGTH_TEXT: Record<SoundStrength, string> = { light: '轻', heavy: '重' };

export function newSoundId(): string {
  return `snd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export async function listSounds(): Promise<SoundRow[]> {
  try {
    const rows = await idbAll<SoundRow>(STORE_SOUNDS);
    return rows.sort((a, b) => (a.name === b.name ? b.at - a.at : a.name.localeCompare(b.name)));
  } catch {
    return [];
  }
}

export async function saveSound(row: SoundRow): Promise<void> {
  await idbPut(STORE_SOUNDS, row);
}

export async function removeSound(id: string): Promise<void> {
  await idbDelete(STORE_SOUNDS, id);
}

/** 同名多版本里随机挑一个（这就是「同一个名字下挂多个文件，随机播一个」）。 */
export function pickVersion(rows: SoundRow[], name: string): SoundRow | null {
  const same = rows.filter((row) => row.name === name);
  if (!same.length) return null;
  return same[Math.floor(Math.random() * same.length)];
}

/** 按名字归并：一行 = 一个音效名字，下面挂 N 个版本。 */
export function groupSounds(rows: SoundRow[]): Array<{ name: string; rows: SoundRow[] }> {
  const map = new Map<string, SoundRow[]>();
  for (const row of rows) {
    const key = row.name || '未命名';
    const list = map.get(key) || [];
    list.push(row);
    map.set(key, list);
  }
  return [...map.entries()]
    .map(([name, list]) => ({ name, rows: list }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 从文件名猜个名字：去掉扩展名，去掉「_1」「-v2」这种版本后缀。 */
export function nameFromFile(fileName: string): string {
  return String(fileName || '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[-_ ]?v?\d+$/i, '')
    .trim();
}
