import { hostWindow } from './env';

/**
 * 音频字节处理：把各家返回的东西统一成浏览器能播的 Blob。
 *
 * 三件事：
 * 1. 有的服务返回裸 PCM（没有文件头），要自己封一个 44 字节的 WAV 头，否则浏览器不认；
 * 2. 有的返回 G711（μ-law / A-law，电话音质），要解成 16 位 PCM；
 * 3. 有的返回 JSON（里面是 hex 或 base64），要先取出字节。
 */

const MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  pcm: 'audio/wav',
  pcmu: 'audio/wav',
  opus: 'audio/ogg',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
};

export function mimeOf(format: string): string {
  return MIME[String(format || '').toLowerCase()] || 'application/octet-stream';
}

/** 裸 PCM → WAV（16 位小端）。 */
export function wavePcm(bytes: Uint8Array, sampleRate = 24000, channels = 1): Uint8Array {
  if (bytes.length % 2) throw new Error('PCM 音频长度不是偶数，参数不对');
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw new Error('PCM 采样率无效');
  if (![1, 2].includes(channels)) throw new Error('PCM 声道数无效');
  const out = new Uint8Array(44 + bytes.length);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + bytes.length, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, bytes.length, true);
  out.set(bytes, 44);
  return out;
}

/** G711（μ-law / A-law）→ 16 位 PCM。 */
export function g711(bytes: Uint8Array, alaw = false): Uint8Array {
  const out = new Uint8Array(bytes.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < bytes.length; i += 1) {
    let b = bytes[i];
    let sample: number;
    if (alaw) {
      b ^= 0x55;
      const seg = (b & 112) >> 4;
      sample = (b & 15) << 4;
      if (seg === 0) sample += 8;
      else {
        sample += 264;
        if (seg > 1) sample <<= seg - 1;
      }
      sample = b & 128 ? sample : -sample;
    } else {
      b = ~b & 255;
      sample = (((b & 15) << 3) + 132) << ((b & 112) >> 4);
      sample = b & 128 ? 132 - sample : sample - 132;
    }
    view.setInt16(i * 2, sample, true);
  }
  return out;
}

