import type { EngineDef } from './types';

/**
 * 豆包语音 / 火山引擎（WORK.md §9.5，照小手机 `core/doubao.js` + `providers.js` 的 v3 协议）。
 *
 * **v3 单向流式接口**（不是 v1 的 `/api/v1/tts`）：
 * ```
 * POST /proxy/https://openspeech.bytedance.com/api/v3/tts/unidirectional
 * X-Api-Resource-Id: <模型 id 原样>
 * X-Api-Request-Id: <uuid>
 * X-Api-Key: <新版密钥>            // 旧版控制台：X-Api-App-Id + X-Api-Access-Key
 * {
 *   user: { uid: 'st-voice' },
 *   req_params: {
 *     text, speaker,
 *     audio_params: { format: 'mp3'|'pcm', sample_rate, speech_rate, loudness_rate },
 *     ...(复刻 2.0 ? { model: 'seed-tts-2.0-standard' | 'expressive' } : {}),
 *     ...(有指令 ? { additions: '{"context_texts":["…"]}' } : {})
 *   }
 * }
 * ```
 * 回答是**连续拼在一起的 JSON 帧**（`{"code":0,"data":"<base64>"}`），`code === 20000000` 结束。
 *
 * 〔坑〕必须过转发：服务器不允许网页直连，所以默认地址就写成 `/proxy/…`。
 * 〔坑〕情绪不是拼进正文（那样会被念出来），而是走 `additions.context_texts` 的"语音指令"。
 */

const HOST = 'https://openspeech.bytedance.com';
const PATH = '/api/v3/tts/unidirectional';
const DEFAULT_URL = `/proxy/${HOST}${PATH}`;

const MODELS: Array<[string, string]> = [
  ['seed-tts-2.0', '合成 2.0（最像人）'],
  ['seed-tts-1.0', '合成 1.0'],
  ['seed-tts-1.0-concurr', '合成 1.0 · 并发版'],
  ['seed-icl-2.0', '声音复刻 2.0'],
  ['seed-icl-1.0', '声音复刻 1.0'],
  ['seed-icl-1.0-concurr', '声音复刻 1.0 · 并发版'],
];

/** 内置音色表（其余靠用户自己填 speaker） */
const BUILTIN_VOICES: Array<[string, string]> = [['zh_female_vv_uranus_bigtts', 'Vivi · 合成 2.0']];

/** 认"语音指令"的两个（复刻只有表现力增强版认） */
function allowsInstruction(model: string, cloneModel: string): boolean {
  return model === 'seed-tts-2.0' || (model === 'seed-icl-2.0' && cloneModel === 'seed-tts-2.0-expressive');
}

/** 情绪 → 一句语音指令：短的补成"用…的语气说"，长的（已经在说戏）原样 */
export function doubaoInstruction(emotion: string): string {
  const said = String(emotion || '')
    .trim()
    .replace(/[。.]$/, '');
  if (!said) return '';
  if (said.length <= 6 && !/[说讲念唱喊]|语气|语调|声音|地$/.test(said)) return `用${said}的语气说`;
  return said;
}

function urlOf(conn: Record<string, any>): string {
  const custom = String(conn?.params?.url || '').trim();
  if (custom) return custom.replace(/\/+$/, '');
  const relay = String(conn?.relay || '').trim();
  if (relay) return relay.replace(/\/+$/, '');
  return DEFAULT_URL;
}

/** 用户自己填的音色：一行一个 `名字,音色ID` 或 `名字|音色ID` */
function customVoices(conn: Record<string, any>): Array<{ id: string; name: string }> {
  const raw = String(conn?.params?.voices || '');
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, id] = line.split(/[,，|]/).map((part) => (part || '').trim());
      return { id: id || name, name: name || id };
    })
    .filter((voice) => !!voice.id)
    .slice(0, 200);
}

function bytesFromBase64(text: string): Uint8Array {
  const clean = String(text || '').replace(/^data:[^,]+,/, '').replace(/\s/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index);
  return out;
}

interface Frame {
  code: number;
  message: string;
  data: string;
}

