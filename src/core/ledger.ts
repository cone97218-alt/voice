import { deviceId } from './env';
import { STORE_LEDGER, idbAll, idbClear, idbGet, idbPut } from './idb';

/**
 * 账本：只记数字，不记说了什么。
 *
 * 一行 = 一天 + 一个引擎；多设备各写各的文档（id 里带设备），读的时候相加，
 * 所以两台设备同时往酒馆里存也不会互相覆盖。
 *
 * 记什么：句数 + 字数。这两项是所有引擎都能算的；钱要按各家单价算，
 * 那是"余额"的事，不在这里（见 engines/*.ts 的 balance()）。
 */

export interface LedgerRow {
  /** `${day}|${engine}` */
  id: string;
  day: string;
  engine: string;
  device: string;
  lines: number;
  chars: number;
  at: number;
}

export interface LedgerDay {
  day: string;
  total: { lines: number; chars: number };
  byEngine: Record<string, { lines: number; chars: number }>;
}

const pad = (n: number): string => String(n).padStart(2, '0');

export function dayOf(time = Date.now()): string {
  const d = new Date(time);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 记一句。只在新生成时调用（缓存命中不算，否则统计会虚高）。 */
export async function ledgerVoice(engine: string, text: string, count = 1): Promise<void> {
  const day = dayOf();
  const id = `${day}|${engine}|${deviceId()}`;
  try {
    const old = await idbGet<LedgerRow>(STORE_LEDGER, id);
    await idbPut<LedgerRow>(STORE_LEDGER, {
      id,
      day,
      engine,
      device: deviceId(),
      lines: (old?.lines || 0) + count,
      chars: (old?.chars || 0) + String(text || '').length,
      at: Date.now(),
    });
  } catch (error) {
    console.warn('[voice] 账本写入失败', error);
  }
}

/** 按天汇总（含所有设备）。 */
export async function ledgerDays(from = '0000-00-00', to = '9999-99-99'): Promise<LedgerDay[]> {
  const rows = await idbAll<LedgerRow>(STORE_LEDGER);
  const days = new Map<string, LedgerDay>();
  for (const row of rows) {
    if (row.day < from || row.day > to) continue;
    const entry = days.get(row.day) || { day: row.day, total: { lines: 0, chars: 0 }, byEngine: {} };
    entry.total.lines += row.lines || 0;
    entry.total.chars += row.chars || 0;
    const by = entry.byEngine[row.engine] || { lines: 0, chars: 0 };
    by.lines += row.lines || 0;
    by.chars += row.chars || 0;
    entry.byEngine[row.engine] = by;
    days.set(row.day, entry);
  }
  return [...days.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
}

export async function ledgerTotal(): Promise<{ lines: number; chars: number }> {
  const rows = await idbAll<LedgerRow>(STORE_LEDGER);
  return rows.reduce(
    (sum, row) => ({ lines: sum.lines + (row.lines || 0), chars: sum.chars + (row.chars || 0) }),
    { lines: 0, chars: 0 },
  );
}

export async function ledgerClear(): Promise<void> {
  await idbClear(STORE_LEDGER);
}
