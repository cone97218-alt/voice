import { hostWindow, notify } from './env';
import { FREE_FORMAT, builtinVoiceFormat, compileFormat } from './protocol';

/**
 * 设置：整个脚本只有这一份配置，全部放在宿主 localStorage（跟着酒馆账号走）。
 * 音频缓存和账本在 IndexedDB，不放这里（体积差三个数量级）。
 *
 * 加新引擎时：写一个 engines/xxx.ts，在它的 EngineDef 里声明 `groups`（参数控件），
 * 注册时顺手 `registerConnectionFactory(id, () => ({ model, params: {...} }))`，
 * 本文件不需要改。
 */

export interface FishParams {
  speed: number;
  volume: number;
  normalizeLoudness: boolean;
  temperature: number;
  topP: number;
  format: 'mp3' | 'wav' | 'pcm' | 'opus';
  sampleRate: number;
  mp3Bitrate: number;
  latency: 'normal' | 'balanced' | 'low';
  normalize: boolean;
  conditionOnPrevious: boolean;
  repetitionPenalty: number;
}

export interface FishConnection {
  keys: string[];
  /** 正在用第几个密钥（0 起） */
  current: number;
  model: string;
  /** 中转地址，空 = 直连 */
  relay: string;
  /** 中转的接口形态 */
  relayApi: 'fish' | 'openai';
  params: FishParams;
}

/** 作用域：聊天最窄、全局最广（同名时越窄的越优先）。 */
export type RoleScope = 'chat' | 'role' | 'global';

/**
 * 角色绑定（WORK.md §6.6.3）：**只有一种记录**，`scope` 决定它属于谁。
 * - `scope='role'`  → 属于一张角色卡（`cardId`），这张卡的每份聊天都有
 * - `scope='chat'`  → 只属于这一份聊天（`chatId`）
 * - `scope='global'`→ 任何聊天、任何人物都有
 *
 * 同名时：聊天 > 角色 > 全局。多条都保留，互不覆盖；
 * 界面上「改归属」的做法是**复制一份**再改 scope，不是把原条搬走。
 */
export interface RoleBinding {
  id: string;
  /** 角色名，和正文/角色 App 里的名字一致 */
  name: string;
  /** 正文里的别名（正文里可能用简称/昵称指代这个人） */
  alias: string;
  scope: RoleScope;
  /** scope='role' 时的归属卡（角色卡 avatar 文件名，取不到时退回角色名） */
  cardId: string;
  /** scope='chat' 时的归属聊天 */
  chatId: string;
  engine: string;
  model: string;
  voice: string;
  /** 可读音色名（从收藏夹或引擎搜索挑中时记一份，列表不显示一串英文乱码 ID） */
  voiceName?: string;
  language: string;
  /** 0.2–2，1 = 原始音量 */
  volume: number;
  /** 0.5–2，1 = 原始语速（只在这家引擎有 speed 参数时生效） */
  speed: number;
  /** 自定义试听台词（勾了「自定义」才用；否则用设置里按语种那句） */
  testLine: string;
  /** 自定义试听台词的**情绪**（只用于试听，跟台词一起存） */
  testEmotion: string;
  useTestLine: boolean;
  /** 标注时自动建的角色、还没选音色（配音页显示「待配」标记） */
  needsVoice?: boolean;
  /** 音色是 AI 自动挑的（可以随时手动换） */
  autoVoice?: boolean;
  /** 自动挑音色的理由（界面上给一句说明） */
  autoReason?: string;
}

/**
 * 别名可以写多个：用「、」「，」「,」「;」或空格分隔都认（`郁森、小森 森森` → 三个）。
 * 正文配音要用别名指代这个人时，拿这个函数拆。
 */
