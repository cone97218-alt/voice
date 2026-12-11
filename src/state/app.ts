import { reactive } from 'vue';
import type { CacheStats } from '@/core/cache';
import type { LedgerDay } from '@/core/ledger';
import type { QueueStats } from '@/core/queue';
import type { Settings } from '@/core/settings';

/**
 * 界面状态：**只有界面关心的东西**放这里。
 * 真正的数据（设置 / 缓存 / 账本）在 core 里，这里只放"打开了吗、哪个页签、在忙什么"。
 *
 * 加新页签：`tab` 的联合类型加一项，App.vue 的 TABS 里加一项，views/ 里加一个组件。
 */

export type TabId = 'engines' | 'roles' | 'library' | 'settings';

export const app = reactive({
  open: false,
  tab: 'engines' as TabId,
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
});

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
let currentUrl = '';

export function stopAudio(): void {
  if (current) {
    try {
      current.pause();
    } catch {
      /* ignore */
    }
    current = null;
  }
  if (currentUrl) {
    try {
      URL.revokeObjectURL(currentUrl);
    } catch {
      /* ignore */
    }
    currentUrl = '';
  }
  app.playing = '';
}

export async function playBlob(blob: Blob, id = 'preview'): Promise<void> {
  stopAudio();
  const url = URL.createObjectURL(blob);
  currentUrl = url;
  const audio = new Audio(url);
  current = audio;
  app.playing = id;
  audio.onended = () => {
    if (app.playing === id) stopAudio();
  };
  audio.onerror = () => {
    if (app.playing === id) stopAudio();
    toast('error', '这段音频浏览器解不开（格式不支持）');
  };
  try {
    await audio.play();
  } catch (error) {
    stopAudio();
    throw error;
  }
}
