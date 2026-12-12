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

/** sha256（有 WebCrypto 就用），拿不到就退回 FNV-1a 64 —— 只影响碰撞率，不影响正确性。 */
export async function hashKey(text: string): Promise<string> {
  try {
    if (globalThis.crypto?.subtle) {
      const bytes = new TextEncoder().encode(text);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    /* 退回下面 */
  }
  let a = 0x811c9dc5;
  let b = 0xcbf29ce4;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ (code + i), 0x01000193) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}