export function parseAliases(text: string | undefined): string[] {
  return String(text || '')
    .split(/[、，,;；\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 旧名字，内部还有地方这么叫它 */
export type RoleRoute = RoleBinding;

/** 调文字模型走哪条通道：柏宝绘副 API / 酒馆主 API / ST-API 自定义勾选 */
export type StoryChannel = 'sub' | 'main' | 'stapi';

/** 台词小窗停靠位置：顶部居中 / 左上方 / 底部输入框上方 */
export type SubtitlePos = 'top' | 'top-left' | 'bottom';

/** 默认台词 / 译文包裹符号对（用户可在设置里自行增删） */
export const DEFAULT_SUBTITLE_WRAPPERS = '（…） (…) 『…』 「…」 “…” "…" 【…】 *…* _…_ 〔…〕 〈…〉 《…》';

export interface GeneralSettings {
  /** 自动 / 亮 / 暗 */
  theme: 'system' | 'light' | 'dark';
  /** 默认台词语言；角色里单独设了就用角色的 */
  defaultLanguage: string;
  /** 每个引擎同时最多发几个请求 */
  concurrency: number;
  timeoutMs: number;
  /** 直连被 CORS 挡时是否退回酒馆的 /proxy/ */
  proxyFallback: boolean;
  cacheEnabled: boolean;
  cacheLimitMB: number;
  /**
   * 全局试听台词：**按语种各备一句**（WORK.md §6.6.4）。
   * 键是语言代码（zh / en / ja / yue …），也可以自己加一行。
   * 试听时按角色的台词语言取；取不到就回落 zh，再取不到就用第一句非空的。
   */
  testLines: Record<string, string>;
  /** 正文里台词的写法（可编译的格式，见 core/protocol.ts） */
  dialogueFormat: string;
  /**
   * 新输出用**短标签** `<i-tts></i-tts>` 而不是 `<tts></tts>`（照小手机的 `shortTags`）。
   * 两种写法**永远都能读**，这个开关只决定内置格式往哪边写；
   * 自定义格式不受影响（小手机也是"自定义格式按预设输出"）。
   */
  shortTags: boolean;
  /** 正文配音：把台词换成声波按钮挂到聊天楼层里（默认关，免得吓到人） */
  storyVoice: boolean;
  /** 正文配音：新楼层出现时顺序提前生成（§7-F5） */
  storyPrefetch: boolean;
  /** 回复完成后自动标配音效标记（拓展一） */
  storyAuto: boolean;
  /** 标注完成后自动生成配音（拓展二） */
  storyAutoTts: boolean;
  /** 标注完成后让 AI 按角色从音色库挑一个音色（用户 2026-12-13 要的） */
  autoVoice: boolean;
  /** 整楼播放时把台词之间的正文也念出来（旁白） */
  storyNarration: boolean;
  /** 旁白用谁：浏览器自带朗读（免费）还是「旁白」这个人绑定 */
  narrationMode: 'system' | 'role';
  /** 音效 / 氛围音的音量（0–1，播放端增益） */
  sfxVolume: number;
  ambienceVolume: number;
  /** 声波图标缩放倍率（0.45–1.2，默认 0.7） */
  waveScale: number;
  /** 声波播放/生成时的起伏幅度（0.2–1.5，默认 0.8） */
  waveAmplitude: number;
  /** 声波颜色是否跟随酒馆主题（SmartThemeQuoteColor / BodyColor / UnderlineColor） */
  waveThemeColor: boolean;
  /** 关闭跟随主题时的自定义声波颜色 */
  waveColor: string;
  /** 楼层 CC 菜单里显示哪些按钮（勾选的才显示） */
  floorMenuItems: {
    annotateBoth: boolean;
    annotateVoice: boolean;
    annotateSound: boolean;
    annotatePlay: boolean;
    play: boolean;
    stopAmbience: boolean;
  };
  /** 声波按钮的律动动画（省电/看不惯可以关掉） */
  waveMotion: boolean;
  /** 播放台词时显示极窄悬浮台词小窗（双语时播原文、显示中文译文） */
  subtitleBar: boolean;
  /** 台词小窗停靠位置：top（顶部居中） / top-left（左上方） / bottom（底部） */
  subtitlePos: SubtitlePos;
  /** 台词小窗提取中文译文时识别的包裹符号对（空格/逗号分隔，每对按 左…右 写） */
  subtitleWrappers: string;
  /** 调模型走哪条通道：柏宝绘副 API / 酒馆主 API / ST-API（API 管理）自定义勾选 */
  storyChannel: StoryChannel;
  /** 走 ST-API 时勾选的渠道 ID */
  storyApiProfileId: string;
  /** 走 ST-API 时使用的模型名（留空则用该渠道的默认模型） */
  storyApiModel: string;
  /**
   * 发给模型时去掉旧楼层里的配音标签（照小手机的 `stripVoice`，**默认开**）。
   * 酒馆里的正文照样保留标签（声波靠它画），只是交给模型的那份只留译文。
   */
  stripVoice: boolean;
  /**
   * 发给**正文聊天模型**的副本里额外去掉的内容（v0.3.4，用户要的填空项）：
   * 一行一条。`<tag>` 表示整段删掉同名成对标签（含内容）；`/正则/gi` 按正则删。
   * 只影响发给正文模型的副本：标注模型收到的是原文，不受影响。
   */
  stripExtra: string;
  /** 去掉旧标签时保留最近一条做格式示范（照 `voiceExample`，默认关：留着它模型会照着学） */
  voiceExample: boolean;
  /** 启动时自动检查更新（只提示，不自动替换） */
  autoUpdate: boolean;
  /** 上次检查更新的时间戳（0 = 从没查过） */
  lastUpdateCheck: number;
  /**
   * 用户导入的样式文件（css 文本），注入在 root 之后，可以覆盖所有 `.vv-*`。
   * 2026-12-12 起只在设置里「导入文件 / 清除」，不再提供在线编辑。
   */
  customCss: string;
}

/**
 * 自定义渠道（§6.5）：用户自己加的中转 / 反代 / 第三方兼容站。
 * 和官方引擎并列排在引擎页的渠道下拉里，走「OpenAI 兼容」或「Fish 兼容」两种接口形态。
 */
export interface CustomChannel {
  id: string;
  name: string;
  /** 接口根地址，例如 https://api.example.com（不带 /v1/audio/speech） */
  base: string;
  api: 'openai' | 'fish';
  /** 默认模型名（角色里也可以覆盖） */
  model: string;
  keys: string[];
  current: number;
}

export interface Settings {
  version: 1;
  general: GeneralSettings;
  connections: Record<string, any>;
  roles: RoleRoute[];
  /** 自定义渠道（官方渠道不在这里，它们由引擎注册表提供） */
  customChannels: CustomChannel[];
}

const STORE_KEY = 'st-voice:settings:v1';

/**
 * 出厂的三句试听台词（按语种）。用户可以在设置里改、也可以自己加语种。
 * 挑的是"有停顿、有情绪、不拗口"的短句，方便听出音色差别。
 */
export const DEFAULT_TEST_LINES: Record<string, string> = {
  zh: '雨还没停。再坐一会儿吧。',
  en: 'The rain has not stopped yet. Sit with me a little longer.',
  ja: '雨はまだ止まない。もう少しだけ、そばにいて。',
};

/** 按语言代码取试听台词：`en-US` 这种先试整串，再试主语言，最后回落 zh / 第一条非空。 */
export function testLineFor(language: string | undefined, lines?: Record<string, string>): string {
  const table = lines || getSettings().general.testLines || {};
  const want = String(language || '').trim();
  if (want && table[want]) return table[want];
  const short = want.split(/[-_]/)[0];
  if (short && table[short]) return table[short];
  if (table.zh) return table.zh;
  const first = Object.values(table).find((text) => String(text || '').trim());
  return first || '';
}

export const DEFAULT_FISH_PARAMS: FishParams = {
  speed: 1,
  volume: 0,
  normalizeLoudness: true,
  temperature: 0.7,
  topP: 0.7,
  format: 'mp3',
  sampleRate: 44100,
  mp3Bitrate: 128,
  latency: 'normal',
  normalize: true,
  conditionOnPrevious: true,
  repetitionPenalty: 1.2,
};

export function defaultFish(): FishConnection {
  return {
    keys: [],
    current: 0,
    model: 's2.1-pro',
    relay: '',
    relayApi: 'fish',
    params: { ...DEFAULT_FISH_PARAMS },
  };
}

export function defaultSettings(): Settings {
  return {
    version: 1,
    general: {
      theme: 'system',
      defaultLanguage: 'zh',
      concurrency: 2,
      timeoutMs: 60000,
      proxyFallback: true,
      cacheEnabled: true,
      cacheLimitMB: 200,
      testLines: { ...DEFAULT_TEST_LINES },
      dialogueFormat: FREE_FORMAT,
      shortTags: false,
      storyVoice: false,
      storyPrefetch: true,
      storyAuto: false,
      storyAutoTts: false,
      autoVoice: false,
      storyNarration: false,
      narrationMode: 'system',
      sfxVolume: 0.8,
      ambienceVolume: 0.5,
      waveMotion: true,
      subtitleBar: true,
      subtitlePos: 'top',
      subtitleWrappers: DEFAULT_SUBTITLE_WRAPPERS,
      waveScale: 0.65,
      waveAmplitude: 0.8,
      waveThemeColor: true,
      waveColor: '#ff9d7a',
      floorMenuItems: {
        annotateBoth: true,
        annotateVoice: true,
        annotateSound: true,
        annotatePlay: true,
        play: true,
        stopAmbience: true,
      },
      storyChannel: 'stapi',
      storyApiProfileId: '',
      storyApiModel: '',
      stripVoice: true,
      voiceExample: false,
      stripExtra: '<details>\n<thinking>',
      autoUpdate: false,
      lastUpdateCheck: 0,
      customCss: '',
    },
    connections: { fish: defaultFish() },
    roles: [],
    customChannels: [],
  };
}

/** 新的自定义渠道（id 只在这里生成一次，之后不再变） */
export function newCustomChannel(name = '自定义渠道'): CustomChannel {
  return { id: `ch_${Date.now().toString(36)}`, name, base: '', api: 'openai', model: '', keys: [], current: 0 };
}

function normalizeChannel(raw: any): CustomChannel {
  const keys = Array.isArray(raw?.keys) ? raw.keys.map(String).filter(Boolean) : [];
  return {
    id: String(raw?.id || ''),
    name: String(raw?.name || '自定义渠道').trim() || '自定义渠道',
    base: String(raw?.base || '').trim(),
    api: raw?.api === 'fish' ? 'fish' : 'openai',
    model: String(raw?.model || '').trim(),
    keys,
    current: clamp(Math.round(Number(raw?.current) || 0), 0, Math.max(0, keys.length - 1)),
  };
}

let cache: Settings | null = null;
const listeners = new Set<(s: Settings) => void>();

function read(): Settings {
  // 读盘时一定会跑一次 normalize，所以"过期"这件事到这里就算了结了
  stale = false;
  try {
    const raw = hostWindow.localStorage.getItem(STORE_KEY);
    if (!raw) return defaultSettings();
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return normalize(parsed);
  } catch {
    return defaultSettings();
  }
}

/**
 * 每家引擎的「空配置」从哪来。引擎在注册时把自己登记进来（见 engines/index.ts），
 * 这里就不用每加一家改一次。fish 写死在这里只是为了保证默认设置永远完整。
 */
const factories: Record<string, () => Record<string, any>> = { fish: defaultFish };

/**
 * 登记之后设置就"过期"了：之前读过的缓存里没有这家引擎（或它的 params 是空的），
 * 下次 getSettings() 必须重新归一一次，把新引擎的默认参数补上。
 *
 * 不做这一步的后果很具体：新加一家引擎，老用户进去看到的是空 params，
 * 校验直接报「语速要在 0.5–2 之间」，得随手动一个控件才能用。
 */
let stale = false;

export function registerConnectionFactory(id: string, factory: () => Record<string, any>): void {
  factories[id] = factory;
  stale = true;
}

/** 所有已登记引擎的出厂配置（「恢复默认」用）。 */
export function defaultConnections(): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [id, factory] of Object.entries(factories)) out[id] = factory();
  return out;
}

/** 宽容归一：缺字段补默认，多余字段保留（第三方扩展写进来的东西不能被吃掉）。 */
export function normalize(value: Partial<Settings> | null | undefined): Settings {
  const base = defaultSettings();
  if (!value || typeof value !== 'object') return base;
  const general = { ...base.general, ...(value.general || {}) };
  general.concurrency = clamp(Math.round(Number(general.concurrency) || 2), 1, 8);
  general.timeoutMs = clamp(Math.round(Number(general.timeoutMs) || 60000), 5000, 180000);
  general.cacheLimitMB = clamp(Math.round(Number(general.cacheLimitMB) || 200), 0, 4096);
  general.testLines = normalizeTestLines(general.testLines);
  if (!compileFormatOk(general.dialogueFormat)) general.dialogueFormat = FREE_FORMAT;
  general.shortTags = general.shortTags === true;
  general.storyVoice = general.storyVoice === true;
  general.storyPrefetch = general.storyPrefetch !== false;
  general.storyAuto = general.storyAuto === true;
  general.storyAutoTts = general.storyAutoTts === true;
  general.autoVoice = general.autoVoice === true;
  general.storyNarration = general.storyNarration === true;
  general.narrationMode = general.narrationMode === 'role' ? 'role' : 'system';
  general.waveScale = clamp(Number(general.waveScale) || 0.65, 0.45, 1.2);
  general.waveAmplitude = clamp(Number(general.waveAmplitude) || 0.8, 0.2, 1.5);
  general.waveThemeColor = general.waveThemeColor !== false;
  general.waveColor = /^#[0-9a-f]{6}$/i.test(String(general.waveColor || '')) ? String(general.waveColor) : '#ff9d7a';
  const rawMenu = (general as any).floorMenuItems || {};
  general.floorMenuItems = {
    annotateBoth: rawMenu.annotateBoth !== false,
    annotateVoice: rawMenu.annotateVoice !== false,
    annotateSound: rawMenu.annotateSound !== false,
    annotatePlay: rawMenu.annotatePlay !== false,
    play: rawMenu.play !== false,
    stopAmbience: rawMenu.stopAmbience !== false,
  };
  general.sfxVolume = Math.min(1, Math.max(0, Number(general.sfxVolume) || 0));
  general.ambienceVolume = Math.min(1, Math.max(0, Number(general.ambienceVolume) || 0));
  general.waveMotion = general.waveMotion !== false;
  general.subtitleBar = general.subtitleBar !== false;
  general.subtitlePos = general.subtitlePos === 'top-left' ? 'top-left' : general.subtitlePos === 'bottom' ? 'bottom' : 'top';
  general.subtitleWrappers = String(general.subtitleWrappers ?? DEFAULT_SUBTITLE_WRAPPERS).trim() || DEFAULT_SUBTITLE_WRAPPERS;
  general.storyChannel = 'stapi';
  general.storyApiProfileId = String(general.storyApiProfileId || '').trim();
  general.storyApiModel = String(general.storyApiModel || '').trim();
  general.stripVoice = general.stripVoice !== false;
  general.voiceExample = general.voiceExample === true;
  general.autoUpdate = general.autoUpdate === true;
  general.lastUpdateCheck = Number(general.lastUpdateCheck) || 0;

  const connections: Record<string, any> = {};
  for (const [id, factory] of Object.entries(factories)) {
    connections[id] = normalizeConnection(factory(), (value.connections || {})[id]);
  }
  // 没登记出厂函数的引擎配置（第三方直接写进 localStorage 的）原样留着
  for (const [id, raw] of Object.entries(value.connections || {})) {
    if (!(id in connections)) connections[id] = raw;
  }

  return {
    version: 1,
    general,
    connections,
    roles: Array.isArray(value.roles) ? value.roles.map(normalizeRole) : [],
    customChannels: Array.isArray(value.customChannels)
      ? value.customChannels.map(normalizeChannel).filter((channel) => !!channel.id)
      : [],
  };
}

/** 改一个自定义渠道（保存后要调 `syncCustomEngines()` 让注册表跟上）。 */
export function updateCustomChannel(id: string, patch: Partial<CustomChannel>): Settings {
  const current = getSettings();
  const list = current.customChannels.map((channel) => (channel.id === id ? normalizeChannel({ ...channel, ...patch }) : channel));
  return updateSettings({ customChannels: list });
}

export function removeCustomChannel(id: string): Settings {
  const current = getSettings();
  return updateSettings({ customChannels: current.customChannels.filter((channel) => channel.id !== id) });
}

export function addCustomChannel(channel: CustomChannel): Settings {
  const current = getSettings();
  return updateSettings({ customChannels: [...current.customChannels, normalizeChannel(channel)] });
}

function normalizeConnection(base: Record<string, any>, raw: any): Record<string, any> {
  if (!raw || typeof raw !== 'object') return base;
  const out: Record<string, any> = { ...base, ...raw };
  if (base.params && typeof base.params === 'object') out.params = { ...base.params, ...(raw.params || {}) };
  if (Array.isArray(base.keys) || Array.isArray(raw.keys)) {
    const keys = Array.isArray(raw.keys) ? raw.keys.map(String).filter(Boolean) : [];
    out.keys = keys;
    out.current = clamp(Math.round(Number(raw.current) || 0), 0, Math.max(0, keys.length - 1));
  }
  return out;
}

function normalizeRole(raw: any): RoleBinding {
  const scopeRaw = String(raw?.scope || '');
  // 老数据没有 scope：当「全局」处理，行为和以前完全一致（按名字到处都能找到）
  const scope: RoleScope = scopeRaw === 'chat' || scopeRaw === 'role' || scopeRaw === 'global' ? scopeRaw : 'global';
  return {
    id: String(raw?.id || ''),
    name: String(raw?.name || '').trim(),
    alias: String(raw?.alias || '').trim(),
    scope,
    cardId: String(raw?.cardId || ''),
    chatId: String(raw?.chatId || ''),
    engine: String(raw?.engine || 'fish'),
    model: String(raw?.model || ''),
    voice: String(raw?.voice || '').trim(),
    voiceName: String(raw?.voiceName || '').trim(),
    language: String(raw?.language || 'zh').trim(),
    volume: clamp(Number(raw?.volume) || 1, 0.2, 2),
    speed: clamp(Number(raw?.speed) || 1, 0.5, 2),
    testLine: String(raw?.testLine || ''),
    testEmotion: String(raw?.testEmotion || ''),
    useTestLine: raw?.useTestLine === true,
    needsVoice: raw?.needsVoice === true,
    autoVoice: raw?.autoVoice === true,
    autoReason: String(raw?.autoReason || ''),
  };
}

/* ── 作用域解析（WORK.md §6.6.3） ─────────────────────────────────────── */

export interface RoleWhere {
  /** 当前角色卡 */
  cardId: string;
  /** 当前聊天 */
  chatId: string;
}

const SCOPE_RANK: Record<RoleScope, number> = { chat: 0, role: 1, global: 2 };

/** 这条记录是不是属于这个现场（没有 card/chat 标识的老数据一律算命中，不改变旧行为）。 */
function inScope(role: RoleBinding, where: RoleWhere): boolean {
  if (role.scope === 'global') return true;
  if (role.scope === 'role') return !role.cardId || role.cardId === where.cardId;
  return !role.chatId || role.chatId === where.chatId;
}

/**
 * 一个人**生效**的那一条：聊天 > 角色 > 全局；同档里后写的赢。
 * 找不到返回 null（调用方自己去说人话）。
 */
export function resolveRole(name: string, where: RoleWhere, roles?: RoleBinding[]): RoleBinding | null {
  const key = String(name || '').trim();
  if (!key) return null;
  const list = (roles || getSettings().roles).filter((role) => role.name === key && inScope(role, where));
  if (!list.length) return null;
  return list.reduce((best, role) => (SCOPE_RANK[role.scope] < SCOPE_RANK[best.scope] ? role : best), list[list.length - 1]);
}

/**
 * 当前现场应该看到的人：每个名字解析出一条，保留首次出现的顺序。
 * （配音页的列表就是它；切换聊天后名字一样但指向另一条记录）
 */
export function visibleRoles(where: RoleWhere, roles?: RoleBinding[]): RoleBinding[] {
  const out: RoleBinding[] = [];
  const seen = new Set<string>();
  for (const role of roles || getSettings().roles) {
    if (!role.name || seen.has(role.name)) continue;
    const winner = resolveRole(role.name, where, roles);
    if (!winner) continue;
    seen.add(role.name);
    out.push(winner);
  }
  return out;
}

/** 某个人在各个档里的全部记录（界面上「这条覆盖了谁」用）。 */
export function roleLayers(name: string, roles?: RoleBinding[]): RoleBinding[] {
  const key = String(name || '').trim();
  return (roles || getSettings().roles)
    .filter((role) => role.name === key)
    .sort((a, b) => SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope]);
}

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

