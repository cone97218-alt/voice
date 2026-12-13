import { getSTContext } from './env';
import { HttpError, httpReason, request } from './http';
import { maskKey } from './keys';
import { getSettings } from './settings';
import { parseSounds, soundName } from './sounds';
import { markUsed } from './used';

/**
 * 现场生成音效（WORK.md §6.9 G7）：**借 ElevenLabs 的 sound-generation**，
 * 给"正文标出来、库里却没有"的音效现场做一个，做完直接进本地音效库。
 *
 * 为什么走 ElevenLabs：
 * - 它的 `/v1/sound-generation` 是"文字描述 → 音效"，几秒钟出，几百毫秒就够短；
 * - 用户在引擎页已经填过 ElevenLabs 的密钥 / 中转，这里直接复用，不额外要配置；
 * - 不自己拼模型、不碰酒馆的生成接口。
 *
 * 只在用户点「生成」时发请求：绝不自动烧钱。
 */

const BASE = 'https://api.elevenlabs.io';
const MIN_SECONDS = 0.5;
const MAX_SECONDS = 30;
const MAX_TEXT = 450;
const MODEL = 'eleven_text_to_sound_v3';

export interface SfxGenOptions {
  /** 英文/中文描述都行，ElevenLabs 对英文描述更准 */
  prompt: string;
  /** 想要多长（秒）；0 / 缺省 = 让 ElevenLabs 自己定 */
  seconds?: number;
  /** 提示词影响度 0–1：越高越照描述来，越低越发散（默认 0.3） */
  influence?: number;
  /** 要循环（氛围音常用）；wav 不能循环 */
  loop?: boolean;
  signal?: AbortSignal;
}

export interface SfxGenResult {
  blob: Blob;
  mime: string;
  /** 实际用了哪把密钥的尾号，方便核对 */
  keyTail: string;
  /** 这次花了多少额度（ElevenLabs 的 character-cost 头，拿不到就是 0） */
  cost: number;
}

/** 描述清洗：去代码围栏、去 "Prompt:" 前缀、去包裹引号、压空白（照小手机 sfxPromptText） */
export function cleanPrompt(text: unknown): string {
  return String(text ?? '')
    .replace(/^```[\s\S]*?\n|```$/g, '')
    .replace(/^\s*(?:prompt|描述)\s*[:：]\s*/i, '')
    .replace(/^["'“”「」]+|["'“”「」]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

function elevenConn(): Record<string, any> | null {
  return getSettings().connections.elevenlabs || null;
}

/** 能不能现场生成：'' = 可以，否则是人话原因 */
export function sfxGenReason(): string {
  const conn = elevenConn();
  if (!conn) return '还没配置 ElevenLabs 引擎';
  const keys = Array.isArray(conn.keys) ? conn.keys.filter(Boolean) : [];
  if (!keys.length) return '先去「引擎」页给 ElevenLabs 填一把 API Key';
  return '';
}

/** 密钥顺序：从"正在用"那把开始转一圈（和合成那条路保持一致）。 */
function keyOrder(conn: Record<string, any>): string[] {
  const keys: string[] = (Array.isArray(conn?.keys) ? conn.keys : []).map(String).filter(Boolean);
  if (!keys.length) return [];
  const start = Math.min(Math.max(0, Number(conn?.current) || 0), keys.length - 1);
  return [...keys.slice(start), ...keys.slice(0, start)];
}

function baseOf(conn: Record<string, any>): string {
  return String(conn?.relay || BASE)
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v[12]$/i, '');
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * 生成一段音效。返回的 Blob 直接能存进音效库。
 * 失败会把服务端原话（打码后）抛出来，界面 toast 出来就行。
 */
export async function generateSfx(options: SfxGenOptions): Promise<SfxGenResult> {
  const reason = sfxGenReason();
  if (reason) throw new Error(reason);
  const text = cleanPrompt(options.prompt);
  if (text.length < 2) throw new Error('描述太短了：写一句“雨点打在窗玻璃上”这种');

  const conn = elevenConn()!;
  const keys = keyOrder(conn);
  const seconds = Number(options.seconds) || 0;
  const payload: Record<string, unknown> = {
    text,
    model_id: MODEL,
    // 默认 0.3（照小手机）：太高会非常死板
    prompt_influence: clamp(Number(options.influence ?? 0.3), 0, 1),
  };
  if (seconds > 0) payload.duration_seconds = clamp(seconds, MIN_SECONDS, MAX_SECONDS);
  if (options.loop) payload.loop = true;
  const body = JSON.stringify(payload);
  const url = `${baseOf(conn)}/v1/sound-generation?output_format=mp3_44100_128`;

  let lastError: unknown = null;
  for (const key of keys) {
    try {
      const response = await request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'xi-api-key': key },
        body,
        signal: options.signal,
        // 生成音效比语音慢，给足时间
        timeoutMs: Math.max(30000, Number(getSettings().general.timeoutMs) || 0),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        lastError = new HttpError(httpReason(response.status), response.status, detail);
        // 401/402/403/429 才换下一把钥匙
        if ([401, 402, 403, 429].includes(response.status)) continue;
        break;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) throw new Error('服务没有返回音频');
      const cost = Number(response.headers.get('character-cost'));
      // 音效走的是 ElevenLabs 这把钥匙，用量页要把它算进"用过"的渠道
      markUsed('elevenlabs', 'sfx');
      return {
        blob: new Blob([bytes as unknown as BlobPart], { type: 'audio/mpeg' }),
        mime: 'audio/mpeg',
        keyTail: key.slice(-4),
        cost: Number.isFinite(cost) && cost >= 0 ? cost : 0,
      };
    } catch (error) {
      if (error instanceof DOMException) throw error;
      lastError = error;
      if (!(error instanceof HttpError) || ![401, 402, 403, 429].includes(error.status)) break;
    }
  }
  const detail =
    lastError instanceof HttpError
      ? `${httpReason(lastError.status)}${lastError.body ? `（${maskKey(lastError.body.slice(0, 200), keys)}）` : ''}`
      : lastError instanceof Error
        ? lastError.message
        : String(lastError || '生成失败');
  throw new Error(`ElevenLabs 生成音效失败：${detail}`);
}

/** 正文明里用到的音效名（去重、保持出现顺序）——"缺失音效"从这上面算。 */
export function chatSoundNames(): string[] {
  const ctx = getSTContext() as any;
  const chat: any[] = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const message of chat) {
    const text = String(message?.mes || '');
    if (!/<(?:sfx|ambience)\b/i.test(text)) continue;
    for (const tag of parseSounds(text)) {
      const name = soundName(tag.name);
      if (name && !tag.stop && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
  }
  return out;
}

/** 正文里标了、但音效库里还没有的名字 */
export function missingSoundNames(known: string[]): string[] {
  const have = new Set(known.map((name) => String(name || '').trim()).filter(Boolean));
  return chatSoundNames().filter((name) => !have.has(name));
}

/** 从一个名字猜一句英文描述（生成时预填用，用户还可以改） */
export function guessPrompt(name: string): string {
  const clean = String(name || '').trim();
  if (!clean) return '';
  return `${clean}，一笔带过的环境声：自然、干净、没有音乐和人声`;
}
