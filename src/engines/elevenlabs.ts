import { hostWindow } from '../core/env';
import { request } from '../core/http';
import { getSettings } from '../core/settings';
import type { Balance, BuiltRequest, EngineContext, EngineDef, SynthRequest, VoiceItem } from './types';

/**
 * ElevenLabs（WORK.md §7-A6–A8 / §9.3，照小手机 `providers.js` 的 eleven 分支 + `parameters.js`）。
 *
 * 关键点（以前写错的地方）：
 * 1. **参数按模型门控**：v4 只认 `stability` + `similarity_boost`；v3 只认 `stability`（且只能 0 / 0.5 / 1）；
 *    flash 系列不认 `style` / `use_speaker_boost`；`eleven_multilingual_v2` **不发** `language_code`。
 * 2. **默认值不进 body**（`apply_text_normalization:'auto'` 之类），否则 v4 会直接 400。
 * 3. 输出格式的键名是 **`output_format`**，PCM 要自己封 WAV，所以 `sampleRate` 必须从格式名里取。
 * 4. 中转地址要去掉尾部的 `/v1`、`/v2`（用户常常直接粘整条接口地址）。
 * 5. 400「Providing X is not supported with the 'M' model」由 `core/tts.ts` 统一自愈（去掉字段重发一次）。
 * 6. 情绪：v3/v4 认方括号英文标签（写在文本最前面），其他世代不加。
 */

const HOST = 'https://api.elevenlabs.io';

/** 9 个预置模型（顺序照小手机） */
const MODELS = [
  'eleven_v4',
  'eleven_v4_turbo',
  'eleven_v3',
  'eleven_v3_conversational',
  'eleven_flash_v2_5',
  'eleven_turbo_v2_5',
  'eleven_multilingual_v2',
  'eleven_flash_v2',
  'eleven_turbo_v2',
];

/** 输出格式（容器 + 采样率都写在名字里；PCM 需要本地封 WAV） */
const FORMATS: Array<[string, string]> = [
  ['mp3_44100_128', 'MP3 · 44.1k · 128k'],
  ['mp3_44100_192', 'MP3 · 44.1k · 192k（Creator+）'],
  ['mp3_44100_96', 'MP3 · 44.1k · 96k'],
  ['mp3_22050_32', 'MP3 · 22k · 32k（省流）'],
  ['pcm_24000', 'PCM · 24k（自动封 WAV）'],
  ['pcm_44100', 'PCM · 44.1k（自动封 WAV）'],
  ['wav_44100', 'WAV · 44.1k'],
  ['opus_48000_64', 'Opus · 48k · 64k'],
  ['ulaw_8000', 'μ-law · 8k'],
  ['alaw_8000', 'A-law · 8k'],
];

function baseOf(conn: Record<string, any>): string {
  return String(conn?.relay || HOST)
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v[12]$/i, '');
}

function formatOf(conn: Record<string, any>): string {
  return String(conn?.params?.output_format || conn?.params?.format || 'mp3_44100_128');
}

/** 格式名 → 容器 / 采样率（`pcm_44100` → pcm 44100；`ulaw_8000` → ulaw 8000，交给 toBlob 解码封 WAV） */
export function formatParts(format: string): { family: string; sampleRate: number } {
  const [head, rate] = String(format || '').toLowerCase().split('_');
  return { family: head || 'mp3', sampleRate: Number(rate) || 44100 };
}

const isV4 = (model: string): boolean => /^eleven_v4/.test(model);
const isV3 = (model: string): boolean => /^eleven_v3/.test(model);
const isFlash = (model: string): boolean => model.includes('flash');

/** v3 只接受 0 / 0.5 / 1，取最近的一档（平局取前一个，和小手机一致） */
function roundedStability(value: number): number {
  return [0, 0.5, 1].reduce((best, option) => (Math.abs(option - value) < Math.abs(best - value) ? option : best), 0.5);
}