function compileFormatOk(format: unknown): boolean {
  return compileFormat(String(format || '')).ok;
}

/**
 * 现在**真正生效**的台词格式：内置格式会跟着「短标签」开关在 `<tts>` / `<i-tts>` 之间切；
 * 自定义格式原样返回（小手机也是这个规矩：自定义格式按预设输出）。
 */
export function activeDialogueFormat(): string {
  const general = getSettings().general;
  return builtinVoiceFormat(general.dialogueFormat, general.shortTags === true);
}

/** 试听台词表：只收字符串、语种代码去掉空格；出厂三句始终垫底，用户删光了也能念。 */
function normalizeTestLines(raw: unknown): Record<string, string> {
  const out: Record<string, string> = { ...DEFAULT_TEST_LINES };
  if (raw && typeof raw === 'object') {
    for (const [code, text] of Object.entries(raw as Record<string, unknown>)) {
      const key = String(code || '').trim();
      if (!key) continue;
      if (typeof text === 'string') out[key] = text;
    }
  }
  return out;
}

export function getSettings(): Settings {
  if (!cache) {
    cache = read();
  } else if (stale) {
    // 有新引擎登记进来：重新归一，补齐它的默认连接配置
    cache = normalize(cache);
    stale = false;
    persist();
  }
  return cache;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const current = getSettings();
  const merged = {
    ...current,
    ...patch,
    general: patch.general ? { ...current.general, ...patch.general } : current.general,
  };
  const next = normalize(merged);
  stale = false;
  cache = next;
  persist();
  for (const fn of listeners) {
    try {
      fn(next);
    } catch (error) {
      console.warn('[voice] settings listener error', error);
    }
  }
  return next;
}

/** 改单个引擎的连接（设置页每一格都走这里，避免整份覆盖）。 */
export function updateConnection(engine: string, patch: Record<string, unknown>): Settings {
  const current = getSettings();
  return updateSettings({
    connections: { ...current.connections, [engine]: { ...current.connections[engine], ...patch } },
  });
}

export function onSettingsChange(fn: (s: Settings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function persist(): void {
  try {
    hostWindow.localStorage.setItem(STORE_KEY, JSON.stringify(cache));
  } catch (error) {
    notify('error', `设置保存失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 设置体积（诊断用）。 */
export function settingsSize(): number {
  try {
    return JSON.stringify(getSettings()).length;
  } catch {
    return 0;
  }
}
