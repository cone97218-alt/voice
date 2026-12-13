import { idbAll, idbDelete, idbPut, STORE_SOUNDS } from './idb';
import { hostWindow } from './env';

/**
 * 音效库（WORK.md §6.9，**字段与解析照小手机 `core/sounds.js` 对齐**）。
 *
 * - `kind` 类型：`sfx` 音效（响一下就完）/ `ambience` 氛围音（循环的底色）
 * - `layer` 层：**只有氛围音有** `bed` 底子 / `dot` 点缀；音效行是 `''`
 * - `strength` 轻重：`''` 没标 / `'轻'` / `'重'`（**模型就是按这两个字写标签**，
 *   以前用 light/heavy 是自己发明的，导致"按力度挑版本"永远不成立）
 *
 * 标签写法和小手机一致：`<sfx>名字|轻</sfx>`、`<ambience>雨声|轻</ambience>`、
 * 氛围音还可以 `<ambience>停</ambience>` 立刻停。
 * 同一名字下可以挂多个文件，播放时按力度挑一个、并**排除上次播的那条**。
 */

export type SoundKind = 'sfx' | 'ambience';
export type SoundLayer = '' | 'bed' | 'dot';
export type SoundStrength = '' | '轻' | '重';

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
  /** 时长（秒，能量到就存；拿不到写 0） */
  seconds?: number;
  /** 来源：'' 自己传的 / 'eleven' 现场生成的 / 'builtin' 托管在 GitHub 的默认音效 */
  source?: '' | 'eleven' | 'builtin';
  /** 备注 / 用途说明（给 AI 标注时参考；默认音效也可自由编辑） */
  describe?: string;
  /** 远端文件路径（相对 sounds/，首次播放时按需下载并缓存进 blob） */
  remoteFile?: string;
  at: number;
  blob?: Blob;
}

export const KIND_TEXT: Record<SoundKind, string> = { sfx: '音效', ambience: '氛围音' };
export const LAYER_TEXT: Record<'bed' | 'dot', string> = { bed: '底子', dot: '点缀' };

/** 解析出来的一个音效标记 */
export interface SoundTag {
  /** 在原文里的位置（去重、按顺序播用） */
  index: number;
  kind: SoundKind;
  name: string;
  strength: SoundStrength;
  /** 模型写的英文描述（生成模式下用得上） */
  describe: string;
  /** `<ambience>停</ambience>`：立刻停掉氛围音 */
  stop: boolean;
  raw: string;
}

const TAG = /<(sfx|ambience)\b[^>]*>([^<>]{0,300}?)<\/\1\s*>/gi;
const SOFT = ['轻', '轻轻', '轻声', '小声', '微弱', '隐约', '远处', '远远', '慢', '缓'];
const HARD = ['重', '用力', '猛', '猛烈', '急', '急促', '大声', '剧烈', '响', '快'];
const STOP = ['停', '停止', '无', '静', '安静', '没有', '关', 'stop', 'none', 'silence', 'off'];

