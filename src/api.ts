import { cacheClear, cacheList, cacheStats } from './core/cache';
import { BUILD, VERSION } from './core/build';
import { getSettings, onSettingsChange, updateSettings, type RoleRoute, type Settings } from './core/settings';
import { audition, cancel, findAltCached, synthesize, voiceStatus, type AltCachedAudio, type SynthOptions, type SynthResult } from './core/tts';
import { ledgerDays, ledgerTotal } from './core/ledger';
import { listEngines, registerEngine, getEngine, type EngineDef } from './engines';
import { playBlob, stopAudio, toast, app } from './state/app';
import {
  annotateNow,
  annotateRecent,
  cancelBatch,
  decorateNow,
  floorAudioInfo,
  playbackPhase,
  stopPlayback,
  storyQueue,
  togglePlayback,
  voicedFloors,
  type BatchProgress,
  type FloorAudioInfo,
} from './core/story';
import { chatSoundNames, generateSfx, missingSoundNames, sfxGenReason, type SfxGenOptions, type SfxGenResult } from './core/sfxGen';
import { listSounds } from './core/sounds';

/**
 * 对外接口：`window.STVoice`。
 *
 * 相册、正文配音、任何第三方脚本都只应该用这里的东西，不要去 import 内部模块 ——
 * 内部文件随时可能重排，这个对象的方法只会加不会改名。
 *
 * 快速用法：
 *   const v = window.STVoice;
 *   const { blob, fromCache } = await v.synthesize({ role: '柏宝', text: '今天也要加油。', emotion: '开心' });
 *   v.play(blob);
 */

export type VoiceEvent = 'ready' | 'synthesize' | 'settings' | 'open' | 'close';

export interface OpenOptions {
  /** 新页签名：dub / voices / sfx / audio / engines；也认旧名：roles / library / settings / usage */
  tab?: string;
}

export interface VoiceApi {
  apiVersion: 1;
  version: string;
  build: string;

  /** 打开面板（可指定落在哪一页） */
  open: (options?: OpenOptions) => void;
  close: () => void;
  toggle: (options?: OpenOptions) => void;
  isOpen: () => boolean;

  /** 合成一句话：走角色绑定、缓存、排队、密钥轮换、记账 */
  synthesize: (options: SynthOptions) => Promise<SynthResult>;
  /** 若当前音色未命中缓存，查找同句在其他音色下已有的缓存音频（给相册/正文做复用提示） */
  findAltCached: (options: { role?: string; text: string; emotion?: string; scopeId?: string }) => Promise<AltCachedAudio | null>;
  /** 试听：不落缓存、不记账、不排队 */
  audition: (options: SynthOptions) => Promise<Blob>;
  /** 这个角色现在能不能配音；不能的话原因在 missing 里 */
  voiceStatus: (role: string) => ReturnType<typeof voiceStatus>;
  /** 取消一条排队中/生成中的任务 */
  cancel: (key: string) => void;

  /** 播放 / 停止（单音轨：新的打断旧的） */
  play: (blob: Blob, id?: string) => Promise<void>;
  stop: () => void;

  roles: () => RoleRoute[];
  /** 新增或覆盖一条角色绑定（按 name 匹配） */
  setRole: (role: Partial<RoleRoute> & { name: string }) => void;
  removeRole: (name: string) => void;

  engines: {
    list: () => EngineDef<any>[];
    get: (id: string) => EngineDef<any> | null;
    /** 第三方注册自己的引擎，设置页会自动出现它的卡片 */
    register: (def: EngineDef<any>) => void;
  };

  settings: {
    get: () => Settings;
    update: (patch: Partial<Settings>) => Settings;
    onChange: (fn: (settings: Settings) => void) => () => void;
    exportJson: () => string;
    importJson: (text: string) => Settings;
  };

  cache: {
    stats(): Promise<{ count: number; bytes: number; limitBytes: number }>;
    list(): Promise<CacheListRow[]>;
    clear: () => Promise<void>;
  };

  ledger: {
    days(): ReturnType<typeof ledgerDays>;
    total(): ReturnType<typeof ledgerTotal>;
  };

  /** 快速查询整篇聊天里所有有配音/音效的楼层 mesid（目录脚本等第三方可直接调） */
  getVoicedFloors: () => number[];

