import { hostWindow } from './env';

/**
 * 用过的渠道（WORK.md §6.12 用量页）。
 *
 * 用量页要显示**余额**，但只能显示"真花钱用过"的渠道：
 * 填了密钥却一次没用的渠道不该占一行（用户 2026-12-12 的要求）。
 *
 * 记在哪：宿主的 localStorage（和 deviceId 一样）。**不写进设置**——
 * 设置是用户看得见、会导出备份的东西，这种"上次用过"的流水不该进那里，
 * 否则每次生成都要整份设置回写一次。
 *
 * 什么时候记：合成成功（含试听）记 voice，现场生成音效成功记 sfx。
 * 失败的请求不记：没花出去的钱不该让一个坏渠道一直挂在用量页上。
 */

export type UsedKind = 'voice' | 'sfx';

export interface UsedChannel {
  engine: string;
  /** 最近一次用它的时间（毫秒） */
  at: number;
  /** 用它做过什么：voice = 语音，sfx = 音效 */
  kinds: UsedKind[];
}

interface UsedRow {
  at: number;
  kinds: UsedKind[];
}

const KEY = 'st-voice:used-channels';
const KINDS: UsedKind[] = ['voice', 'sfx'];

function readAll(): Record<string, UsedRow> {
  try {
    const raw = hostWindow.localStorage.getItem(KEY);
    if (!raw) return {};
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? (data as Record<string, UsedRow>) : {};
  } catch {
    return {};
  }
}

function writeAll(map: Record<string, UsedRow>): void {
  try {
    hostWindow.localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* 隐私模式 / 配额满：记不住就算了，用量页少一行而已 */
  }
}

function cleanKinds(input: unknown): UsedKind[] {
  const list = Array.isArray(input) ? input.map(String) : [];
  return KINDS.filter((kind) => list.includes(kind));
}

/** 记一次"用过了"。生成成功后调用。 */
export function markUsed(engine: string, kind: UsedKind = 'voice'): void {
  const id = String(engine || '').trim();
  if (!id) return;
  const all = readAll();
  const kinds = new Set<UsedKind>(cleanKinds(all[id]?.kinds));
  kinds.add(kind);
  all[id] = { at: Date.now(), kinds: [...KINDS.filter((item) => kinds.has(item))] };
  writeAll(all);
}

/** 用过的渠道，最近用的排前面。 */
export function usedChannels(): UsedChannel[] {
  return Object.entries(readAll())
    .map(([engine, row]) => ({
      engine,
      at: Number(row?.at) || 0,
      kinds: cleanKinds(row?.kinds),
    }))
    .filter((row) => row.engine)
    .sort((a, b) => b.at - a.at);
}

/** 清掉记录（换号 / 想重新开始统计时用）。不传 engine = 全清。 */
export function forgetUsed(engine?: string): void {
  const id = String(engine || '').trim();
  if (!id) {
    writeAll({});
    return;
  }
  const all = readAll();
  delete all[id];
  writeAll(all);
}
