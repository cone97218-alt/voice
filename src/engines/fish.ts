import { readBytes, request } from '../core/http';
import type { FishParams } from '../core/settings';
import type { Balance, BuiltRequest, EngineContext, EngineDef, SynthRequest, VoiceItem } from './types';

export type { FishParams };

/**
 * Fish Audio。
 *
 * 连接配置的形状（存在 settings.connections.fish）：
 *   { keys, current, model, relay, relayApi, params: { 语速、格式、采样率… } }
 * `params` 里的每一项都对应下面 `groups` 里声明的一个控件，界面的那一格就是照它画的。
 *
 * 两条接口形态（小手机的 providers.js 里也是这样分的）：
 * - **原生** `/v1/tts`：模型名放在 `model` 请求头里，字段直接平铺在 body 上。经典模型（s1 / s2 / s2.1 / drama-3）走这条。
 * - **兼容** `/v1/audio/speech`：OpenAI 格式。用户填的是 OpenAI 格式的中转时走这条。
 *
 * 情绪：Fish 读的是文本开头的方括号标签（S1 用圆括号）。中文情绪先翻成英文，再拼进正文开头。
 * 详细规则见清单文档 3.1（prompt-rule-defaults 的 voice-rules/fish 段）。
 */

export interface FishConn {
  keys: string[];
  current: number;
  model: string;
  relay: string;
  relayApi: 'fish' | 'openai';
  params: FishParams;
}

export const FISH_API = 'https://api.fish.audio';

export const FISH_MODELS = ['s3-pro', 's3-pro-free', 's2.1-pro', 's2.1-pro-free', 's2-pro', 's1', 'drama-3'];

/** 用"说戏式"标签的模型（方括号里可以写一整句）。 */
const DIRECTED = new Set(['drama-3', 's3-pro', 's3-pro-free']);

/** Fish S1 的固定情绪词（官方列表）。 */
const S1_EMOTIONS = [
  'happy', 'sad', 'angry', 'excited', 'calm', 'nervous', 'confident', 'surprised', 'satisfied', 'delighted',
  'scared', 'worried', 'upset', 'frustrated', 'depressed', 'empathetic', 'embarrassed', 'disgusted', 'moved',
  'proud', 'relaxed', 'grateful', 'curious', 'sarcastic', 'disdainful', 'unhappy', 'anxious', 'hysterical',
  'indifferent', 'uncertain', 'doubtful', 'confused', 'disappointed', 'regretful', 'guilty', 'ashamed', 'jealous',
  'envious', 'hopeful', 'optimistic', 'pessimistic', 'nostalgic', 'lonely', 'bored', 'contemptuous', 'sympathetic',
  'compassionate', 'determined', 'resigned',
];

const S1_TONES = ['in a hurry tone', 'shouting', 'screaming', 'whispering', 'soft tone'];

/**
 * 中文情绪 → 英文（Fish 只认英文）。
 * 只收常见的；对不上就不加标签（宁可没有标签，也不要写一个引擎读不懂的）。
 */
const ZH_TO_EN: Record<string, string> = {
  开心: 'happy', 高兴: 'happy', 快乐: 'happy', 喜悦: 'delighted', 兴奋: 'excited', 激动: 'excited',
  难过: 'sad', 伤心: 'sad', 悲伤: 'sad', 失落: 'upset', 委屈: 'upset', 哽咽: 'sad', 哭: 'crying',
  生气: 'angry', 愤怒: 'angry', 恼火: 'angry', 不满: 'frustrated', 烦躁: 'frustrated',
  害怕: 'scared', 恐惧: 'scared', 紧张: 'nervous', 担心: 'worried', 不安: 'anxious', 焦虑: 'anxious',
  惊讶: 'surprised', 吃惊: 'surprised', 震惊: 'surprised',
  平静: 'calm', 冷静: 'calm', 温柔: 'soft tone', 轻声: 'whispering', 低语: 'whispering', 耳语: 'whispering',
  小声: 'whispering', 严肃: 'calm', 认真: 'calm', 冷漠: 'indifferent', 冷淡: 'indifferent',
  嘲讽: 'sarcastic', 讥讽: 'sarcastic', 无奈: 'resigned', 释然: 'relaxed', 欣慰: 'moved', 感动: 'moved',
  害羞: 'embarrassed', 尴尬: 'embarrassed', 愧疚: 'guilty', 撒娇: 'soft tone', 慵懒: 'relaxed', 俏皮: 'happy',
  坚定: 'determined', 自信: 'confident', 疲惫: 'resigned', 叹气: 'sighing', 哭腔: 'sad',
};

