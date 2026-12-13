import type { EngineDef } from './types';

/**
 * 小米 MiMo（WORK.md §9.13，照小手机 `providers.js` 的 mimo 分支）。
 *
 * 真实接口是 **OpenAI 兼容的 chat/completions**，不是"text-to-speech"：
 * ```
 * POST https://api.xiaomimimo.com/v1/chat/completions
 * Authorization: Bearer <key>
 * {
 *   model: 'mimo-v2.5-tts' | 'mimo-v2.5-voicedesign' | 'mimo-v2.5-voiceclone',
 *   messages: [{ role: 'user', content: <风格说明 / 音色设计描述> },
 *              { role: 'assistant', content: <台词，情绪写在句首 (开心)> }],
 *   audio: { format: 'wav', voice: <音色 id 或克隆样本名> }
 * }
 * ```
 * 音频在 `choices[0].message.audio.data`（base64 的 wav）。
 *
 * 三个模型分工：
 * - `tts`：内置音色（9 个），voice 填音色 id；
 * - `voicedesign`：没有音色表，voice 那一栏写**音色描述**（比如"低沉的中年男声"）；
 * - `voiceclone`：voice 填克隆样本名字（样本要在 MiMo 那边上传，本地脚本不做上传）。
 */

const HOST = 'https://api.xiaomimimo.com';

const MODELS = ['mimo-v2.5-tts', 'mimo-v2.5-tts-voicedesign', 'mimo-v2.5-tts-voiceclone'];

/** 内置音色（界面上按"音色 id · 说明"显示） */
export const MIMO_VOICES: Array<[string, string]> = [
  ['冰糖', '女声 · 清甜'],
  ['茉莉', '女声 · 温柔'],
  ['苏打', '女声 · 元气'],
  ['白桦', '男声 · 沉稳'],
  ['Mia', '女声 · 英文'],
  ['Chloe', '女声 · 英文'],
  ['Milo', '男声 · 英文'],
  ['Dean', '男声 · 英文'],
  ['mimo_default', '默认音色'],
];

export type MimoMode = 'preset' | 'design' | 'clone';

export function mimoMode(model: string | undefined): MimoMode {
  const id = String(model || '');
  if (id.includes('voicedesign')) return 'design';
  if (id.includes('voiceclone')) return 'clone';
  return 'preset';
}

function baseOf(conn: Record<string, any>): string {
  return String(conn?.relay || HOST)
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '');
}

/** 情绪写在台词句首：`(开心)你今天回来得真早。` */
function said(text: string, emotion: string): string {
  const mood = String(emotion || '').trim();
  if (!mood) return text;
  const tag = /[（(]/.test(mood) ? mood : `(${mood})`;
  return `${tag}${text}`;
}

export const mimoEngine: EngineDef<Record<string, any>> = {
  id: 'mimo',
  name: '小米 MiMo',
  docs: 'https://platform.xiaomimimo.com',
  models: MODELS,
  defaultModel: 'mimo-v2.5-tts',
  groups: [
    {
      id: 'style',
      title: '常用设置',
      fields: [
        {
          key: 'style',
          label: '风格说明',
          type: 'textarea',
          value: '',
          help: '给整段朗读定的调子，例如"贴近原声、语速偏慢、口吻自然"；会作为 user 消息发过去',
        },
        {
          key: 'format',
          label: '输出格式',
          type: 'select',
          value: 'wav',
          options: [
            ['wav', 'WAV'],
            ['mp3', 'MP3'],
          ],
        },
      ],
    },
  ],
  defaults: () => ({ model: 'mimo-v2.5-tts', relay: '', params: {}, keys: [], current: 0 }),
  build(conn, req, key) {
    const voice = String(req.voice || '').trim();
    const model = String(req.model || conn?.model || 'mimo-v2.5-tts');
    const mode = mimoMode(model);
    if (!voice) {
      throw new Error(
        mode === 'design' ? '音色设计模型要在「音色」一栏写音色描述' : mode === 'clone' ? '克隆模型要在「音色」一栏填克隆样本的名字' : '请先选择音色',
      );
    }
    if (mode === 'preset' && !MIMO_VOICES.some(([id]) => id === voice)) {
      throw new Error(`小米 MiMo：「${voice}」不是内置音色。内置音色是 ${MIMO_VOICES.map(([id]) => id).join('、')}`);
    }
    const format = String(conn?.params?.format || 'wav');
    const style = String(conn?.params?.style || '').trim();
    const userPrompt =
      mode === 'design'
        ? [voice, style].filter(Boolean).join('\n')
        : style || '按原声自然朗读，不要夸张';
    const audio: Record<string, string> = { format };
    if (mode !== 'design') audio.voice = voice;
    const body = {
      model,
      messages: [
        { role: 'user', content: userPrompt },
        { role: 'assistant', content: said(req.text, req.emotion || '') },
      ],
      audio,
    };
    return {
      url: `${baseOf(conn)}/v1/chat/completions`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key || ''}` },
      body: JSON.stringify(body),
      format,
    };
  },
  async decode(response) {
    // 音频是 base64 塞在 JSON 里，所以这里必须自己解
    const text = await response.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('小米 MiMo 返回了无法解析的内容');
    }
    if (data?.error) throw new Error(`小米 MiMo：${data.error.message || '请求失败'}`);
    const message = data?.choices?.[0]?.message;
    const audio = message?.audio?.data;
    if (typeof audio !== 'string' || !audio) {
      const hint = typeof message?.content === 'string' && message.content ? `：${message.content.slice(0, 100)}` : '';
      throw new Error(`小米 MiMo 没有返回音频${hint}`);
    }
    const binary = atob(audio);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  },
  async voices(conn, _ctx, query) {
    const mode = mimoMode(conn?.model);
    if (mode === 'design') return [];
    if (mode === 'clone') return [];
    const key = String(query || '').trim().toLowerCase();
    return MIMO_VOICES.map(([id, info]) => ({ id, name: id, info })).filter((voice) =>
      key ? `${voice.name} ${voice.info}`.toLowerCase().includes(key) : true,
    );
  },
  validate(conn) {
    const keys = Array.isArray(conn?.keys) ? conn.keys : [];
    if (!keys.length) return '还没有填小米 MiMo 的 API Key';
    return '';
  },
};