/** 情绪 → 文本开头的方括号标签：只有 v3 / v4 认，而且只认英文单词 */
export function decorateEleven(text: string, emotion: string, model: string): string {
  const word = String(emotion || '').trim();
  if (!word) return text;
  if (/^\s*[[(（]/.test(text)) return text;
  if (!/^[a-z][a-z ,'-]{1,40}$/i.test(word)) return text;
  if (!isV3(model) && !isV4(model)) return text;
  return `[${word.toLowerCase()}] ${text}`;
}

/** 这门模型认哪些 voice_settings 键（唯一的门控表） */
export function voiceSettingsOf(model: string, params: Record<string, any>): Record<string, number | boolean> {
  const settings: Record<string, number | boolean> = {};
  const stability = Number(params.stability ?? 0.5);
  settings.stability = isV3(model) ? roundedStability(stability) : Number.isFinite(stability) ? stability : 0.5;

  if (!isV3(model)) settings.similarity_boost = Number(params.similarity ?? 0.75);
  if (!isV3(model) && !isV4(model) && !isFlash(model)) {
    settings.style = Number(params.style ?? 0);
    settings.use_speaker_boost = params.speakerBoost !== false;
  }
  // 语速：v3 / v4 不认，flash 及更早认
  if (!isV3(model) && !isV4(model)) settings.speed = Number(params.speed ?? 1);
  return settings;
}

const V4_TURBO_LIMIT = 64 * 1024 * 1024;

/** Eleven v4 Turbo 走 Text-to-Dialogue WebSocket，不走普通 /v1/text-to-speech（照小手机 core/eleven-dialogue.js） */
async function sendV4Turbo(
  conn: Record<string, any>,
  req: SynthRequest,
  key: string | null,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const WS = ((hostWindow as any).WebSocket || WebSocket) as typeof WebSocket | undefined;
  if (typeof WS !== 'function') throw new Error('当前浏览器不支持 WebSocket，无法使用 Eleven v4 Turbo');
  if (signal?.aborted) throw new DOMException('已停止', 'AbortError');
  const voice = String(req.voice || '').trim();
  const text = decorateEleven(req.text, req.emotion || '', 'eleven_v4_turbo').trim();
  if (!voice || !text) throw new Error('Eleven v4 Turbo 需要音色 ID 和台词');
  if (!key) throw new Error('请先填写 ElevenLabs API Key');

  const root = new URL(baseOf(conn));
  if (root.protocol !== 'https:' && root.protocol !== 'http:') throw new Error('ElevenLabs 接口地址不安全');
  const wsUrl = new URL(root.origin);
  wsUrl.protocol = root.protocol === 'https:' ? 'wss:' : 'ws:';
  wsUrl.pathname = '/v1/text-to-dialogue/stream-input';
  wsUrl.searchParams.set('model_id', 'eleven_v4_turbo');
  wsUrl.searchParams.set('output_format', formatOf(conn));
  const lang = String(req.language || '').trim().toLowerCase().split(/[-_]/)[0];
  if (lang && /^[a-z]{2,3}$/.test(lang)) wsUrl.searchParams.set('language_code', lang);

  const rawSettings = voiceSettingsOf('eleven_v4_turbo', conn?.params || {});
  const voiceSettings: Record<string, number> = {};
  if (typeof rawSettings.stability === 'number') voiceSettings.stability = rawSettings.stability;
  if (typeof rawSettings.similarity_boost === 'number') voiceSettings.similarity_boost = rawSettings.similarity_boost;

  const firstFrame: Record<string, unknown> = { voices: [voice], xi_api_key: key };
  if (Object.keys(voiceSettings).length) firstFrame.voice_settings = voiceSettings;
  const frames = [firstFrame, { inputs: [{ text, voice_id: voice, new_turn: true }] }, { close_socket: true }];
  const timeoutMs = Math.max(15000, Number(getSettings().general.timeoutMs) || 60000);

  return new Promise<Uint8Array>((resolve, reject) => {
    let ws: WebSocket | null = null;
    let finished = false;
    let totalBytes = 0;
    const chunks: Uint8Array[] = [];
    const onAbort = (): void => finish(new DOMException('已停止', 'AbortError'));
    const timer = setTimeout(() => finish(new Error('Eleven v4 Turbo 语音生成超时')), timeoutMs);

    function finish(error: unknown, out?: Uint8Array): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      if (error) reject(error);
      else resolve(out || new Uint8Array());
    }

    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      ws = new WS(wsUrl.href);
    } catch (error) {
      finish(new Error(`无法建立 Eleven v4 Turbo 连接：${error instanceof Error ? error.message : String(error)}`));
      return;
    }

    ws.onopen = () => {
      if (finished || !ws) return;
      try {
        for (const frame of frames) ws.send(JSON.stringify(frame));
      } catch (error) {
        finish(error);
      }
    };
    ws.onerror = () => finish(new Error('Eleven v4 Turbo WebSocket 连接失败，请检查接口地址、网络和权限'));
    ws.onclose = (event) => {
      if (!finished) finish(new Error(`Eleven v4 Turbo 连接提前关闭（${event?.code || '未知'}）`));
    };
    ws.onmessage = (event) => {
      if (finished) return;
      let data: any;
      try {
        data = JSON.parse(String(event.data || ''));
      } catch {
        finish(new Error('Eleven v4 Turbo 返回了无效消息'));
        return;
      }
      if (data?.error) {
        const info = typeof data.error === 'string' ? data.error : data.error?.message || data.error?.code || '服务拒绝请求';
        finish(new Error(`Eleven v4 Turbo：${String(info).slice(0, 200)}`));
        return;
      }
      if (data?.audio) {
        try {
          const bin = atob(String(data.audio));
          const buf = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) buf[i] = bin.charCodeAt(i);
          totalBytes += buf.length;
          if (totalBytes > V4_TURBO_LIMIT) {
            finish(new Error('单段音频过大，请缩短台词'));
            return;
          }
          chunks.push(buf);
        } catch (error) {
          finish(error);
          return;
        }
      }
      if (data?.is_final) {
        if (!totalBytes) {
          finish(new Error('Eleven v4 Turbo 没有返回声音'));
          return;
        }
        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.length;
        }
        finish(null, merged);
      }
    };
  });
}

