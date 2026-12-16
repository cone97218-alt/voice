import { reactive } from 'vue';
import { attachAudioGain, createHostAudio } from '@/core/audio';
import type { CacheStats } from '@/core/cache';
import type { LedgerDay } from '@/core/ledger';
import type { QueueStats } from '@/core/queue';
import type { Settings } from '@/core/settings';
import { hostWindow } from '@/core/env';

/**
 * 界面状态：**只有界面关心的东西**放这里。
 * 真正的数据（设置 / 缓存 / 账本）在 core 里，这里只放"打开了吗、哪一页、在忙什么"。
 *
 * 导航是相册式（见 WORK.md §6.4）：
 * - 切换卡里的页面：配音 / 音色 / 音效 / 音频 / 引擎；
 * - 设置和用量是顶栏右侧图标打开的弹层（app.sheet），不占页面。
 */

export type PageId = 'dub' | 'voices' | 'sfx' | 'engines' | 'audio' | 'prompts';

/** 对外接口和旧版调用用的页签名 → 现在的页面。 */
export function normalizePage(tab?: string): PageId {
  switch (tab) {
    case 'dub':
    case 'roles':
      return 'dub';
    case 'voices':
      return 'voices';
    case 'sfx':
      return 'sfx';
    case 'audio':
    case 'library':
      return 'audio';
    case 'engines':
      return 'engines';
    case 'prompts':
    case 'prompt':
      return 'prompts';
    default:
      return 'dub';
  }
}

export const app = reactive({
  open: false,
  page: 'dub' as PageId,
  /** 切换卡（点顶栏小图标弹出的页面列表） */
  menuOpen: false,
  /** 顶栏右侧的弹层：'' = 没有 */
  sheet: '' as '' | 'settings' | 'usage',
  /** 底下有几个自绘选择器开着（Esc 先关它们，再关弹层/切换卡） */
  picker: 0,
  /** 明暗由宿主主题决定时用 'system' */
  mode: 'dark' as 'dark' | 'light',
  toast: '',
  toastKind: 'info' as 'info' | 'success' | 'warning' | 'error',
  busy: '' as string,
  cache: { count: 0, bytes: 0, limitBytes: 0 } as CacheStats,
  queue: { running: 0, waiting: 0, byEngine: {} } as QueueStats,
  ledger: [] as LedgerDay[],
  settings: null as Settings | null,
  /** 正在试听的 key / 正在播的缓存 key */
  playing: '',
  /**
   * 让「音色」页打开某一条的编辑器（收藏完立刻去补标签用）。
   * 跨页面的小信号：写完把面板切到音色页，Voices.vue 读到就展开那一行，然后清空。
   */
  voiceEdit: '',
});

/* ── 记住当前页面：下次打开还在上次那一页（WORK.md §6.4） ── */

const UI_KEY = 'st-voice:ui:v1';

export function rememberUi(): void {
  try {
    hostWindow.localStorage.setItem(UI_KEY, JSON.stringify({ page: app.page }));
  } catch {
    /* ignore */
  }
}

export function restoreUi(): void {
  try {
    const raw = hostWindow.localStorage.getItem(UI_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') app.page = normalizePage((data as { page?: string }).page);
  } catch {
    /* ignore */
  }
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function toast(kind: 'info' | 'success' | 'warning' | 'error', message: string, ms = 3600): void {
  app.toast = message;
  app.toastKind = kind;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    app.toast = '';
    toastTimer = null;
  }, ms);
}

/* ── 播放器：只有一条音轨，新的打断旧的 ───────────────────────────────── */

let current: HTMLAudioElement | null = null;
let currentRevoke: (() => void) | null = null;
let currentGainCleanup: (() => void) | null = null;

export function stopAudio(): void {
  if (currentGainCleanup) {
    try {
      currentGainCleanup();
    } catch {
      /* ignore */
    }
    currentGainCleanup = null;
  }
  if (current) {
    try {
      current.pause();
    } catch {
      /* ignore */
    }
    current = null;
  }
  if (currentRevoke) {
    currentRevoke();
    currentRevoke = null;
  }
  app.playing = '';
}

export async function playBlob(blob: Blob, id = 'preview', volume = 1): Promise<void> {
  stopAudio();
  const created = createHostAudio(blob);
  currentRevoke = created.revoke;
  const audio = created.audio;
  current = audio;
  const gainPipe = attachAudioGain(audio, volume);
  currentGainCleanup = gainPipe.cleanup;
  app.playing = id;
  audio.onended = () => {
    if (app.playing === id) stopAudio();
  };
  audio.onerror = () => {
    if (app.playing === id) stopAudio();
    toast('error', '这段音频浏览器解不开（格式不支持）');
  };
  try {
    await gainPipe.prepare();
    await audio.play();
  } catch (error) {
    stopAudio();
    throw error;
  }
}