/** 名字归一：去空格/尖括号/竖线/引号，最多 20 字（和模型写的一致才找得到） */
export function soundName(raw: string): string {
  return String(raw || '')
    .replace(/[<>|"“”'‘’]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .slice(0, 20);
}

function strengthOf(parts: string[]): SoundStrength {
  for (const part of parts) {
    const text = String(part || '').trim().toLowerCase();
    if (!text) continue;
    if (HARD.some((word) => text.includes(word))) return '重';
    if (SOFT.some((word) => text.includes(word))) return '轻';
  }
  return '';
}

function stopsOf(parts: string[]): boolean {
  return parts.some((part) => {
    const text = String(part || '').trim().toLowerCase();
    return !!text && STOP.includes(text);
  });
}

/** 把一段正文里的音效标记全解析出来（按出现顺序） */
export function parseSounds(text: string): SoundTag[] {
  const source = String(text ?? '');
  if (!/<(?:sfx|ambience)\b/i.test(source)) return [];
  const out: SoundTag[] = [];
  TAG.lastIndex = 0;
  let match = TAG.exec(source);
  while (match) {
    const kind: SoundKind = match[1].toLowerCase() === 'ambience' ? 'ambience' : 'sfx';
    const parts = String(match[2] || '').split(/[|｜]/);
    const firstIsStop = kind === 'ambience' && stopsOf([parts[0]]);
    const stop = firstIsStop || (kind === 'ambience' && stopsOf(parts.slice(1)));
    const name = firstIsStop ? '' : soundName(parts[0]);
    if (!name && !stop) {
      match = TAG.exec(source);
      continue;
    }
    const describe = parts
      .slice(1)
      .map((part) => String(part || '').trim())
      .filter((part) => /[a-z]{3,}/i.test(part))
      .join(' ');
    out.push({
      index: match.index,
      kind,
      name,
      strength: strengthOf(parts.slice(1)),
      describe,
      stop,
      raw: match[0],
    });
    match = TAG.exec(source);
  }
  return out;
}

/** 把音效标记整段去掉（关掉音效、或发给模型时用） */
export function withoutSounds(text: string): string {
  return String(text ?? '').replace(/<(sfx|ambience)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}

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

/** 宽松比较用：小写、去空格和 · 括号、去掉尾巴上的"声" */
function loose(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s·・()（）\[\]【】]/g, '')
    .replace(/声$/, '');
}

/**
 * 按名字找同一族的行（小手机 `findSounds`）：
 * 先精确，再宽松包含（双方都至少 2 个字），好几个都像时只留**长度最接近**的那个名字。
 */
export function findSounds(rows: SoundRow[], name: string, kind?: SoundKind): SoundRow[] {
  const wanted = soundName(name);
  if (!wanted) return [];
  const pool = kind ? rows.filter((row) => row.kind === kind) : [...rows];
  const exact = pool.filter((row) => row.name === wanted);
  if (exact.length) return exact;
  const key = loose(wanted);
  if (key.length < 2) return [];
  const near = pool.filter((row) => {
    const other = loose(row.name);
    return other.length >= 2 && (other === key || other.includes(key) || key.includes(other));
  });
  if (!near.length) return [];
  // 只留最接近的那个名字（避免"开门"命中"关门窗"这类）
  const names = [...new Set(near.map((row) => row.name))];
  const best = names.sort((a, b) => Math.abs(loose(a).length - key.length) - Math.abs(loose(b).length - key.length))[0];
  return near.filter((row) => row.name === best);
}

export interface PickOptions {
  strength?: SoundStrength;
  kind?: SoundKind;
  /** 上次播的那条的 id：多版本随机时排除它 */
  last?: string;
}

/** 挑一个版本：先按力度筛，排除上次那条，再随机（小手机 `pickSound`） */
export function pickSound(rows: SoundRow[], name: string, options: PickOptions = {}): SoundRow | null {
  let pool = findSounds(rows, name, options.kind);
  if (!pool.length) return null;
  const wanted = options.strength || '';
  if (wanted) {
    const same = pool.filter((row) => row.strength === wanted);
    if (same.length) pool = same;
    else {
      const neutral = pool.filter((row) => !row.strength);
      if (neutral.length) pool = neutral;
    }
  }
  const fresh = pool.filter((row) => row.id !== options.last);
  const list = fresh.length ? fresh : pool;
  return list[Math.floor(Math.random() * list.length)] || null;
}

/** 每次播放做一点微变化：音高 ±5%、音量 0.85–1、轻的再压到 0.55 */
export function variation(strength: SoundStrength): { rate: number; gain: number } {
  const rate = 0.95 + Math.random() * 0.1;
  const gain = 0.85 + Math.random() * 0.15;
  return { rate, gain: strength === '轻' ? gain * 0.55 : gain };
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

/** 同一个名字下的版本随机一个（旧接口，音效页试听用） */
export function pickVersion(rows: SoundRow[], name: string): SoundRow | null {
  return pickSound(rows, name);
}

/* ── GitHub 托管的默认音效库（原版 141 + pjy 95，按需下载并缓存进 IDB） ──── */

const REPO = 'cone97218-alt/voice';
const CATALOG_SEED_KEY = 'st-voice:sounds-catalog-v1';
const SOUND_HOSTS = [
  `https://fastly.jsdelivr.net/gh/${REPO}@main/sounds`,
  `https://gcore.jsdelivr.net/gh/${REPO}@main/sounds`,
  `https://cdn.jsdelivr.net/gh/${REPO}@main/sounds`,
  `https://raw.githubusercontent.com/${REPO}/main/sounds`,
];

function fetchBytesTimeout(url: string, timeoutMs: number): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('音效下载超时')), timeoutMs);
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => {
        clearTimeout(timer);
        if (!buf.byteLength) throw new Error('空音频');
        resolve(new Uint8Array(buf));
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function firstOk<T>(promises: Promise<T>[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let left = promises.length;
    if (!left) {
      reject(new Error('没有可用节点'));
      return;
    }
    let last: unknown;
    for (const p of promises) {
      p.then(resolve, (err) => {
        last = err;
        left -= 1;
        if (left === 0) reject(last || new Error('下载失败'));
      });
    }
  });
}