function toEnglish(emotion: string): string {
  const word = String(emotion || '').trim();
  if (!word) return '';
  if (/^[a-z]/i.test(word)) return word;
  if (ZH_TO_EN[word]) return ZH_TO_EN[word];
  // 「温柔地」这类带后缀的：去掉尾字再试一次
  const trimmed = word.replace(/[的地着]+$/, '');
  return ZH_TO_EN[trimmed] || '';
}

/** 情绪 → 文本开头的标签。文本自己已经有标签就不动。 */
export function decorateFish(text: string, emotion: string, model: string): string {
  const word = toEnglish(emotion);
  if (!word || /^\s*[[(（]/.test(text)) return text;

  if (DIRECTED.has(model)) {
    const clean = String(emotion || '').trim().replace(/^\[([^\]]*)\]$/, '$1').replace(/[[\]]/g, '').trim();
    return clean && clean.length <= 120 ? `[${clean}] ${text}` : text;
  }
  if (model === 's1') {
    const lower = word.toLowerCase();
    return S1_EMOTIONS.includes(lower) || S1_TONES.includes(lower) ? `(${lower}) ${text}` : text;
  }
  // S2 / S2.1：自由英文短语也认，但别太长
  return /^[a-z][a-z ,'-]{1,40}$/i.test(word) ? `[${word.toLowerCase()}] ${text}` : text;
}

function baseOf(conn: FishConn): string {
  const relay = String(conn.relay || '').trim().replace(/\/+$/, '').replace(/\/v[12]$/i, '');
  return relay || FISH_API;
}

function isOpenAiRelay(conn: FishConn): boolean {
  return conn.relayApi === 'openai';
}

function authHeaders(_conn: FishConn, key: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

/** 原生请求体：字段名就是 Fish 官方文档里的名字，别改。 */
function nativeBody(conn: FishConn, req: SynthRequest, text: string): Record<string, unknown> {
  const p = conn.params;
  return {
    text,
    ...(req.voice ? { reference_id: req.voice } : {}),
    format: p.format,
    ...(p.format === 'mp3' ? { mp3_bitrate: p.mp3Bitrate } : {}),
    sample_rate: p.sampleRate,
    prosody: {
      speed: p.speed,
      volume: p.volume,
      normalize_loudness: p.normalizeLoudness,
    },
    temperature: p.temperature,
    top_p: p.topP,
    latency: p.latency,
    normalize: p.normalize,
    condition_on_previous_chunks: p.conditionOnPrevious,
    repetition_penalty: p.repetitionPenalty,
  };
}

export const fishEngine: EngineDef<FishConn> = {
  id: 'fish',
  name: 'Fish Audio',
  docs: 'https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech',
  models: FISH_MODELS,
  defaultModel: 's2.1-pro',
  needsKey: true,
  /** 控件管不到的两个字段：中转地址与接口形态 */
  defaults: () => ({ relay: '', relayApi: 'fish' as const }),

  groups: [
    {
      id: 'common',
      title: '常用设置',
      fields: [
        { key: 'speed', label: '语速', type: 'number', value: 1, min: 0.5, max: 2, step: 0.05 },
        { key: 'volume', label: '音量 · dB', type: 'number', value: 0, step: 0.5, help: '0 保持原音量' },
        { key: 'normalizeLoudness', label: '统一响度', type: 'boolean', value: true, help: 'S2 系列有效' },
        { key: 'temperature', label: '表现变化', type: 'number', value: 0.7, min: 0, max: 1, step: 0.05, help: '越高越多样' },
        { key: 'topP', label: '采样多样性', type: 'number', value: 0.7, min: 0, max: 1, step: 0.05 },
      ],
    },
    {
      id: 'audio',
      title: '音频输出',
      fields: [
        {
          key: 'format', label: '音频格式', type: 'select', value: 'mp3',
          options: [['mp3', 'MP3'], ['wav', 'WAV'], ['pcm', 'PCM（自动封 WAV）'], ['opus', 'Opus']],
        },
        {
          key: 'sampleRate', label: '采样率', type: 'select', value: 44100,
          options: [[8000, '8000'], [16000, '16000'], [24000, '24000'], [32000, '32000'], [44100, '44100'], [48000, '48000']],
        },
        {
          key: 'mp3Bitrate', label: 'MP3 码率 · kbps', type: 'select', value: 128,
          options: [[64, '64'], [128, '128'], [192, '192']],
        },
      ],
    },
    {
      id: 'generation',
      title: '更多生成参数',
      fields: [
        {
          key: 'latency', label: '延迟模式', type: 'select', value: 'normal',
          options: [['normal', '质量优先'], ['balanced', '均衡'], ['low', '低延迟']],
        },
        { key: 'normalize', label: '规范数字与文字读法', type: 'boolean', value: true },
        { key: 'conditionOnPrevious', label: '沿用前段声音上下文', type: 'boolean', value: true },
        { key: 'repetitionPenalty', label: '重复惩罚', type: 'number', value: 1.2, step: 0.05 },
      ],
    },
  ],

  decorate(text: string, emotion: string, conn: FishConn): string {
    return decorateFish(text, emotion, conn.model);
  },

  build(conn: FishConn, req: SynthRequest, key: string | null): BuiltRequest {
    const base = baseOf(conn);
    const p = conn.params;
    const text = decorateFish(req.text, req.emotion || '', req.model || conn.model);

    if (isOpenAiRelay(conn)) {
      // OpenAI 格式的中转只认标准字段：情绪标签已经在正文里了，照样有效。
      return {
        url: `${base.replace(/\/v1$/i, '')}/v1/audio/speech`,
        method: 'POST',
        headers: authHeaders(conn, key),
        body: JSON.stringify({
          model: req.model || conn.model,
          input: text,
          voice: req.voice,
          response_format: p.format === 'pcm' ? 'wav' : p.format,
          ...(Number(p.speed) && Number(p.speed) !== 1 ? { speed: p.speed } : {}),
        }),
        format: p.format,
        sampleRate: p.sampleRate,
      };
    }

    const body = nativeBody(conn, req, text);
    return {
      url: `${base}/v1/tts`,
      method: 'POST',
      headers: { ...authHeaders(conn, key), model: req.model || conn.model },
      body: JSON.stringify(body),
      format: p.format,
      sampleRate: p.sampleRate,
    };
  },

  async decode(response: Response, _built: BuiltRequest): Promise<Uint8Array> {
    const type = response.headers.get('Content-Type') || '';
    if (type.includes('json')) {
      // Fish 出错时也回 200 + JSON，这里要把它的原话带出来
      const text = await response.text();
      throw new Error(`Fish 返回的是文字而不是声音：${text.slice(0, 200)}`);
    }
    return readBytes(response);
  },

  async voices(conn: FishConn, _ctx: EngineContext, query: string): Promise<VoiceItem[]> {
    const base = baseOf(conn);
    if (isOpenAiRelay(conn)) {
      throw new Error('这个中转是 OpenAI 格式，没有音色列表：直接在角色里填 Fish 的音色 ID');
    }
    const url = new URL(`${base}/model`);
    url.searchParams.set('page_size', '50');
    url.searchParams.set('page_number', '1');
    if (query.trim()) url.searchParams.set('title', query.trim());
    // 公开音色库不需要密钥也能读；有密钥就带上，能读到自己的私有音色
    const response = await request(url.href, { headers: authHeaders(conn, _ctx.key) });
    const json = await response.json().catch(() => null);
    const items = Array.isArray(json?.items) ? json.items : [];
    return items
      .map((item: any) => ({
        id: String(item?._id || item?.id || ''),
        name: String(item?.title || item?.name || item?._id || ''),
        info: [item?.description, Array.isArray(item?.languages) ? item.languages.join('/') : '', Array.isArray(item?.tags) ? item.tags.join(' ') : '']
          .filter((x) => typeof x === 'string' && x.trim())
          .join(' · ')
          .slice(0, 200),
      }))
      .filter((item: VoiceItem) => item.id);
  },

  async balance(conn: FishConn, ctx: EngineContext): Promise<Balance> {
    const base = baseOf(conn);
    if (isOpenAiRelay(conn)) throw new Error('这个中转不提供余额查询，额度以中转网站显示的为准');
    const response = await request(`${base}/wallet/self/api-credit?check_free_credit=true`, {
      headers: authHeaders(conn, ctx.key),
    });
    const json = await response.json().catch(() => null);
    const credit = Number(json?.credit);
    if (!Number.isFinite(credit)) throw new Error('Fish 返回的余额格式不符');
    return {
      engine: 'fish',
      kind: 'credit',
      left: credit,
      text: `${credit} 积分${json?.has_free_credit === true ? '（有免费额度）' : ''}`,
    };
  },

  validate(conn: FishConn): string {
    if (!String(conn.model || '').trim()) return '请选择模型';
    if (!conn.keys?.length) return '请先填写 API Key';
    const speed = Number(conn.params?.speed);
    if (speed < 0.5 || speed > 2) return '语速要在 0.5–2 之间';
    return '';
  },
};
