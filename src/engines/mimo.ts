import type { EngineDef } from './types';

/**
 * 小米 MiMo（WORK.md §9.4 / §7-A9，照小手机 `providers.js` 的 mimo 分支写）。
 *
 * - 形态：**OpenAI 风格** `/chat/completions`
 * - 返回：base64 WAV（24k 单声道）藏在 `choices[0].message.audio.data`
 * - 三种语义（由模型决定）：
 *   1. 预置音色 —— 音色栏填内置音色名（8 个 + default）
 *   2. 音色设计 —— 音色栏当**一段文字描述**填
 *   3. 声音克隆 —— 音色栏填克隆样本名（§6.7.4 的参考音频那一套）
 */

const BASE = 'https://api-mimo.xiaomi.com';

const MODELS = ['mimo-tts', 'mimo-tts-design', 'mimo-tts-clone'];

const PRESET_VOICES = ['default', '清朗女声', '温柔女声', '低沉男声', '少年音', '播音腔', '慵懒', '沉稳男声', '童声'];

function baseOf(conn: Record<string, any>): string {
  return String(conn?.relay || BASE)
    .trim()
    .replace(/\/+$/, '');
}

/** 把 OpenAI 风格返回里的 base64 音频取出来 */
function audioOf(data: any): string {
  const direct = data?.choices?.[0]?.message?.audio?.data;
  if (typeof direct === 'string' && direct) return direct;
  const nested = data?.data?.[0]?.audio;
  if (typeof nested === 'string' && nested) return nested;
  const b64 = data?.audio?.data || data?.choices?.[0]?.message?.content;
  return typeof b64 === 'string' ? b64 : '';
}

function bytesFromBase64(text: string): Uint8Array {
  const clean = text.replace(/^data:[^,]+,/, '').replace(/\s/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export const mimoEngine: EngineDef<Record<string, any>> = {
  id: 'mimo',
  name: '小米 MiMo',
  docs: '',
  models: MODELS,
  defaultModel: 'mimo-tts',
  groups: [
    {
      id: 'common',
      title: '常用设置',
      fields: [
        {
          key: 'style',
          label: '风格说明',
          type: 'text',
          value: '',
          help: '每一句都会带上，例如「语气轻快，语速偏慢」',
        },
        { key: 'format', label: '音频格式', type: 'select', value: 'wav', options: [['wav', 'WAV'], ['mp3', 'MP3']] },
        { key: 'temperature', label: '表现变化', type: 'number', value: 0.7, min: 0, max: 1.5, step: 0.05 },
      ],
    },
    {
      id: 'voices',
      title: '内置音色',
      fields: [{ key: 'preset', label: '预置音色', type: 'select', value: 'default', options: PRESET_VOICES.map((name) => [name, name]) }],
    },
  ],
  defaults: () => ({ model: 'mimo-tts', relay: '', params: {}, keys: [], current: 0 }),
  build(conn, req, key) {
    const base = baseOf(conn);
    const params = conn?.params || {};
    const style = String(params.style || '').trim();
    const voice = String(req.voice || params.preset || 'default');
    const body = {
      model: req.model || conn?.model || 'mimo-tts',
      messages: [
        ...(style ? [{ role: 'system', content: style }] : []),
        { role: 'user', content: req.text },
      ],
      modalities: ['text', 'audio'],
      audio: { voice, format: params.format || 'wav' },
      temperature: Number(params.temperature ?? 0.7),
      language: req.language || undefined,
    };
    return {
      url: `${base}/v1/chat/completions`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key || ''}` },
      body: JSON.stringify(body),
      format: 'wav',
      sampleRate: 24000,
      channels: 1,
    };
  },
  async decode(response) {
    const data = (await response.json()) as any;
    if (data?.error) throw new Error(String(data.error.message || data.error));
    const audio = audioOf(data);
    if (!audio) throw new Error('MiMo 没有返回音频（检查模型名或音色）');
    return bytesFromBase64(audio);
  },
  async voices(_conn, _ctx, query) {
    const key = String(query || '').trim().toLowerCase();
    return PRESET_VOICES.map((name) => ({ id: name, name })).filter((voice) =>
      key ? voice.name.toLowerCase().includes(key) : true,
    );
  },
  validate(conn) {
    const keys = Array.isArray(conn?.keys) ? conn.keys : [];
    if (!keys.length) return '还没有填 MiMo 的 API Key';
    return '';
  },
};
