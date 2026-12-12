import { randomPool, type FavoriteVoice } from './voices';

/**
 * 自动挑音色（WORK.md §7-E9 / §6.7.3，对照小手机 `core/auto-voice.js` 的思路）。
 *
 * 小手机的做法是「先让模型从候选池里挑，池子里没有才去搜引擎库，挑完标上"自动挑的"」。
 * 这里先落**不需要模型的那一半**（稳定、免费、可预期）：
 * 从音色库候选池里按 语种 / 性别 / 年龄 / 风格 打分，取最高分里随机一个。
 *
 * 两条硬规则：
 * - **被独占绑定的音色不进随机池**（`exclusiveTo` 非空就直接排除，§6.7.3）
 * - 同一个人已经绑过音色、且池子里有更合适的，也不要乱换（调用方只在"没音色"时才调）
 */

export interface PickInput {
  /** 角色名：如果有独占绑定给他的音色，优先给这个人 */
  name?: string;
  /** 想要的语种（角色台词语言） */
  language?: string;
  /** 想要的性别 / 年龄 / 风格关键词，命中标签就加分 */
  want?: string[];
}

const GENDER_WORDS = ['男声', '女声', '中性', 'male', 'female'];
const AGE_WORDS = ['少年', '青年', '中年', '老年', '少女', 'child', 'young', 'old'];

function bag(row: FavoriteVoice): string[] {
  return [row.name, row.note, row.voice, ...row.tags].map((item) => String(item || '').toLowerCase());
}

/** 打分：语种一致 +30，名字/备注命中想要的关键词 +12/个，属于这个人的独占 +100 */
export function scoreVoice(row: FavoriteVoice, input: PickInput): number {
  let score = 0;
  const haystack = bag(row);
  const language = String(input.language || '').trim().toLowerCase();
  if (language && row.lang.toLowerCase() === language) score += 30;
  if (language && row.lang.toLowerCase().startsWith(language.split(/[-_]/)[0])) score += 10;

  for (const word of input.want || []) {
    const needle = String(word || '').trim().toLowerCase();
    if (!needle) continue;
    if (haystack.some((item) => item.includes(needle))) score += 12;
  }
  const name = String(input.name || '').trim();
  if (name && row.exclusiveTo === name) score += 100;
  return score;
}

/**
 * 从池子里挑一个：先排除被独占的音色（除非绑定的正是这个人），
 * 再按分数取最高的一档，同分随机 —— 这样同一个人换了聊天也不会永远同一个。
 */
export function pickVoice(rows: FavoriteVoice[], input: PickInput = {}): FavoriteVoice | null {
  const name = String(input.name || '').trim();
  const pool = randomPool(rows).filter((row) => !row.exclusiveTo || row.exclusiveTo === name);
  if (!pool.length) return null;

  let best = -1;
  let bucket: FavoriteVoice[] = [];
  for (const row of pool) {
    const score = scoreVoice(row, input);
    if (score > best) {
      best = score;
      bucket = [row];
    } else if (score === best) {
      bucket.push(row);
    }
  }
  return bucket[Math.floor(Math.random() * bucket.length)] || null;
}

/** 音色池摘要（界面上"候选 N 个、其中 M 个被独占"那句话） */
export function poolSummary(rows: FavoriteVoice[]): { total: number; usable: number; exclusive: number } {
  const exclusive = rows.filter((row) => !!row.exclusiveTo).length;
  return { total: rows.length, usable: rows.length - exclusive, exclusive };
}

/** 从标签里大致看出性别/年龄（给界面做快捷筛选用，猜不出就返回空）。 */
export function guessTraits(rows: FavoriteVoice[]): { genders: string[]; ages: string[] } {
  const tags = rows.flatMap((row) => row.tags.map((tag) => String(tag || '').toLowerCase()));
  return {
    genders: GENDER_WORDS.filter((word) => tags.some((tag) => tag.includes(word))),
    ages: AGE_WORDS.filter((word) => tags.some((tag) => tag.includes(word))),
  };
}
