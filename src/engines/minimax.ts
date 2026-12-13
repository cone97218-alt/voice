import { hexBytes } from '../core/audio';
import { HttpError, request } from '../core/http';
import type { Balance, BuiltRequest, EngineContext, EngineDef, SynthRequest, VoiceItem } from './types';

/**
 * MiniMax（Speech 系列）。
 *
 * 为什么第二家选它：解码最简单（hex → 字节）、参数最全（情绪 / 音效 / 语种 / 采样率全都能调），
 * 而且它把错误藏在 HTTP 200 里（`base_resp.status_code`），正好用来验证我们这套错误映射。
 *
 * 三条容易踩的：
 * 1. **情绪不走正文标签**，走 `voice_setting.emotion` 枚举 —— 所以 `decorate` 是原样返回，
 *    情绪由 `build()` 放进请求体。正文里的 `(laughs)` 是语气词标签，只有 2.8 系列认。
 * 2. **返回是 hex**，要自己转字节；`data` 可能是 null，必须先判空再看 `base_resp`。
 * 3. **鉴权失败也是 200**：`status_code: 1004`。这里故意把它包成 `HttpError(401)`，
 *    这样上层的密钥轮换才会换下一把钥匙（否则整池密钥只有第一把在挨骂）。
 *
 * 官方文档：https://platform.minimaxi.com/document/T2A%20V2
 */

export interface MiniParams {
  speed: number;
  vol: number;
  pitch: number;
  emotion: string;
  textNormalization: boolean;
  format: 'mp3' | 'wav' | 'flac' | 'pcm';
  sampleRate: number;
  bitrate: number;
  channel: number;
  languageBoost: string;
  soundEffects: string;
  modifyPitch: number;
  modifyIntensity: number;
  modifyTimbre: number;
}

export interface MiniConn {
  keys: string[];
  current: number;
  model: string;
  /** 中转 / 区域地址，空 = 官方国际站 */
  relay: string;
  /** 老接口要带 GroupId；新密钥可以不填 */
  groupId: string;
  params: MiniParams;
}

export const MINI_HOST = 'https://api.minimax.io';

/** 国内站是 api.minimaxi.com，海外站是 api.minimax.io —— 填在「中转地址」里即可。 */
export const MINI_MODELS = [
  'speech-2.8-hd',
  'speech-2.8-turbo',
  'speech-2.6-hd',
  'speech-2.6-turbo',
  'speech-02-hd',
  'speech-02-turbo',
  'speech-01-hd',
  'speech-01-turbo',
];

/** 只有这两个系列认 `(laughs)` 这类语气词标签（写进提示词时要用）。 */
export const MINI_TAG_MODELS = new Set(['speech-2.8-hd', 'speech-2.8-turbo']);

/** `emotion` 的 9 个枚举（官方就这 9 个，多写会被拒）。 */
const EMOTIONS: Array<[string, string]> = [
  ['happy', '高兴'],
  ['sad', '悲伤'],
  ['angry', '愤怒'],
  ['fearful', '害怕'],
  ['disgusted', '厌恶'],
  ['surprised', '惊讶'],
  ['calm', '中性'],
  ['fluent', '生动'],
  ['whisper', '低语'],
];

/**
 * 中文情绪词 → 枚举。同义词都收进来（清单 3.2 的 `MINI_EMOTION_WORDS` 就是这个东西），
 * 对不上就**不传 emotion**，让模型自己按正文演——比传一个错的枚举好。
 */
