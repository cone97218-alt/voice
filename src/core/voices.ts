import { idbAll, idbDelete, idbGet, idbPut, STORE_VOICES } from './idb';

/**
 * 音色库（WORK.md §6.7）：**全部数据放 IndexedDB**（用户 2026-12-12 定），
 * 不塞进 localStorage 的设置里——收藏会越攒越多，还会带标签和备注。
 *
 * 一条记录 = 一个收藏的音色：
 * ```ts
 * { id, engine, voice, name, note, tags[], lang, exclusiveTo, at }
 * ```
 * - `id` = `${engine}:${voice}`（同一个音色在同一家引擎里唯一；不同引擎同 ID 分开存）
 * - `name` 用户自己取的名字，空就用引擎给的原名
 * - `tags` 自由标签（性别 / 年龄 / 风格…），界面上按标签筛
 * - `lang` 语种代码，音色库**默认按语种分组**
 * - `exclusiveTo` 独占绑定到某个人（角色名）；绑了之后不进随机库（§6.7.3）
 */

export interface FavoriteVoice {
  id: string;
  engine: string;
  /** 引擎那边的音色 ID（请求里发这个） */
  voice: string;
  /** 引擎给的原始名字 */
  source?: string;
  /** 用户自己取的名字 */
  name: string;
  note: string;
  tags: string[];
  /** 语种代码：zh / en / ja …，空 = 未分类 */
  lang: string;
  /** 性别（v0.3.0 内置的固定枚举，筛选也用它）：male / female / neutral / 空 */
  gender?: string;
  /** 年龄（v0.3.0 内置的固定枚举）：child / teen / adult / elder / 空 */
  age?: string;
  /** 用户自己分的组（自由文字，空 = 不分组） */
  group?: string;
  /** 独占绑定到某个角色名；空 = 谁都能用 */
  exclusiveTo: string;
  /** 参考音频（§6.7.4：它是"音色"的属性，不是人物属性）；只存着，接引擎要等参考音频通道 */
  refAudioName?: string;
  refAudio?: Blob;
  at: number;
}

/**
 * 固定枚举（用户 2026-12-12 定的分工）：
 * - **性别 / 年龄 = 内置固定项**，筛选下拉直接用它们，不再让用户自己打；
 * - **标签 = 固定的音色描述词表**，只能从里面勾，不再自由输入（自由的那部分留给了「分组」）；
 * - **分组 = 用户自己起名**，用来做"我的常用 / 反派 / 旁白"这种私有分类。
 */
export const GENDERS: Array<[string, string]> = [
  ['male', '男'],
  ['female', '女'],
  ['neutral', '中性'],
];

export const AGES: Array<[string, string]> = [
  ['child', '儿童'],
  ['teen', '少年'],
  ['adult', '青年'],
  ['middle', '中年'],
  ['elder', '老年'],
];

export const FIXED_TAGS = [
  '温柔',
  '低沉',
  '磁性',
  '清亮',
  '沙哑',
  '甜美',
  '冷静',
  '活泼',
  '慵懒',
  '严肃',
  '病娇',
  '旁白',
  '反派',
  '少年感',
  '成熟感',
];

export function genderLabel(value: string | undefined): string {
  return GENDERS.find(([id]) => id === value)?.[1] || '';
}

export function ageLabel(value: string | undefined): string {
  return AGES.find(([id]) => id === value)?.[1] || '';
}

export function favoriteId(engine: string, voice: string): string {
  return `${engine}:${voice}`;
}

function normalize(raw: any): FavoriteVoice {
  return {
    id: String(raw?.id || favoriteId(String(raw?.engine || ''), String(raw?.voice || ''))),
    engine: String(raw?.engine || ''),
    voice: String(raw?.voice || ''),
    source: String(raw?.source || ''),
    name: String(raw?.name || ''),
    note: String(raw?.note || ''),
    tags: Array.isArray(raw?.tags) ? raw.tags.map((tag: unknown) => String(tag)).filter(Boolean) : [],
    lang: String(raw?.lang || ''),
    gender: String(raw?.gender || ''),
    age: String(raw?.age || ''),
    group: String(raw?.group || ''),
    exclusiveTo: String(raw?.exclusiveTo || ''),
    refAudioName: raw?.refAudioName ? String(raw.refAudioName) : undefined,
    refAudio: raw?.refAudio instanceof Blob ? raw.refAudio : undefined,
    at: Number(raw?.at) || Date.now(),
  };
}