  /** 正文配音：手动标注台词与音效（第三方脚本也能自己做一个「标注台词」按钮） */
  story: {
    /** 标这一楼；已经标过就直接返回 true，不花钱 */
    annotate: (mesid: number) => Promise<boolean>;
    /** 最近 N 楼（0 = 整篇）；force 先摘标记再重标 */
    annotateRecent: (count?: number, force?: boolean) => Promise<BatchProgress>;
    cancelBatch: () => void;
    /** 重跑一次注入，返回这次插进去的声波数 */
    decorate: () => number;
    /** 整楼念（台词 + 可选旁白）；再调一次就是暂停/继续 */
    play: (mesid: number) => void;
    /** 停掉整楼播放 */
    stop: () => void;
    /** 现在在播哪一楼、什么状态 */
    phase: (mesid?: number) => string;
    /** 这一楼能念的内容（台词 / 旁白切段），给第三方预览用 */
    queue: (mesid: number) => Array<{ role: string; text: string; kind: string }>;
    /** 整篇聊天里所有带配音/音效的楼层 mesid（含隐藏楼） */
    voicedFloors: () => number[];
    /** 单楼的配音/音效统计 */
    floorAudio: (mesid: number) => FloorAudioInfo;
  };

  /** 音效：现场生成 + 正文里用到但库里没有的名字 */
  sfx: {
    /** '' 表示能生成，否则是人话原因（没填密钥之类） */
    reason: () => string;
    generate: (options: SfxGenOptions) => Promise<SfxGenResult>;
    /** 正文里标过的音效名 */
    names: () => string[];
    /** 正文里标了但库里没有的 */
    missing: () => Promise<string[]>;
  };

  /** 事件：ready / synthesize / settings / open / close */
  on(event: VoiceEvent, fn: (payload: any) => void): () => void;
  /** 诊断信息（手机上开不了控制台时把它发出来） */
  diag(): Record<string, unknown>;
  dispose(): void;
}

export interface CacheListRow {
  key: string;
  size: number;
  at: number;
  meta: Record<string, string>;
}

type Listener = (payload: any) => void;
const listeners = new Map<VoiceEvent, Set<Listener>>();

function emit(event: VoiceEvent, payload?: unknown): void {
  for (const fn of listeners.get(event) || []) {
    try {
      fn(payload);
    } catch (error) {
      console.warn('[voice] listener error', event, error);
    }
  }
}

function on(event: VoiceEvent, fn: Listener): () => void {
  const set = listeners.get(event) || new Set<Listener>();
  set.add(fn);
  listeners.set(event, set);
  return () => set.delete(fn);
}

/**
 * 手机端布局出问题时，靠这堆数字判断到底是 iframe 本身比屏幕矮，还是面板算错了高度。
 * 三段都单独 try：任何一段跨域都不该让整个 diag 挂掉。
 */
function viewportInfo(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    out.innerWidth = window.innerWidth;
    out.innerHeight = window.innerHeight;
    out.dpr = window.devicePixelRatio;
    out.docClientHeight = document.documentElement.clientHeight;
    out.screen = `${window.screen.width}x${window.screen.height}`;
    out.visualViewport = window.visualViewport
      ? {
          width: Math.round(window.visualViewport.width),
          height: Math.round(window.visualViewport.height),
          scale: Number(window.visualViewport.scale.toFixed(3)),
        }
      : null;
  } catch (error) {
    out.selfError = String(error);
  }
  try {
    const frame = window.frameElement as HTMLElement | null;
    if (frame) {
      const rect = frame.getBoundingClientRect();
      out.frame = { w: Math.round(rect.width), h: Math.round(rect.height), style: frame.getAttribute('style') || '' };
    } else {
      out.frame = 'no frameElement（顶层窗口或跨域）';
    }
  } catch (error) {
    out.frameError = String(error);
  }
  try {
    out.parent = { innerWidth: window.parent.innerWidth, innerHeight: window.parent.innerHeight };
  } catch (error) {
    out.parentError = String(error);
  }
  return out;
}