/** hex 字符串 → 字节（MiniMax 之类会这样返回）。 */
export function hexBytes(hex: string): Uint8Array {
  const text = String(hex || '').trim();
  if (!text || text.length % 2 || !/^[\da-f]+$/i.test(text)) throw new Error('返回的音频数据无效');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function base64Bytes(text: string): Uint8Array {
  const clean = String(text || '').replace(/^data:[^,]+,/, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** 看文件头判断真实格式，比信服务声明的更可靠。 */
export function sniffFormat(bytes: Uint8Array): string {
  if (bytes.length < 4) return '';
  const head = String.fromCharCode(...bytes.slice(0, 4));
  if (head === 'RIFF') return 'wav';
  if (head.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'mp3';
  if (head === 'OggS') return 'opus';
  if (head === 'fLaC') return 'flac';
  return '';
}

/**
 * 统一出口：按请求里的 format 组装 Blob。
 * format 支持 `pcm_24000` 这种带下划线的写法（ElevenLabs 的命名）。
 */
export function toBlob(bytes: Uint8Array, format: string, sampleRate = 24000, channels = 1): Blob {
  let kind = String(format || '').toLowerCase().split('_')[0];
  let data = bytes;
  if (kind === 'pcmu' || kind === 'ulaw' || kind === 'alaw') {
    data = g711(bytes, kind === 'alaw');
    kind = 'pcm';
  }
  if (kind === 'pcm') {
    data = wavePcm(data, sampleRate, channels);
    kind = 'wav';
  }
  if (!data.length) throw new Error('语音接口没有返回音频');
  // 拦截中转/网关以 HTTP 200 返回的 JSON/HTML 错误文本，避免被当成坏音频缓存进 IDB
  if (kind !== 'wav' && data.length >= 8) {
    const headLen = Math.min(64, data.length);
    let allAsciiText = true;
    for (let i = 0; i < headLen; i += 1) {
      const b = data[i];
      if (!(b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126))) {
        allAsciiText = false;
        break;
      }
    }
    if (allAsciiText) {
      const snippet = new TextDecoder().decode(data.subarray(0, 300)).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
      throw new Error(`语音接口返回的不是音频，而是文本：「${snippet}」（多半是密钥、余额或中转配置问题）`);
    }
  }
  return new Blob([data as unknown as BlobPart], { type: mimeOf(kind) });
}

/** 音频时长（秒）：只给界面显示用，解不出来就返回 0。 */
export async function durationOf(blob: Blob): Promise<number> {
  let ctx: AudioContext | null = null;
  try {
    const Ctor = window.AudioContext || (window as any).webkitAudioContext;
    if (typeof Ctor !== 'function') return 0;
    ctx = new Ctor() as AudioContext;
    const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    const seconds = buffer.duration;
    return Number.isFinite(seconds) ? seconds : 0;
  } catch {
    return 0;
  } finally {
    try {
      await ctx?.close();
    } catch {
      /* ignore */
    }
  }
}

/* ── 真实增益播放（统一走宿主 hostWindow 的 Audio + AudioContext，避免跨 iframe 手势失效） ── */

let sharedGainCtx: AudioContext | null = null;

function getHostGainContext(): AudioContext | null {
  try {
    if (sharedGainCtx && sharedGainCtx.state !== 'closed') return sharedGainCtx;
    const win = hostWindow as any;
    const Ctor = win.AudioContext || win.webkitAudioContext || window.AudioContext || (window as any).webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    sharedGainCtx = new Ctor() as AudioContext;
    return sharedGainCtx;
  } catch {
    return null;
  }
}

/** 在宿主窗口创建与 hostWindow.AudioContext 同域的 Audio 元素与 ObjectURL */
export function createHostAudio(blob: Blob): { audio: HTMLAudioElement; url: string; revoke: () => void } {
  const win = hostWindow as any;
  const UrlApi = win.URL || URL;
  const AudioCtor = win.Audio || Audio;
  const url = UrlApi.createObjectURL(blob);
  const audio = new AudioCtor(url) as HTMLAudioElement;
  audio.crossOrigin = 'anonymous';
  return {
    audio,
    url,
    revoke: () => {
      try {
        UrlApi.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    },
  };
}

/**
 * 给宿主 HTMLAudioElement 挂载真实增益（支持 0.2–2.0 衰减与放大，绕开 iOS/移动端 audio.volume 只读限制）。
 * 超过 100% 时串联柔和压缩器，显著提升响度同时避免削波破音。
 * 返回异步准备函数（play 前 await 以确保 AudioContext 已 resume）与清理函数。
 */
export function attachAudioGain(el: HTMLAudioElement, rawGain: number): { prepare: () => Promise<void>; cleanup: () => void } {
  const gain = Number.isFinite(rawGain) && rawGain >= 0 ? Math.min(2.5, Math.max(0, rawGain)) : 1;
  if (Math.abs(gain - 1) < 0.01) {
    try {
      el.volume = 1;
    } catch {
      /* ignore */
    }
    return { prepare: async () => undefined, cleanup: () => undefined };
  }
  const ctx = getHostGainContext();
  if (ctx) {
    try {
      const source = ctx.createMediaElementSource(el);
      const gainNode = ctx.createGain();
      gainNode.gain.value = gain;
      let limiter: DynamicsCompressorNode | null = null;
      if (gain > 1 && typeof ctx.createDynamicsCompressor === 'function') {
        limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -3;
        limiter.knee.value = 12;
        limiter.ratio.value = 8;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.12;
        source.connect(gainNode);
        gainNode.connect(limiter);
        limiter.connect(ctx.destination);
      } else {
        source.connect(gainNode);
        gainNode.connect(ctx.destination);
      }
      try {
        el.volume = 1;
      } catch {
        /* ignore */
      }
      return {
        prepare: async () => {
          if (ctx.state === 'suspended') {
            try {
              await ctx.resume();
            } catch {
              /* ignore */
            }
          }
        },
        cleanup: () => {
          try {
            source.disconnect();
            gainNode.disconnect();
            limiter?.disconnect();
          } catch {
            /* ignore */
          }
        },
      };
    } catch {
      /* 回退到原生 volume */
    }
  }
  try {
    el.volume = Math.min(1, Math.max(0, gain));
  } catch {
    /* ignore */
  }
  return { prepare: async () => undefined, cleanup: () => undefined };
}