const EMOTION_WORDS: Record<string, string[]> = {
  happy: ['开心', '高兴', '快乐', '喜悦', '愉快', '欣喜', '雀跃', '欢笑', '笑意', '甜蜜', '兴奋'],
  sad: ['难过', '伤心', '悲伤', '哀伤', '失落', '沮丧', '哽咽', '哭', '哭腔', '痛苦', '心酸', '低沉'],
  angry: ['生气', '愤怒', '恼火', '发火', '暴怒', '怒吼', '不满', '烦躁'],
  fearful: ['害怕', '恐惧', '惊恐', '畏惧', '惊慌', '胆怯', '发抖', '怕'],
  disgusted: ['厌恶', '恶心', '嫌弃', '反感', '厌烦', '不屑'],
  surprised: ['惊讶', '吃惊', '震惊', '诧异', '意外', '惊喜', '错愕'],
  calm: ['平静', '冷静', '中性', '平淡', '从容', '温和', '温柔', '无奈', '严肃', '认真', '释然'],
  fluent: ['生动', '流畅', '自然', '活泼', '俏皮', '轻快', '撒娇', '元气'],
  whisper: ['低语', '耳语', '轻声', '小声', '气声', '悄悄', '呢喃', '耳畔'],
};

/** 角色语言（zh / ja…）→ `language_boost` 枚举。 */
const LANGUAGES: Record<string, string> = {
  zh: 'Chinese', yue: 'Chinese,Yue', en: 'English', ja: 'Japanese', ko: 'Korean',
  ru: 'Russian', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese',
  it: 'Italian', ar: 'Arabic', th: 'Thai', vi: 'Vietnamese', id: 'Indonesian',
  hi: 'Hindi', tr: 'Turkish', nl: 'Dutch', uk: 'Ukrainian', pl: 'Polish',
  ro: 'Romanian', el: 'Greek', cs: 'Czech', fi: 'Finnish', sv: 'Swedish',
  da: 'Danish', no: 'Norwegian', he: 'Hebrew', ms: 'Malay', fa: 'Persian',
  sk: 'Slovak', hr: 'Croatian', hu: 'Hungarian', bg: 'Bulgarian', ta: 'Tamil',
  af: 'Afrikaans', ca: 'Catalan', fil: 'Filipino', sl: 'Slovenian',
};

/** `language_boost` 的完整枚举（官方 40 个 + auto）。 */
const LANGUAGE_OPTIONS: Array<[string, string]> = [
  ['auto', '自动判断（跟随角色语言）'],
  ...Object.values(LANGUAGES).map((name) => [name, name] as [string, string]),
];

/** `status_code` → 人话 + 该不该换密钥。 */
const CODES: Record<number, { text: string; status: number }> = {
  1000: { text: '服务内部错误，稍后再试', status: 500 },
  1001: { text: '合成超时，把这句拆短一点', status: 500 },
  1002: { text: '触发限流，稍后再试', status: 429 },
  1004: { text: '密钥没有通过验证，请回官网重新复制', status: 401 },
  1008: { text: '余额不足，请先充值', status: 402 },
  1039: { text: '触发 TPM 限流（每分钟字数），把这句拆短或稍后再试', status: 429 },
  1042: { text: '文本里的非法字符超过 10%，请清理标点或特殊符号', status: 400 },
  2013: { text: '请求参数不合法（多半是模型或音色对不上）', status: 400 },
};

/** 英文情绪词 → 枚举（模型/剧本里常写英文，直接认出来比丢掉好）。 */
const EN_ALIASES: Record<string, string> = {
  happily: 'happy', happiness: 'happy', joy: 'happy', joyful: 'happy', cheerful: 'happy', excited: 'happy', delight: 'happy',
  sadly: 'sad', sadness: 'sad', sorrow: 'sad', crying: 'sad', cry: 'sad', tearful: 'sad', upset: 'sad', depressed: 'sad', lonely: 'sad',
  angrily: 'angry', anger: 'angry', furious: 'angry', mad: 'angry', annoyed: 'angry', irritated: 'angry',
  fear: 'fearful', scared: 'fearful', afraid: 'fearful', terrified: 'fearful', panicked: 'fearful', nervous: 'fearful', anxious: 'fearful', worried: 'fearful',
  disgust: 'disgusted', disgusting: 'disgusted', revolted: 'disgusted', disdainful: 'disgusted',
  surprise: 'surprised', surprising: 'surprised', shocked: 'surprised', astonished: 'surprised', amazed: 'surprised',
  neutral: 'calm', calmly: 'calm', peaceful: 'calm', gentle: 'calm', gently: 'calm', soft: 'calm', tender: 'calm', resigned: 'calm', sighing: 'calm', serious: 'calm',
  whisper: 'whisper', whispering: 'whisper', whispered: 'whisper', softly: 'whisper', murmur: 'whisper', murmuring: 'whisper', hushed: 'whisper',
  fluent: 'fluent', lively: 'fluent', playful: 'fluent',
};