export function createApi(openPanel: (options?: OpenOptions) => void, closePanel: () => void): VoiceApi {
  const api: VoiceApi = {
    apiVersion: 1,
    version: VERSION,
    build: BUILD,

    open: (options) => openPanel(options),
    close: () => closePanel(),
    toggle: (options) => (app.open ? closePanel() : openPanel(options)),
    isOpen: () => app.open,

    synthesize: async (options) => {
      const result = await synthesize(options);
      emit('synthesize', { ...result, blob: undefined, options: { ...options, signal: undefined } });
      return result;
    },
    findAltCached: (options) => findAltCached(options),
    audition: (options) => audition(options),
    voiceStatus: (role) => voiceStatus(role),
    cancel: (key) => cancel(key),

    play: (blob, id) => playBlob(blob, id),
    stop: () => stopAudio(),

    roles: () => getSettings().roles.map((role) => ({ ...role })),
    setRole: (role) => {
      const current = getSettings().roles;
      const scope = role.scope || 'global';
      const existing =
        (role.id ? current.find((item) => item.id === role.id) : null) ||
        current.find((item) => item.name === role.name && item.scope === scope) ||
        current.find((item) => item.name === role.name);
      const next: RoleRoute = {
        id: existing?.id || `role_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: role.name,
        alias: role.alias ?? existing?.alias ?? '',
        // 第三方写进来的记录默认落在全局档（和以前的"按名字到处找"行为一致）
        scope: role.scope || existing?.scope || 'global',
        cardId: role.cardId ?? existing?.cardId ?? '',
        chatId: role.chatId ?? existing?.chatId ?? '',
        engine: role.engine || existing?.engine || 'fish',
        model: role.model ?? existing?.model ?? '',
        voice: role.voice ?? existing?.voice ?? '',
        language: role.language ?? existing?.language ?? getSettings().general.defaultLanguage,
        volume: role.volume ?? existing?.volume ?? 1,
        speed: role.speed ?? existing?.speed ?? 1,
        testLine: role.testLine ?? existing?.testLine ?? '',
        testEmotion: role.testEmotion ?? existing?.testEmotion ?? '',
        useTestLine: role.useTestLine ?? existing?.useTestLine === true,
        needsVoice: role.needsVoice ?? existing?.needsVoice,
        autoVoice: role.autoVoice ?? existing?.autoVoice,
        autoReason: role.autoReason ?? existing?.autoReason,
      };
      updateSettings({
        roles: existing ? current.map((item) => (item.id === existing.id ? next : item)) : [...current, next],
      });
    },
    removeRole: (name) => updateSettings({ roles: getSettings().roles.filter((role) => role.name !== name) }),

    engines: {
      list: () => listEngines(),
      get: (id) => getEngine(id),
      register: (def) => registerEngine(def),
    },

    settings: {
      get: () => getSettings(),
      update: (patch) => updateSettings(patch),
      onChange: (fn) => onSettingsChange(fn),
      exportJson: () => JSON.stringify(getSettings(), null, 2),
      importJson: (text) => {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || !parsed.general) throw new Error('这不是 voice 的设置');
        return updateSettings(parsed);
      },
    },

    cache: {
      stats: () => cacheStats(),
      list: async () => (await cacheList()).map((row) => ({ key: row.key, size: row.size, at: row.at, meta: row.meta as unknown as Record<string, string> })),
      clear: () => cacheClear(),
    },

    ledger: {
      days: () => ledgerDays(),
      total: () => ledgerTotal(),
    },

    getVoicedFloors: () => voicedFloors(),

    story: {
      annotate: (mesid) => annotateNow(mesid),
      annotateRecent: (count = 0, force = false) => annotateRecent(count, undefined, force),
      cancelBatch: () => cancelBatch(),
      decorate: () => decorateNow(),
      play: (mesid) => togglePlayback(mesid),
      stop: () => stopPlayback(false),
      phase: (mesid) => playbackPhase(mesid),
      queue: (mesid) => storyQueue(mesid).map((item) => ({ role: item.role, text: item.text, kind: item.kind })),
      voicedFloors: () => voicedFloors(),
      floorAudio: (mesid) => floorAudioInfo(mesid),
    },

    sfx: {
      reason: () => sfxGenReason(),
      generate: (options) => generateSfx(options),
      names: () => chatSoundNames(),
      missing: async () => missingSoundNames((await listSounds()).map((row) => row.name)),
    },

    on,

    diag: () => ({
      version: VERSION,
      build: BUILD,
      engines: listEngines().map((def) => ({ id: def.id, name: def.name, models: def.models.length })),
      roles: getSettings().roles.length,
      keys: Object.fromEntries(Object.entries(getSettings().connections).map(([id, conn]) => [id, Array.isArray((conn as any).keys) ? (conn as any).keys.length : 0])),
      open: app.open,
      queue: app.queue,
      cache: app.cache,
      viewport: viewportInfo(),
    }),

    dispose: () => {
      stopAudio();
      listeners.clear();
    },
  };
  return api;
}

export function notifyReady(): void {
  emit('ready', { version: VERSION, build: BUILD });
}

export function notifyOpen(opened: boolean): void {
  emit(opened ? 'open' : 'close', undefined);
}

export function emitSettings(settings: Settings): void {
  emit('settings', settings);
}

export { toast };
