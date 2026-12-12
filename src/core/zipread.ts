/**
 * 极小的 ZIP **读取**（只认 store / 不压缩，也就是我们自己 `makeZip` 打出来的那种）。
 *
 * 用途只有一个：把别的设备（例如之前那台 iPhone）导出的备份包读回来。
 * 所以不做 inflate（不需要额外依赖），遇到压缩过的条目会明确报错，让用户重新导出。
 */

interface Entry {
  name: string;
  offset: number;
  size: number;
  method: number;
}

/** 从 ZIP 里读出所有条目 → 名字到字节的映射 */
export async function readZip(blob: Blob): Promise<Map<string, Uint8Array>> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const out = new Map<string, Uint8Array>();

  // 找 EOCD（末尾 22 字节起，含注释时往回扫）
  let eocd = -1;
  for (let at = buffer.length - 22; at >= 0 && at > buffer.length - 22 - 65535; at--) {
    if (view.getUint32(at, true) === 0x06054b50) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new Error('这不是一个 zip 文件（找不到目录区）');

  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries: Entry[] = [];

  for (let index = 0; index < count; index++) {
    if (at + 46 > buffer.length || view.getUint32(at, true) !== 0x02014b50) break;
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const name = decoder.decode(buffer.subarray(at + 46, at + 46 + nameLength));
    entries.push({ name, offset, size, method });
    at += 46 + nameLength + extraLength + commentLength;
  }

  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    if (entry.method !== 0) {
      throw new Error(`备份包里的 ${entry.name} 是压缩过的，请用「导出全量备份」重新导出一次`);
    }
    if (entry.offset + 30 > buffer.length) continue;
    const nameLength = view.getUint16(entry.offset + 26, true);
    const extraLength = view.getUint16(entry.offset + 28, true);
    const start = entry.offset + 30 + nameLength + extraLength;
    out.set(entry.name, buffer.subarray(start, start + entry.size));
  }
  return out;
}