/**
 * 连续 JSON 帧解析（照 `doubao.js`）：网络会把这串切碎，帧间可能有空白，
 * 也要防 `data` 里出现 `{}` 把括号计数搞错（字符串内的括号不算）。
 */
export function parseFrames(raw: string): { bytes: Uint8Array; ended: boolean } {
  const text = String(raw || '');
  const chunks: Uint8Array[] = [];
  let total = 0;
  let ended = false;
  let index = 0;
  while (index < text.length) {
    while (index < text.length && /\s/.test(text[index])) index++;
    if (index >= text.length) break;
    if (text[index] !== '{') throw new Error('豆包返回的不是 JSON 音频流（可能是一个错误页）');
    let depth = 0;
    let inString = false;
    let escape = false;
    let end = -1;
    for (let at = index; at < text.length; at++) {
      const char = text[at];
      if (inString) {
        if (escape) escape = false;
        else if (char === '\\') escape = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth++;
      else if (char === '}') {
        depth--;
        if (depth === 0) {
          end = at + 1;
          break;
        }
      }
    }
    if (end < 0) throw new Error('豆包返回的音频流被截断了（没有收到完成标记）');
    let frame: Frame;
    try {
      frame = JSON.parse(text.slice(index, end)) as Frame;
    } catch {
      throw new Error('豆包返回的 JSON 帧无效');
    }
    index = end;
    const code = Number(frame?.code ?? 0);
    if (code !== 0 && code !== 20000000) {
      throw new Error(`豆包语音：${code} · ${String(frame?.message || '').slice(0, 180)}`);
    }
    if (typeof frame.data === 'string' && frame.data) {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(frame.data)) throw new Error('豆包返回的音频数据不是 base64');
      const bytes = bytesFromBase64(frame.data);
      chunks.push(bytes);
      total += bytes.length;
      if (total > 64 * 1024 * 1024) throw new Error('单段豆包语音过大（超过 64MB）');
    }
    if (code === 20000000) {
      ended = true;
      break;
    }
  }
  if (!ended) throw new Error('豆包没有返回完成标记，这次的声音可能不完整');
  if (!total) throw new Error('豆包没有返回声音');
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return { bytes: out, ended };
}