export async function listFavorites(): Promise<FavoriteVoice[]> {
  try {
    const rows = await idbAll<FavoriteVoice>(STORE_VOICES);
    return rows.map(normalize).sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

export async function getFavorite(engine: string, voice: string): Promise<FavoriteVoice | undefined> {
  try {
    const row = await idbGet<FavoriteVoice>(STORE_VOICES, favoriteId(engine, voice));
    return row ? normalize(row) : undefined;
  } catch {
    return undefined;
  }
}

/** 收藏一个音色；已经收藏过就原样返回（不覆盖用户改过的名字和标签）。 */
export async function addFavorite(input: {
  engine: string;
  voice: string;
  source?: string;
  name?: string;
  lang?: string;
}): Promise<FavoriteVoice> {
  const id = favoriteId(input.engine, input.voice);
  const existing = await getFavorite(input.engine, input.voice);
  if (existing) return existing;
  const row: FavoriteVoice = {
    id,
    engine: input.engine,
    voice: input.voice,
    source: input.source || '',
    name: input.name || input.source || input.voice,
    note: '',
    tags: [],
    lang: input.lang || '',
    exclusiveTo: '',
    at: Date.now(),
  };
  await idbPut(STORE_VOICES, row);
  return row;
}

export async function saveFavorite(row: FavoriteVoice): Promise<void> {
  await idbPut(STORE_VOICES, { ...row, at: row.at || Date.now() });
}

export async function removeFavorite(id: string): Promise<void> {
  await idbDelete(STORE_VOICES, id);
}

/** 标签/备注/语种/独占绑定的局部更新。 */
export async function patchFavorite(id: string, patch: Partial<FavoriteVoice>): Promise<FavoriteVoice | null> {
  const rows = await idbAll<FavoriteVoice>(STORE_VOICES);
  const found = rows.find((row) => row.id === id);
  if (!found) return null;
  const next = normalize({ ...found, ...patch, id });
  await idbPut(STORE_VOICES, next);
  return next;
}

/**
 * 随机挑音色时要用的候选池：**去掉被独占绑定的**（§6.7.3）。
 * 现在还没有「自动挑音色」，先把规则写在这里，做那个功能时直接用。
 */
export function randomPool(rows: FavoriteVoice[]): FavoriteVoice[] {
  return rows.filter((row) => !row.exclusiveTo);
}

/** 按语种分组（保留给"选中某语种时显示 ZH 表头"用）：先按语种堆，语种内按收藏时间。 */
export function groupByLang(rows: FavoriteVoice[]): Array<{ lang: string; rows: FavoriteVoice[] }> {
  const map = new Map<string, FavoriteVoice[]>();
  for (const row of rows) {
    const key = row.lang || '';
    const list = map.get(key) || [];
    list.push(row);
    map.set(key, list);
  }
  return [...map.entries()]
    .map(([lang, list]) => ({ lang, rows: list }))
    .sort((a, b) => (a.lang === '' ? 1 : b.lang === '' ? -1 : a.lang.localeCompare(b.lang)));
}

/** 音色库里出现过的引擎（筛选下拉用） */
export function voiceEngines(rows: FavoriteVoice[]): string[] {
  return [...new Set(rows.map((row) => row.engine).filter(Boolean))].sort();
}

/** 音色库里出现过的语种 */
export function voiceLangs(rows: FavoriteVoice[]): string[] {
  return [...new Set(rows.map((row) => row.lang).filter(Boolean))].sort();
}

/** 音色库里出现过的标签（按出现次数排，常用的靠前） */
export function voiceTags(rows: FavoriteVoice[]): string[] {
  const count = new Map<string, number>();
  for (const row of rows) for (const tag of row.tags) count.set(tag, (count.get(tag) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
}

/** 音色库里出现过的自定义分组 */
export function voiceGroups(rows: FavoriteVoice[]): string[] {
  return [...new Set(rows.map((row) => String(row.group || '')).filter(Boolean))].sort();
}

/** 音色库里出现过的性别（按固定顺序） */
export function voiceGenders(rows: FavoriteVoice[]): string[] {
  return GENDERS.map(([id]) => id).filter((id) => rows.some((row) => row.gender === id));
}

/** 音色库里出现过的年龄（按固定顺序） */
export function voiceAges(rows: FavoriteVoice[]): string[] {
  return AGES.map(([id]) => id).filter((id) => rows.some((row) => row.age === id));
}