/** `whisper` / `fluent` 只有 2.6 系列认，别的模型退回 `calm`。 */
function gateEmotion(value: string, model: string): string {
  if (value !== 'whisper' && value !== 'fluent') return value;
  return model.startsWith('speech-2.6') ? value : 'calm';
}

/** 中文/英文情绪 → 枚举；认不出来就返回空串（宁可不传，也不传错）。 */
export function miniEmotion(word: string, model: string): string {
  const text = String(word || '').trim();
  if (!text) return '';
  const lower = text.toLowerCase();
  if (EMOTIONS.some(([value]) => value === lower)) return gateEmotion(lower, model);
  if (EN_ALIASES[lower]) return gateEmotion(EN_ALIASES[lower], model);

  const stripped = text.replace(/[的地着]+$/, '');
  const hit = Object.entries(EMOTION_WORDS).find(([, words]) => words.includes(text) || words.includes(stripped));
  return hit ? gateEmotion(hit[0], model) : '';
}

function baseOf(conn: MiniConn): string {
  return String(conn.relay || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '') || MINI_HOST;
}

function withGroup(url: string, conn: MiniConn): string {
  const groupId = String(conn.groupId || '').trim();
  if (!groupId) return url;
  return `${url}${url.includes('?') ? '&' : '?'}GroupId=${encodeURIComponent(groupId)}`;
}

