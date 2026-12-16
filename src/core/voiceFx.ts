/**
 * 心声 / 电话的**播放前处理**（WORK.md §11.9 第 15 条，照小手机 `core/voice-fx.js` 的思路）。
 *
 * 标注阶段我们只让模型在情绪字段开头写「心声·」或「电话·」：
 * - `心声·难过` → 引擎读到的情绪是「难过」（前缀不能给引擎，S3 会把它念成说戏）；
 * - `电话·开心` → 引擎读到的情绪是「开心」。
 *
 * 生成阶段（`core/tts.ts` 的 synthesize / audition）拿到音频后再做 DSP：
 * - 心声：放慢 0.93、低通 6.5kHz、降增益 0.8、前面垫 50ms 静音——贴近耳边压低了说；
 * - 电话：窄带（380Hz 高通 ×2 + 3300Hz 低通 ×2）+ 1.7kHz 抬一点 + 轻微削波，听筒味。
 *
 * 处理结果直接进缓存，所以同一句只会处理一次；缓存 key 里带 effect，
 * 同一句「电话·开心」和「开心」不会互相顶掉。浏览器不支持 OfflineAudioContext
 * 或解不开这个音频时，**原样返回**，绝不让一句台词因为音效放不出来。
 */

export type VoiceEffect = '' | 'inner' | 'phone';

const INNER = /心声|内心独白|内心|心里话|独白|inner ?voice|inner ?thoughts?/gi;
const PHONE = /电话里|电话|通话|听筒|对讲机|over the phone|on the phone|phone call|telephone|phone/gi;
const EDGES = /^[\s·・|,，、:：/\\\-—_()（）]+|[\s·・|,，、:：/\\\-—_()（）]+$/g;

/**
 * 从情绪里认出「心声 / 电话」，并把前缀剥掉。
 * 只剩前缀（`心声·`）时回落 `calm`，和手机一样，别把空情绪发给引擎。
 */
export function voiceEffect(emotion: string): { effect: VoiceEffect; emotion: string } {
  const raw = String(emotion ?? '');
  let effect: VoiceEffect = '';
  let rest = raw;
  INNER.lastIndex = 0;
  PHONE.lastIndex = 0;
  if (INNER.test(rest)) effect = 'inner';
  else if (PHONE.test(rest)) effect = 'phone';
  if (!effect) return { effect: '', emotion: raw };
  INNER.lastIndex = 0;
  PHONE.lastIndex = 0;
  rest = rest
    .replace(INNER, ' ')
    .replace(PHONE, ' ')
    .replace(/\s+/g, ' ')
    .replace(EDGES, '')
    .replace(/[·・]\s*[·・]+/g, '·')
    .trim();
  return { effect, emotion: rest || 'calm' };
}

/** 缓存 key 里用的「情绪 + 音效」标识：effects 不同 = 两段不同的音频（inner2 区分新版立体声混响心声） */
export function emotionKey(emotion: string): string {
  const { effect, emotion: clean } = voiceEffect(emotion);
  if (!effect) return clean;
  return `${effect === 'inner' ? 'inner2' : effect}|${clean}`;
}

function filter(ctx: OfflineAudioContext, type: BiquadFilterType, frequency: number, Q = 0.7, gain = 0): BiquadFilterNode {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = frequency;
  node.Q.value = Q;
  node.gain.value = gain;
  return node;
}

