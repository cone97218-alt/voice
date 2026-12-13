/**
 * 引擎契约。
 *
 * 想加一家新的语音服务？**只做两件事**：
 * 1. 在 `src/engines/` 下新建一个文件，实现下面的 `EngineDef`；
 * 2. 在 `src/engines/index.ts` 里 register 一次。
 *
 * 设置界面、密钥池、并发、缓存、账本、试听、错误提示全部自动生效——
 * 因为界面是照着 `groups` 里的字段声明**自动生成**的（见 ui/Field.vue）。
 */

export type FieldType = 'number' | 'select' | 'boolean' | 'text' | 'textarea' | 'lines' | 'password' | 'color' | 'range';

export interface Field {
  key: string;
  label: string;
  type: FieldType;
  /** 默认值 */
  value?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<[string | number, string]>;
  help?: string;
  placeholder?: string;
}

export interface FieldGroup {
  id: string;
  title: string;
  fields: Field[];
}

/** 一次合成请求（界面/其他脚本传进来的东西）。 */
export interface SynthRequest {
  text: string;
  /** 情绪：中文词或英文标签，由引擎自己决定怎么用 */
  emotion?: string;
  /** 音色 ID（或引擎自己的音色名） */
  voice: string;
  model: string;
  /** zh / ja / en …，引擎用得上就用 */
  language?: string;
}

/** 引擎把它变成"要发出去的请求"。 */
export interface BuiltRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  /** 用来决定返回的字节怎么封成 Blob（mp3 / wav / pcm / opus / flac） */
  format: string;
  sampleRate?: number;
  channels?: number;
}

export interface VoiceItem {
  id: string;
  name: string;
  /** 附加说明：描述、标签、语言 */
  info?: string;
}

export interface Balance {
  engine: string;
  /** characters（ElevenLabs 那种字符数）/ credit（Fish 的积分）/ money */
  kind: string;
  /** 直接显示给用户的一句话 */
  text: string;
  left?: number;
  used?: number;
  limit?: number;
  /** 下次重置时间戳（毫秒；0 = 未知） */
  resetAt?: number;
  /** 套餐档位 / 状态（ElevenLabs 的 tier、status） */
  tier?: string;
  status?: string;
}

export interface EngineContext {
  /** 本次请求要用的密钥（已按密钥池选好），没有就是 null */
  key: string | null;
  /** 全部密钥，失败换下一个时用 */
  keys: string[];
  signal?: AbortSignal;
}

export interface EngineDef<C = any> {
  id: string;
  name: string;
  /** 官方文档地址，显示在引擎卡片上 */
  docs?: string;
  models: string[];
  defaultModel: string;
  groups: FieldGroup[];
  /** 是否需要密钥（自己的本地服务不需要） */
  needsKey?: boolean;
  /** 把情绪写进文本（Fish/Eleven 这类靠标签的引擎用） */
  decorate?(text: string, emotion: string, conn: C): string;
  /** 生成"要发的请求" */
  build(conn: C, req: SynthRequest, key: string | null): BuiltRequest;
  /** 可选自定义传输（如 Eleven v4 Turbo 的 WebSocket）：返回 Uint8Array 跳过默认 HTTP，返回 null 走默认 HTTP */
  send?(conn: C, req: SynthRequest, key: string | null, built: BuiltRequest, signal?: AbortSignal): Promise<Uint8Array | null>;
  /** 特殊返回格式的解码（默认按字节处理） */
  decode?(response: Response, built: BuiltRequest): Promise<Uint8Array>;
  /** 音色列表（没有列表接口的引擎可以不实现） */
  voices?(conn: C, ctx: EngineContext, query: string): Promise<VoiceItem[]>;
  /** 余额（只有部分服务提供） */
  balance?(conn: C, ctx: EngineContext): Promise<Balance>;
  /** 保存前的校验，返回空串表示没问题 */
  validate?(conn: C): string;
  /** 这家引擎的默认连接配置里，控件管不到的部分（中转字段之类）；没有就用 defaultsOf 推出来的 */
  defaults?: () => Partial<C>;
}

/**
 * 从字段声明生成一份默认连接配置：
 *   { model, keys, current, params: { ...groups 里每个字段的默认值 } }
 * 引擎可以有自己的默认值（比如 fish 的默认模型）：在 EngineDef 上写 `defaults` 覆盖。
 */
export function defaultsOf<C = Record<string, unknown>>(def: EngineDef<C>): C {
  const params: Record<string, unknown> = {};
  for (const group of def.groups) {
    for (const field of group.fields) params[field.key] = field.value ?? (field.type === 'boolean' ? false : '');
  }
  const base: Record<string, unknown> = { model: def.defaultModel, params };
  if (def.needsKey !== false) {
    base.keys = [];
    base.current = 0;
  }
  return { ...base, ...(def.defaults ? def.defaults() : {}) } as C;
}