function authHeaders(key: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

/** 把 200 里的错误码翻成人话，并交给上层决定要不要换密钥。 */
function failOf(json: any): HttpError | null {
  const code = Number(json?.base_resp?.status_code);
  if (!Number.isFinite(code) || code === 0) return null;
  const known = CODES[code];
  const message = known ? known.text : String(json?.base_resp?.status_msg || '合成失败');
  return new HttpError(`MiniMax：${message}`, known?.status ?? 500, `code ${code}：${json?.base_resp?.status_msg || ''}`);
}

export const minimaxEngine: EngineDef<MiniConn> = {
  id: 'minimax',
  name: 'MiniMax',
  docs: 'https://platform.minimaxi.com/document/T2A%20V2',
  models: MINI_MODELS,
  defaultModel: 'speech-2.6-hd',
  needsKey: true,
  /** 控件管不到的两个字段：区域/中转地址、老接口的 GroupId */
  defaults: () => ({ relay: '', groupId: '' }),

  groups: [
    {
      id: 'common',
      title: '常用设置',
      fields: [
        { key: 'speed', label: '语速', type: 'number', value: 1, min: 0.5, max: 2, step: 0.05 },
        { key: 'vol', label: '音量', type: 'number', value: 1, min: 0.1, max: 10, step: 0.1, help: '1 是原音量，最大 10' },
        { key: 'pitch', label: '语调', type: 'number', value: 0, min: -12, max: 12, step: 1, help: '0 是原音色，正数更尖、负数更沉' },
        {
          key: 'emotion', label: '固定情绪', type: 'select', value: '',
          options: [['', '跟随角色情绪（推荐）'], ...EMOTIONS],
          help: '选「跟随」时按角色/台词的英文或中文情绪自动映射；这里选了就固定用它',
        },
        { key: 'textNormalization', label: '数字与符号规范化', type: 'boolean', value: true, help: '读数字、单位更准，但会慢一点' },
      ],
    },
    {
      id: 'audio',
      title: '音频输出',
      fields: [
        {
          key: 'format', label: '音频格式', type: 'select', value: 'mp3',
          options: [['mp3', 'MP3'], ['wav', 'WAV'], ['flac', 'FLAC'], ['pcm', 'PCM（自动封 WAV）']],
        },
        {
          key: 'sampleRate', label: '采样率', type: 'select', value: 32000,
          options: [[8000, '8000'], [16000, '16000'], [22050, '22050'], [24000, '24000'], [32000, '32000'], [44100, '44100']],
        },
        {
          key: 'bitrate', label: 'MP3 码率', type: 'select', value: 128000,
          options: [[32000, '32 kbps'], [64000, '64 kbps'], [128000, '128 kbps'], [256000, '256 kbps']],
          help: '只对 MP3 生效',
        },
        {
          key: 'channel', label: '声道', type: 'select', value: 1,
          options: [[1, '单声道'], [2, '双声道']],
        },
      ],
    },
    {
      id: 'language',
      title: '语言',
      fields: [
        {
          key: 'languageBoost', label: '语言增强', type: 'select', value: 'auto',
          options: LANGUAGE_OPTIONS,
          help: '选「自动」时跟随角色设置里的台词语言；小语种建议手动指定',
        },
      ],
    },
    {
      id: 'modify',
      title: '声音效果（可选）',
      fields: [
        {
          key: 'soundEffects', label: '音效', type: 'select', value: '',
          options: [
            ['', '不加'],
            ['lofi_telephone', '电话失真'],
            ['spacious_echo', '空旷回音'],
            ['auditorium_echo', '礼堂广播'],
            ['robotic', '电音'],
          ],
        },
        { key: 'modifyPitch', label: '音高偏移', type: 'number', value: 0, min: -100, max: 100, step: 5, help: '负数更低沉，正数更明亮' },
        { key: 'modifyIntensity', label: '力度偏移', type: 'number', value: 0, min: -100, max: 100, step: 5, help: '负数更刚劲，正数更轻柔' },
        { key: 'modifyTimbre', label: '音色偏移', type: 'number', value: 0, min: -100, max: 100, step: 5, help: '负数更浑厚，正数更清脆' },
      ],
    },
  ],

  /**
   * MiniMax 的情绪走请求体，不写进正文 —— 所以这里什么都不做。
   * （正文里的 `(laughs)`、`<#0.5#>` 是模型自己该写的，不是我们加的。）
   */
  decorate(text: string): string {
    return text;
  },

  build(conn: MiniConn, req: SynthRequest, key: string | null): BuiltRequest {
    const p = conn.params;
    const model = req.model || conn.model;
    if (req.text.length > 10000) throw new Error('这一段超过 10000 字，请按台词分段提交');

    const emotion = (p.emotion ? gateEmotion(String(p.emotion), model) : '') || miniEmotion(req.emotion || '', model);
    const language = p.languageBoost && p.languageBoost !== 'auto'
      ? p.languageBoost
      : LANGUAGES[String(req.language || '').toLowerCase()] || 'auto';

    const voiceSetting: Record<string, unknown> = {
      voice_id: req.voice,
      speed: p.speed,
      vol: p.vol,
      pitch: p.pitch,
    };
    if (emotion) voiceSetting.emotion = emotion;
    if (p.textNormalization) voiceSetting.text_normalization = true;

    const body: Record<string, unknown> = {
      model,
      text: req.text,
      stream: false,
      voice_setting: voiceSetting,
      audio_setting: {
        sample_rate: p.sampleRate,
        bitrate: p.bitrate,
        format: p.format,
        channel: p.channel,
      },
      language_boost: language,
    };

    // 声音效果器：只有用户动过且非 PCM 格式才发（官方限制 voice_modify 仅支持非流式 mp3/wav/flac）
    if (p.format !== 'pcm') {
      const modify: Record<string, unknown> = {};
      if (p.soundEffects) modify.sound_effects = p.soundEffects;
      if (Number(p.modifyPitch)) modify.pitch = p.modifyPitch;
      if (Number(p.modifyIntensity)) modify.intensity = p.modifyIntensity;
      if (Number(p.modifyTimbre)) modify.timbre = p.modifyTimbre;
      if (Object.keys(modify).length) body.voice_modify = modify;
    }

    return {
      url: withGroup(`${baseOf(conn)}/v1/t2a_v2`, conn),
      method: 'POST',
      headers: authHeaders(key),
      body: JSON.stringify(body),
      format: p.format,
      sampleRate: p.sampleRate,
      channels: p.channel,
    };
  },

  /** 返回的是 `{ data: { audio: "<hex>" }, base_resp }`，错误也在这个 JSON 里。 */
  async decode(response: Response, _built: BuiltRequest): Promise<Uint8Array> {
    const text = await response.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // 中转直接回了音频字节（少见，但有的中转会这样）
      if (text.length > 1000 && /^[\da-f]+$/i.test(text.slice(0, 200))) return hexBytes(text);
      throw new Error(`MiniMax 返回的不是 JSON：${text.slice(0, 200)}`);
    }
    const failed = failOf(json);
    if (failed) throw failed;
    const audio = json?.data?.audio;
    if (typeof audio !== 'string' || !audio) throw new Error('MiniMax 没有返回音频（data.audio 是空的）');
    if (/^https?:\/\//i.test(audio)) throw new Error('MiniMax 这次返回的是下载链接而不是音频数据，请把输出格式设成 hex');
    return hexBytes(audio);
  },

  /** 系统音色 + 克隆音色 + 文生音色，一次全拿。 */
  async voices(conn: MiniConn, ctx: EngineContext, query: string): Promise<VoiceItem[]> {
    const response = await request(withGroup(`${baseOf(conn)}/v1/get_voice`, conn), {
      method: 'POST',
      headers: authHeaders(ctx.key),
      body: JSON.stringify({ voice_type: 'all' }),
    });
    const text = await response.text();
    const json = JSON.parse(text || '{}');
    const failed = failOf(json);
    if (failed) throw failed;

    const groups: Array<[string, string]> = [
      ['system_voice', '系统'],
      ['voice_cloning', '克隆'],
      ['voice_generation', '文生'],
    ];
    const items: VoiceItem[] = [];
    for (const [field, label] of groups) {
      const list = Array.isArray(json?.[field]) ? json[field] : [];
      for (const item of list) {
        const id = String(item?.voice_id || '');
        if (!id) continue;
        const description = Array.isArray(item?.description) ? item.description.join(' ') : String(item?.description || '');
        items.push({
          id,
          name: String(item?.voice_name || id),
          info: [label, description].filter(Boolean).join(' · ').slice(0, 200),
        });
      }
    }
    const keyword = query.trim().toLowerCase();
    if (!keyword) return items;
    return items.filter((item) => `${item.name} ${item.id} ${item.info || ''}`.toLowerCase().includes(keyword));
  },

  async balance(_conn: MiniConn, _ctx: EngineContext): Promise<Balance> {
    // 官方没有"查余额"接口（网页端才有），这里如实说，不要编一个数字出来
    throw new Error('MiniMax 没有开放余额接口，额度请到官网「账户管理」查看');
  },

  validate(conn: MiniConn): string {
    if (!String(conn.model || '').trim()) return '请选择模型';
    if (!conn.keys?.length) return '请先填写 API Key';
    const speed = Number(conn.params?.speed);
    if (!(speed >= 0.5 && speed <= 2)) return '语速要在 0.5–2 之间';
    const vol = Number(conn.params?.vol);
    if (!(vol > 0 && vol <= 10)) return '音量要在 0 到 10 之间';
    return '';
  },
};
