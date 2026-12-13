import { hostDocument, hostWindow } from './env';

/**
 * 统一的极简 ZIP 打包 + 解包模块（零外部依赖）：
 * - `makeZip`：Store 模式（音频/图片已压缩，0 损极速）+ UTF-8 文件名；
 * - `readZip`：同时支持 Store（0）与 Deflate（8，走浏览器 DecompressionStream）；
 * - `downloadBlob`：iframe 安全的统一下载动作。
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  /** zip 里的文件名（含扩展名） */
  name: string;
  data: Uint8Array;
}

export function makeZip(entries: ZipEntry[]): Blob {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  const now = new Date();
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 文件名标志位
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    parts.push(local, entry.data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true); // UTF-8 文件名标志位
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);

    offset += local.length + size;
  }

  const cdSize = central.reduce((sum, item) => sum + item.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...parts, ...central, eocd] as unknown as BlobPart[], { type: 'application/zip' });
}

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const Ctor = (globalThis as any).DecompressionStream;
  if (typeof Ctor !== 'function') throw new Error('当前浏览器不支持解压压缩过的 ZIP，请重新导出不压缩的备份包');
  const stream = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new Ctor('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 从 ZIP 里读出所有条目 → 名字到字节的映射（支持 Store 与 Deflate） */
export async function readZip(blob: Blob): Promise<Map<string, Uint8Array>> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const out = new Map<string, Uint8Array>();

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

  for (let index = 0; index < count; index++) {
    if (at + 46 > buffer.length || view.getUint32(at, true) !== 0x02014b50) break;
    const method = view.getUint16(at + 10, true);
    const compSize = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const name = decoder.decode(buffer.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/') || offset + 30 > buffer.length) continue;
    const lNameLen = view.getUint16(offset + 26, true);
    const lExtraLen = view.getUint16(offset + 28, true);
    const start = offset + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(start, start + compSize);
    if (method === 0) out.set(name, new Uint8Array(raw));
    else if (method === 8) out.set(name, await inflateRaw(raw));
    else throw new Error(`不支持的 ZIP 压缩方式 (${method})：${name}`);
  }
  return out;
}

/** 统一下载动作（用宿主窗口的 URL / document，iframe 下也能正常下载）。 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const urlApi = hostWindow.URL || URL;
  const url = urlApi.createObjectURL(blob);
  const a = hostDocument.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  hostDocument.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => {
    try {
      urlApi.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }, 5000);
}