export const elevenEngine: EngineDef<Record<string, any>> = {
  id: 'elevenlabs',
  name: 'ElevenLabs',
  docs: 'https://elevenlabs.io/docs',
  models: MODELS,
  defaultModel: 'eleven_v4',
  groups: [
    {
      id: 'common',
      title: '常用设置',
      fields: [
        {
          key: 'stability',
          label: '稳定性',
          type: 'number',
          value: 0.5,
          min: 0,
          max: 1,
          step: 0.05,
          help: '越低越有起伏；v3 只认 0 / 0.5 / 1（会自动取最近档）；v4 不夹取',
        },
        { key: 'similarity', label: '相似度', type: 'number', value: 0.75, min: 0, max: 1, step: 0.05, help: 'v3 不支持' },
        { key: 'style', label: '风格强度', type: 'number', value: 0, min: 0, max: 1, step: 0.05, help: 'v3 / v4 / flash 不支持' },
        { key: 'speed', label: '语速', type: 'number', value: 1, min: 0.7, max: 1.2, step: 0.05, help: 'v3 / v4 不支持' },
        { key: 'speakerBoost', label: '增强原声特征', type: 'boolean', value: true, help: 'v3 / v4 / flash 不支持' },
      ],
    },
    {
      id: 'audio',
      title: '输出格式',
      fields: [{ key: 'output_format', label: '输出格式', type: 'select', value: 'mp3_44100_128', options: FORMATS }],
    },
    {
      id: 'advanced',
      title: '高级',
      fields: [
        { key: 'seed', label: '随机种子', type: 'number', value: 0, min: 0, max: 4294967295, step: 1, help: '0 = 每次都不同；固定它可以让同一句读法可复现' },
        { key: 'previousText', label: '上一段文本', type: 'textarea', value: '', help: '给了它，语气会更连贯（不用真的发上一段的音频）' },
        { key: 'nextText', label: '下一段文本', type: 'textarea', value: '' },
        {
          key: 'optimizeStreamingLatency',
          label: '流式优化',
          type: 'select',
          value: '',
          options: [
            ['', '不指定'],
            ['0', '0 · 默认'],
            ['1', '1'],
            ['2', '2'],
            ['3', '3 · 最省延迟'],
          ],
          help: '只影响流式播放的延迟，普通一次性请求可以不管',
        },
        { key: 'enableLogging', label: '在官网记录历史', type: 'boolean', value: true, help: '关掉后 ElevenLabs 不保存这次的音频（只有 false 时才会发这个参数）' },
      ],
    },
  ],
  defaults: () => ({ model: 'eleven_v4', relay: '', params: {}, keys: [], current: 0 }),

  decorate(text: string, emotion: string, conn: Record<string, any>): string {
    return decorateEleven(text, emotion, String(conn?.model || 'eleven_v4'));
  },

  build(conn, req, key) {
    if (!req.voice) throw new Error('ElevenLabs 需要音色 ID（voice_id）');
    const model = String(req.model || conn?.model || 'eleven_v4');
    const params = conn?.params || {};
    const format = formatOf(conn);
    const { family, sampleRate } = formatParts(format);
    const text = decorateEleven(req.text, req.emotion || '', model);

    const body: Record<string, unknown> = {
      voice_settings: voiceSettingsOf(model, params),
      model_id: model,
      text,
    };
    // 语言码：multilingual_v2 不认，别的模型才发
    const language = String(req.language || '').trim().toLowerCase().split(/[-_]/)[0];
    if (language && /^[a-z]{2,3}$/.test(language) && model !== 'eleven_multilingual_v2') body.language_code = language;

    const seed = Number(params.seed) || 0;
    if (seed) body.seed = Math.round(seed);
    const previous = String(params.previousText || '').trim();
    const next = String(params.nextText || '').trim();
    if (previous) body.previous_text = previous;
    if (next) body.next_text = next;

    const query = new URLSearchParams();
    query.set('output_format', format);
    // 默认值不发：enable_logging 只在关掉时才发
    if (params.enableLogging === false) query.set('enable_logging', 'false');
    const latency = String(params.optimizeStreamingLatency ?? '').trim();
    if (latency) query.set('optimize_streaming_latency', latency);

    return {
      url: `${baseOf(conn)}/v1/text-to-speech/${encodeURIComponent(req.voice)}?${query.toString()}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'xi-api-key': key || '' },
      body: JSON.stringify(body),
      format: family,
      sampleRate,
    };
  },

  async send(conn, req, key, _built: BuiltRequest, signal) {
    const model = String(req.model || conn?.model || 'eleven_v4');
    if (model !== 'eleven_v4_turbo') return null;
    return sendV4Turbo(conn, req, key, signal);
  },

  async decode(response) {
    return new Uint8Array(await response.arrayBuffer());
  },

  /** 音色：`/v2/voices`（游标分页；这里取第一页，搜索交给参数） */
  async voices(conn, ctx: EngineContext, query: string): Promise<VoiceItem[]> {
    const base = baseOf(conn);
    const url = new URL(`${base}/v2/voices`);
    url.searchParams.set('page_size', '100');
    if (query.trim()) url.searchParams.set('search', query.trim());
    const response = await request(url.toString(), { headers: { 'xi-api-key': ctx.key || '' }, signal: ctx.signal });
    if (!response.ok) throw new Error(`读取音色失败：${response.status}`);
    const data = (await response.json()) as any;
    const list = Array.isArray(data?.voices) ? data.voices : [];
    return list.map((voice: any) => {
      const labels = Object.values(voice.labels || {}).filter((value) => typeof value === 'string') as string[];
      const info = [labels.join(' '), String(voice.description || '')]
        .map((part) => part.trim())
        .filter(Boolean)
        .join(' · ')
        .replace(/\s+/g, ' ')
        .slice(0, 240);
      return {
        id: String(voice.voice_id || voice._id || ''),
        name: String(voice.title || voice.voice_name || voice.name || voice.voice_id || ''),
        info,
      };
    });
  },

  async balance(conn, ctx: EngineContext): Promise<Balance> {
    const base = baseOf(conn);
    const response = await request(`${base}/v1/user/subscription`, { headers: { 'xi-api-key': ctx.key || '' }, signal: ctx.signal });
    if (!response.ok) throw new Error(`查余额失败：${response.status}`);
    const data = (await response.json()) as any;
    const used = Number(data?.character_count) || 0;
    const total = Number(data?.character_limit) || 0;
    const resetAt = Number(data?.next_character_count_reset_unix) > 0 ? Number(data.next_character_count_reset_unix) * 1000 : 0;
    const tier = String(data?.tier || '');
    const status = String(data?.status || '');
    const parts = [`已用 ${used.toLocaleString()} / ${total.toLocaleString()} 字符`];
    if (tier) parts.push(`档位 ${tier}`);
    if (resetAt) parts.push(`下次重置 ${new Date(resetAt).toLocaleDateString()}`);
    return {
      engine: 'elevenlabs',
      kind: 'characters',
      text: parts.join(' · '),
      left: Math.max(0, total - used),
      used,
      limit: total,
      resetAt,
      tier,
      status,
    };
  },

  validate(conn) {
    const keys = Array.isArray(conn?.keys) ? conn.keys : [];
    if (!keys.length) return '还没有填 ElevenLabs 的 API Key';
    return '';
  },
};