let seedingPromise: Promise<number> | null = null;

/**
 * 首次进入时从 GitHub 拉取默认音效目录（sounds/catalog.json）写入 IndexedDB：
 * - 只写元数据（秒级完成、不预先下载几十 MB 音频），播放时再按需缓存 blob；
 * - 每条都是普通 SoundRow，用户可以自由改备注、改分组、删除（删了不会再自动长回来）；
 * - 传 force=true 时补回缺失的默认音效（已存在的用户编辑记录不覆盖）。
 */
export async function ensureBuiltinSounds(force = false): Promise<number> {
  const store = hostWindow.localStorage || localStorage;
  if (!force) {
    try {
      if (store.getItem(CATALOG_SEED_KEY) === '1') return 0;
    } catch {
      /* ignore */
    }
  }
  if (seedingPromise) return seedingPromise;
  seedingPromise = (async () => {
    try {
      const bytes = await firstOk(SOUND_HOSTS.map((base) => fetchBytesTimeout(`${base}/catalog.json`, 10000)));
      const data = JSON.parse(new TextDecoder().decode(bytes)) as { sounds?: any[] };
      const list = Array.isArray(data?.sounds) ? data.sounds : [];
      if (!list.length) return 0;
      const existing = new Set((await listSounds()).map((row) => row.id));
      let added = 0;
      const now = Date.now();
      for (const item of list) {
        const id = String(item?.id || '');
        const name = String(item?.name || '').trim();
        const file = String(item?.file || '').trim();
        if (!id || !name || !file || existing.has(id)) continue;
        await idbPut<SoundRow>(STORE_SOUNDS, {
          id,
          name,
          group: String(item.group || ''),
          kind: item.kind === 'ambience' ? 'ambience' : 'sfx',
          layer: item.kind === 'ambience' ? (item.layer === 'dot' ? 'dot' : 'bed') : '',
          strength: item.strength === '轻' || item.strength === '重' ? item.strength : '',
          mime: String(item.mime || 'audio/mpeg'),
          size: Number(item.size) || 0,
          seconds: Number(item.seconds) || 0,
          source: 'builtin',
          describe: String(item.describe || ''),
          remoteFile: file,
          at: now,
        });
        added += 1;
      }
      try {
        store.setItem(CATALOG_SEED_KEY, '1');
      } catch {
        /* ignore */
      }
      return added;
    } catch (error) {
      console.warn('[voice] 拉取默认音效目录失败', error);
      return 0;
    } finally {
      seedingPromise = null;
    }
  })();
  return seedingPromise;
}

/** 获取一条音效的可播放 Blob：本地已有直接返回；远端托管的按需下载并缓存进 IndexedDB */
export async function resolveSoundBlob(row: SoundRow): Promise<Blob> {
  if (row.blob && row.blob.size > 0) return row.blob;
  if (!row.remoteFile) throw new Error(`音效「${row.name}」没有音频文件`);
  const cleanFile = row.remoteFile.replace(/^\/+/, '');
  const bytes = await firstOk(SOUND_HOSTS.map((base) => fetchBytesTimeout(`${base}/${cleanFile}`, 15000)));
  const blob = new Blob([bytes as unknown as BlobPart], { type: row.mime || 'audio/mpeg' });
  try {
    await saveSound({ ...row, blob, size: blob.size });
  } catch {
    /* 缓存写不进去也不影响本次播放 */
  }
  return blob;
}
