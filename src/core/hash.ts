/**
 * 请求哈希：缓存 key 就是它。
 *
 * 这里的边界必须想清楚，否则用户会遇到"改了音色还是老声音"或者"换个中转就全部重新计费"：
 *
 * 参与哈希：引擎 / 模型 / 音色 / 情绪 / 文本 / 格式 / 采样率 / 语速等所有影响声音的参数
 * 不参与：  密钥、中转地址、请求头、超时
 *
 * 小手机的 cache.js 就是按这个原则写的（Fish 的直连与中转共用同一份缓存）。
 */

function canonical(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${k}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return String(value);
}

export interface HashParts {
  engine: string;
  model: string;
  voice: string;
  /** 台词语言：换语种要重新生成（MiniMax / ElevenLabs 会真的换读法） */
  language?: string;
  emotion?: string;
  /** 心声 / 电话的播放处理（'' / 'inner' / 'phone'）：同一句带不带它，是两段不同的音频 */
  effect?: string;
  text: string;
  format?: string;
  sampleRate?: number;
  extras?: Record<string, unknown>;
}

export function hashParts(parts: HashParts): string {
  return canonical({
    engine: parts.engine,
    model: parts.model,
    voice: parts.voice,
    language: parts.language || '',
    emotion: parts.emotion || '',
    // 只有真带音效时才进哈希：普通台词的 key 和旧版本完全一样，不让整库缓存失效
    ...(parts.effect ? { effect: parts.effect } : {}),
    text: parts.text,
    format: parts.format || '',
    sampleRate: parts.sampleRate || 0,
    extras: parts.extras || {},
  });
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** 纯 JS SHA-256（照小手机 core/hash.js）：局域网 HTTP 无 crypto.subtle 时与 HTTPS 算出完全一致的 key */
function sha256Plain(bytes: Uint8Array): Uint8Array {
  const length = bytes.length;
  const blocks = Math.ceil((length + 9) / 64);
  const data = new Uint8Array(blocks * 64);
  data.set(bytes);
  data[length] = 0x80;
  const view = new DataView(data.buffer);
  const bits = length * 8;
  view.setUint32(data.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(data.length - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < blocks; block++) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block * 64 + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += k;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  h.forEach((x, i) => outView.setUint32(i * 4, x));
  return out;
}

/** SHA-256 前 16 字节 hex：优先 WebCrypto，无安全上下文时用纯 JS SHA-256（结果完全一致） */
export async function hashKey(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  let digest: Uint8Array;
  try {
    if (globalThis.crypto?.subtle) {
      digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
    } else {
      digest = sha256Plain(bytes);
    }
  } catch {
    digest = sha256Plain(bytes);
  }
  return [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