function crunch(amount: number): Float32Array<ArrayBuffer> {
  const count = 1024;
  const curve = new Float32Array(new ArrayBuffer(count * Float32Array.BYTES_PER_ELEMENT));
  for (let i = 0; i < count; i += 1) {
    const x = (i / (count - 1)) * 2 - 1;
    curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  return curve;
}

/** AudioBuffer → 16 位 WAV Blob（处理结果要能直接播） */
function waveOf(buffer: AudioBuffer): Blob {
  const channels = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const frames = buffer.length;
  const view = new DataView(new ArrayBuffer(44 + frames * channels * 2));
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + frames * channels * 2, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, frames * channels * 2, true);
  const data = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  let offset = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = Math.max(-1, Math.min(1, data[channel][frame]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

function offlineContext(channels: number, length: number, sampleRate: number): OfflineAudioContext | null {
  const Ctor =
    (globalThis as any).OfflineAudioContext ||
    (globalThis as any).webkitOfflineAudioContext ||
    (typeof window !== 'undefined' ? (window as any).OfflineAudioContext || (window as any).webkitOfflineAudioContext : null);
  if (typeof Ctor !== 'function') return null;
  try {
    return new Ctor(channels, length, sampleRate) as OfflineAudioContext;
  } catch {
    return null;
  }
}

async function decode(blob: Blob): Promise<AudioBuffer | null> {
  const Ctor = (globalThis as any).AudioContext || (typeof window !== 'undefined' ? (window as any).AudioContext || (window as any).webkitAudioContext : null);
  if (typeof Ctor !== 'function') return null;
  let ctx: AudioContext | null = null;
  try {
    ctx = new Ctor() as AudioContext;
    const bytes = await blob.arrayBuffer();
    const buffer = await ctx.decodeAudioData(bytes);
    return buffer;
  } catch {
    return null;
  } finally {
    try {
      await ctx?.close();
    } catch {
      /* ignore */
    }
  }
}

/** 构造双声道立体声衰减脉冲响应（完全复刻小手机 ST-iPhonie/core/voice-fx.js 的 room()） */
function makeRoomImpulse(ctx: OfflineAudioContext, seconds = 2.4): AudioBuffer {
  const length = Math.max(1, Math.round(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c += 1) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3.2);
    }
  }
  return buffer;
}

/**
 * 心声 / 电话的实际处理。`effect` 为空或环境不支持时返回原 Blob。
 * 注意：返回的是 **WAV**（重采样过），缓存里存的也是它。
 */
export async function applyVoiceEffect(blob: Blob, effect: VoiceEffect): Promise<Blob> {
  if (!effect) return blob;
  try {
    const source = await decode(blob);
    if (!source) return blob;
    // 复刻小手机原版：心声保持原速 1.0（不降调变闷），留足 2.4s 立体声混响尾音自然消散
    const tail = effect === 'inner' ? 2.4 : 0.04;
    const seconds = source.duration + tail;
    const length = Math.max(1, Math.ceil(seconds * source.sampleRate));
    // 电话是单声道听筒；心声固定 2 声道立体声（即使源音频是单声道也能在双耳自然铺开）
    const channels = effect === 'phone' ? 1 : 2;
    const ctx = offlineContext(channels, length, source.sampleRate);
    if (!ctx) return blob;

    const input = ctx.createBufferSource();
    input.buffer = source;

    if (effect === 'phone') {
      // 听筒：没有低频也没有高频，中频顶出来，再带一点轻微的破音
      const shape = ctx.createWaveShaper();
      shape.curve = crunch(4);
      shape.oversample = '2x';
      const out = ctx.createGain();
      out.gain.value = 0.8;
      input
        .connect(filter(ctx, 'highpass', 380, 0.9))
        .connect(filter(ctx, 'highpass', 380, 0.9))
        .connect(filter(ctx, 'peaking', 1700, 1.1, 6))
        .connect(shape)
        .connect(filter(ctx, 'lowpass', 3300, 1))
        .connect(filter(ctx, 'lowpass', 3300, 1))
        .connect(out)
        .connect(ctx.destination);
    } else {
      // 心声（完全复刻小手机原版）：原速清澈干声 + 35ms 预延迟 + 2.4s 双声道立体声空灵混响
      const dry = ctx.createGain();
      dry.gain.value = 0.72;
      input.connect(filter(ctx, 'lowpass', 7000, 0.6)).connect(dry).connect(ctx.destination);

      const delay = ctx.createDelay(0.2);
      delay.delayTime.value = 0.035;
      const verb = ctx.createConvolver();
      verb.buffer = makeRoomImpulse(ctx, 2.4);
      const wet = ctx.createGain();
      wet.gain.value = 0.55;
      input
        .connect(delay)
        .connect(verb)
        .connect(filter(ctx, 'highpass', 250, 0.7))
        .connect(filter(ctx, 'lowpass', 4200, 0.7))
        .connect(wet)
        .connect(ctx.destination);
    }

    input.start(0);
    const rendered = await ctx.startRendering();
    return waveOf(rendered);
  } catch (error) {
    console.warn('[voice] 心声 / 电话音效处理失败，按原声播放', error);
    return blob;
  }
}