export const doubaoEngine: EngineDef<Record<string, any>> = {
  id: 'doubao',
  name: '豆包语音',
  docs: 'https://www.volcengine.com/docs/6561',
  models: MODELS.map(([id]) => id),
  defaultModel: 'seed-tts-2.0',
  groups: [
    {
      id: 'conn',
      title: '连接',
      fields: [
        { key: 'url', label: '接口地址', type: 'text', value: '', placeholder: DEFAULT_URL, help: '留空就用官方 v3 地址（走酒馆转发）；有自己的中转就填这里' },
        { key: 'appid', label: 'App ID', type: 'text', value: '', help: '旧版控制台才要：填了它就用 X-Api-App-Id + X-Api-Access-Key' },
      ],
    },
    {
      id: 'sound',
      title: '声音',
      fields: [
        { key: 'format', label: '音频格式', type: 'select', value: 'mp3', options: [['mp3', 'MP3'], ['pcm', 'PCM（自动封 WAV）']] },
        {
          key: 'sampleRate',
          label: '采样率',
          type: 'select',
          value: 24000,
          options: [[8000, '8k'], [16000, '16k'], [22050, '22.05k'], [24000, '24k'], [32000, '32k'], [44100, '44.1k'], [48000, '48k']],
        },
        { key: 'speed', label: '语速', type: 'number', value: 0, min: -50, max: 100, step: 5, help: '0 = 正常；对应 speech_rate' },
        { key: 'volume', label: '音量', type: 'number', value: 0, min: -50, max: 100, step: 5, help: '对应 loudness_rate' },
        { key: 'pitch', label: '音调', type: 'number', value: 0, min: -12, max: 12, step: 1, help: 'post_process.pitch，0 = 不变' },
      ],
    },
    {
      id: 'mood',
      title: '语气',
      fields: [
        {
          key: 'context',
          label: '语音指令',
          type: 'textarea',
          value: '',
          help: '给配音演员说戏的一整句（例如"压低声音、语速偏慢，像深夜说话"）。和情绪一起进 context_texts；合成 1.0 不认',
        },
        {
          key: 'cloneModel',
          label: '复刻模型档',
          type: 'select',
          value: 'seed-tts-2.0-standard',
          options: [
            ['seed-tts-2.0-standard', '2.0 标准'],
            ['seed-tts-2.0-expressive', '2.0 表现力增强'],
          ],
          help: '只在「声音复刻 2.0」下生效；表现力增强才认语音指令',
        },
      ],
    },
    {
      id: 'voices',
      title: '自己的音色',
      fields: [
        {
          key: 'voices',
          label: '音色表',
          type: 'textarea',
          value: '',
          help: '一行一个：名字,音色ID（音色 ID 就是 speaker，形如 zh_female_vv_uranus_bigtts）',
        },
      ],
    },
  ],
  defaults: () => ({ model: 'seed-tts-2.0', relay: '', params: {}, keys: [], current: 0 }),
  build(conn, req, key) {
    const params = conn?.params || {};
    const model = String(req.model || conn?.model || 'seed-tts-2.0');
    const format = String(params.format || 'mp3').startsWith('pcm') ? 'pcm' : 'mp3';
    const sampleRate = Number(params.sampleRate) || 24000;
    const appId = String(params.appid || '').trim();
    const voice = String(req.voice || '').trim();
    if (!voice) throw new Error('请在角色里选一个豆包音色（speaker）');

    const instruction = allowsInstruction(model, String(params.cloneModel || 'seed-tts-2.0-standard'))
      ? [String(params.context || '').trim(), doubaoInstruction(req.emotion || '')].filter(Boolean).join('；')
      : String(params.context || '').trim();
    const additions: Record<string, unknown> = {};
    const pitch = Number(params.pitch) || 0;
    if (pitch) additions.post_process = { pitch };
    if (instruction) additions.context_texts = [instruction];

    const reqParams: Record<string, unknown> = {
      text: req.text,
      speaker: voice,
      audio_params: {
        format,
        sample_rate: sampleRate,
        speech_rate: Number(params.speed) || 0,
        loudness_rate: Number(params.volume) || 0,
      },
    };
    if (model === 'seed-icl-2.0') reqParams.model = String(params.cloneModel || 'seed-tts-2.0-standard');
    if (Object.keys(additions).length) reqParams.additions = JSON.stringify(additions);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      // 资源 ID 就是模型 id 本身（没有 volc.service_type.* 映射）
      'X-Api-Resource-Id': model,
      'X-Api-Request-Id': `stvoice_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    };
    if (appId) {
      headers['X-Api-App-Id'] = appId;
      headers['X-Api-Access-Key'] = key || '';
    } else {
      headers['X-Api-Key'] = key || '';
    }

    return {
      url: urlOf(conn),
      method: 'POST',
      headers,
      body: JSON.stringify({ user: { uid: 'st-voice' }, req_params: reqParams }),
      format,
      sampleRate,
      channels: 1,
    };
  },
  async decode(response) {
    const type = response.headers.get('Content-Type') || '';
    if (type.includes('text/html')) throw new Error('豆包接口返回了一个网页：多半是酒馆没开转发，或者这个地址不对');
    const raw = await response.text();
    return parseFrames(raw).bytes;
  },
  voices(conn, _ctx, query) {
    const model = String(conn?.model || 'seed-tts-2.0');
    const all = [...BUILTIN_VOICES.filter(() => model === 'seed-tts-2.0').map(([id, name]) => ({ id, name, info: '' })), ...customVoices(conn).map((voice) => ({ ...voice, info: '自己的音色' }))];
    const key = String(query || '').trim().toLowerCase();
    return Promise.resolve(all.filter((voice) => (key ? `${voice.name} ${voice.id}`.toLowerCase().includes(key) : true)));
  },
  validate(conn) {
    const keys = Array.isArray(conn?.keys) ? conn.keys : [];
    if (!keys.length) return '还没有填豆包的 API Key / Access Token';
    return '';
  },
};
