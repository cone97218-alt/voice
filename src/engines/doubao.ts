import type { EngineDef } from './types';

/**
 * 豆包语音 / 火山引擎（WORK.md §9.5 / §7-A10，照小手机 `core/doubao.js` 写）。
 *
 * - 接口：`POST {base}/api/v1/tts`，头是 `Authorization: Bearer;{token}`（**分号**，不是空格）
 * - 返回 JSON，音频是 `data` 字段里的 base64
 * - 〔坑〕**必须过转发**：服务器不允许网页直连，默认走酒馆 `/proxy/`（我们的 `request()` 直连被 CORS 挡时会自动退 `/proxy/`，所以这里只要保证地址是原始 URL 就行）
 * - 〔坑〕旧版控制台要 App ID + Access Token，新版只要 API Key —— 这里两套都留着：`appid` 留空就走新版的 key
 */

const BASE = 'https://openspeech.bytedance.com';

const MODELS: Array<[string, string]> = [
  ['seed-tts-2.0', 'seed-tts-2.0'],
  ['seed-tts-1.0', 'seed-tts-1.0'],
  ['seed-icl-2.0', 'seed-icl-2.0（复刻）'],
  ['seed-icl-1.0', 'seed-icl-1.0（复刻）'],
];

function baseOf(conn: Record<string, any>): string {
  return String(conn?.relay || BASE)
    .trim()
    .replace(/\/+$/, '');
}

function bytesFromBase64(text: string): Uint8Array {
  const clean = String(text || '').replace(/^data:[^,]+,/, '').replace(/\s/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export const doubaoEngine: EngineDef<Record<string, any>> = {
  id: 'doubao',
  name: '豆包语音',
  docs: 'https://www.volcengine.com/docs/6561',
  models: MODELS.map(([id]) => id),
  defaultModel: 'seed-tts-2.0',
  groups: [
    {
      id: 'common',
      title: '常用设置',
      fields: [
        {
          key: 'instruction',
          label: '语音指令',
          type: 'textarea',
          value: '',
          help: '给配音演员说戏的一整句，50 字以内；情绪并在这句里',
        },
        { key: 'speed', label: '语速', type: 'number', value: 0, min: -50, max: 100, step: 5, help: '0 = 正常' },
        { key: 'volume', label: '音量', type: 'number', value: 0, min: -50, max: 100, step: 5 },
        { key: 'pitch', label: '音调', type: 'number', value: 0, min: -12, max: 12, step: 1 },
      ],
    },
    {
      id: 'audio',
      title: '输出与账号',
      fields: [
        { key: 'format', label: '音频格式', type: 'select', value: 'mp3', options: [['mp3', 'MP3'], ['pcm', 'PCM'], ['ogg_opus', 'Opus']] },
        { key: 'sampleRate', label: '采样率', type: 'select', value: 24000, options: [[8000, '8k'], [16000, '16k'], [24000, '24k']] },
        { key: 'appid', label: 'App ID', type: 'text', value: '', help: '旧版控制台才要；新版留空' },
        { key: 'cluster', label: '集群', type: 'text', value: 'volcano_tts' },
      ],
    },
  ],
  defaults: () => ({ model: 'seed-tts-2.0', relay: '', params: {}, keys: [], current: 0 }),
  build(conn, req, key) {
    const base = baseOf(conn);
    const params = conn?.params || {};
    const appid = String(params.appid || '').trim();
    const instruction = String(params.instruction || '').trim();
    // 语音指令并进正文：豆包的情绪全靠这句"说戏"
    const text = instruction ? `【${instruction}】${req.text}` : req.text;
    const token = key || '';
    const body = {
      app: { appid, token, cluster: params.cluster || 'volcano_tts' },
      user: { uid: 'st-voice' },
      audio: {
        voice_type: req.voice || '',
        encoding: params.format || 'mp3',
        sample_rate: Number(params.sampleRate) || 24000,
        speed_ratio: 1 + (Number(params.speed) || 0) / 100,
        volume_ratio: 1 + (Number(params.volume) || 0) / 100,
        pitch_ratio: 1 + (Number(params.pitch) || 0) / 12,
      },
      request: {
        reqid: `stvoice_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        text,
        text_type: 'plain',
        operation: 'query',
        model: req.model || conn?.model || 'seed-tts-2.0',
        language: req.language || 'zh',
      },
    };
    return {
      url: `${base}/api/v1/tts`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer;${token}` },
      body: JSON.stringify(body),
      format: String(params.format || 'mp3').startsWith('pcm') ? 'pcm' : 'mp3',
      sampleRate: Number(params.sampleRate) || 24000,
      channels: 1,
    };
  },
  async decode(response) {
    const data = (await response.json()) as any;
    const code = Number(data?.code);
    if (code && code !== 3000) throw new Error(`豆包：${data?.message || `错误码 ${code}`}`);
    const audio = data?.data;
    if (typeof audio !== 'string' || !audio) throw new Error('豆包没有返回音频');
    return bytesFromBase64(audio);
  },
  validate(conn) {
    const keys = Array.isArray(conn?.keys) ? conn.keys : [];
    if (!keys.length) return '还没有填豆包的 Access Token / API Key';
    return '';
  },
};
