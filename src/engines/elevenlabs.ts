import type { EngineDef } from './types';

/**
 * ElevenLabs（WORK.md §9.3 / §7-A6–A8，照小手机 `providers.js` 的 eleven 分支写）。
 *
 * - 接口：`POST {base}/v1/text-to-speech/{voice_id}?output_format=…`，头是 `xi-api-key`
 * - 音色：`GET /v1/voices`（**不需要额外权限**，列表里的 labels 顺手拼成一行 info）
 * - 余额：`GET /v1/user/subscription`（字符数）
 * - 字段自愈（§7-A7）没做：模型不认某个字段时这里不会自动去字段重发
 */

const BASE = 'https://api.elevenlabs.io';

const MODELS = ['eleven_multilingual_v2', 'eleven_v3', 'eleven_turbo_v2_5', 'eleven_flash_v2_5', 'eleven_turbo_v2', 'eleven_flash_v2'];

const FORMATS: Array<[string, string]> = [
  ['mp3_44100_128', 'MP3 · 44.1k · 128k'],
  ['mp3_44100_192', 'MP3 · 44.1k · 192k（Pro 以上）'],
  ['mp3_22050_32', 'MP3 · 22k · 32k（省流）'],
  ['pcm_24000', 'PCM · 24k'],
  ['opus_48000_64', 'Opus · 48k · 64k'],
];

function baseOf(conn: Record<string, any>): string {
  return String(conn?.relay || BASE)
    .trim()
    .replace(/\/+$/, '');
}

function formatOf(conn: Record<string, any>): string {
  return String(conn?.params?.format || 'mp3_44100_128');
}

function familyOf(format: string): string {
  if (format.startsWith('pcm')) return 'pcm';
  if (format.startsWith('opus')) return 'opus';
  return 'mp3';
}

export const elevenEngine: EngineDef<Record<string, any>> = {
  id: 'elevenlabs',
  name: 'ElevenLabs',
  docs: 'https://elevenlabs.io/docs',
  models: MODELS,
  defaultModel: 'eleven_multilingual_v2',
  groups: [
    {
      id: 'common',
      title: '常用设置',
      fields: [
        { key: 'stability', label: '稳定性', type: 'number', value: 0.5, min: 0, max: 1, step: 0.05, help: '越低越有起伏；v3 只认 0 / 0.5 / 1' },
        { key: 'similarity', label: '相似度', type: 'number', value: 0.75, min: 0, max: 1, step: 0.05 },
        { key: 'style', label: '风格强度', type: 'number', value: 0, min: 0, max: 1, step: 0.05, help: '拉高更"演"，也更费' },
        { key: 'speed', label: '语速', type: 'number', value: 1, min: 0.7, max: 1.2, step: 0.05 },
        { key: 'speakerBoost', label: '增强原声特征', type: 'boolean', value: true },
      ],
    },
    {
      id: 'audio',
      title: '输出格式',
      fields: [{ key: 'format', label: '输出格式', type: 'select', value: 'mp3_44100_128', options: FORMATS }],
    },
  ],
  defaults: () => ({ model: 'eleven_multilingual_v2', relay: '', params: {}, keys: [], current: 0 }),
  build(conn, req, key) {
    const base = baseOf(conn);
    const format = formatOf(conn);
    if (!req.voice) throw new Error('ElevenLabs 需要音色 ID（voice_id）');
    const params = conn?.params || {};
    const stability = Number(params.stability);
    const body = {
      text: req.text,
      model_id: req.model || conn?.model || 'eleven_multilingual_v2',
      voice_settings: {
        // v3 只接受 0 / 0.5 / 1，这里按最近的档取整
        stability: [0, 0.5, 1].reduce((best, option) => (Math.abs(option - stability) < Math.abs(best - stability) ? option : best), 0.5),
        similarity_boost: Number(params.similarity ?? 0.75),
        style: Number(params.style ?? 0),
        use_speaker_boost: params.speakerBoost !== false,
        speed: Number(params.speed ?? 1),
      },
      language_code: req.language || undefined,
    };
    return {
      url: `${base}/v1/text-to-speech/${encodeURIComponent(req.voice)}?output_format=${encodeURIComponent(format)}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'xi-api-key': key || '' },
      body: JSON.stringify(body),
      format: familyOf(format),
    };
  },
  async decode(response) {
    return new Uint8Array(await response.arrayBuffer());
  },
  async voices(conn, ctx, query) {
    const base = baseOf(conn);
    const response = await fetch(`${base}/v1/voices?page_size=100`, {
      headers: { 'xi-api-key': ctx.key || '' },
      signal: ctx.signal,
    });
    if (!response.ok) throw new Error(`读取音色失败：${response.status}`);
    const data = (await response.json()) as any;
    const list = Array.isArray(data?.voices) ? data.voices : [];
    const key = String(query || '').trim().toLowerCase();
    return list
      .map((voice: any) => ({
        id: String(voice.voice_id || ''),
        name: String(voice.name || voice.voice_id || ''),
        info: Object.entries(voice.labels || {})
          .map(([k, v]) => `${k}:${v}`)
          .join(' · '),
      }))
      .filter((voice: any) => (key ? `${voice.name} ${voice.info} ${voice.id}`.toLowerCase().includes(key) : true));
  },
  async balance(conn, ctx) {
    const base = baseOf(conn);
    const response = await fetch(`${base}/v1/user/subscription`, { headers: { 'xi-api-key': ctx.key || '' }, signal: ctx.signal });
    if (!response.ok) throw new Error(`查余额失败：${response.status}`);
    const data = (await response.json()) as any;
    const used = Number(data?.character_count) || 0;
    const total = Number(data?.character_limit) || 0;
    return {
      engine: 'elevenlabs',
      kind: 'characters',
      text: `已用 ${used.toLocaleString()} / ${total.toLocaleString()} 字符`,
      left: Math.max(0, total - used),
    };
  },
  validate(conn) {
    const keys = Array.isArray(conn?.keys) ? conn.keys : [];
    if (!keys.length) return '还没有填 ElevenLabs 的 API Key';
    return '';
  },
};
