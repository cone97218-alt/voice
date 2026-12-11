import { createApp } from 'vue';
import App from './ui/App.vue';
import './styles/main.css';
import { BUILD, VERSION } from './core/build';
import { hostDocument, hostWindow } from './core/env';
import { getSettings, onSettingsChange } from './core/settings';
import { bootstrapEngines } from './engines';
import { app } from './state/app';
import { createApi, emitSettings, notifyOpen, notifyReady, type OpenOptions, type VoiceApi } from './api';

/**
 * 入口。酒馆助手把整份 bundle 当全局脚本执行，这里做四件事：
 * 1. 注册引擎、读设置；
 * 2. 在宿主页面上挂一个容器，把 Vue 面板挂进去；
 * 3. 把 window.STBaiBaiVoice 交给外面；
 * 4. 在酒馆的「扩展」菜单里放一个入口。
 *
 * 热更新或切聊天时酒馆助手可能重新执行这份脚本：同一个 build 已经活着就直接复用，
 * 不同 build 先把旧实例清干净再挂新的（否则会留下两个面板、两个菜单项）。
 */

declare global {
  interface Window {
    STBaiBaiVoice?: VoiceApi;
  }
}

const RT_KEY = '__ST_BAI_BAI_VOICE_DISPOSE__';
const ROOT_ID = 'st-baibai-voice-root';
const MENU_ID = 'st-baibai-voice-menu-entry';

interface Runtime {
  dispose: () => void;
}

function openPanel(options?: OpenOptions): void {
  if (options?.tab) app.tab = options.tab;
  app.open = true;
  notifyOpen(true);
}

function closePanel(): void {
  app.open = false;
  notifyOpen(false);
}

function mount(): Runtime {
  const existing = (hostWindow as any).STBaiBaiVoice as { build?: string } | undefined;
  if (existing && existing.build === BUILD && hostDocument.getElementById(ROOT_ID)) {
    return { dispose: () => {} };
  }

  const previous = (hostWindow as any)[RT_KEY] as (() => void) | undefined;
  if (typeof previous === 'function') {
    try {
      previous();
    } catch (error) {
      console.warn('[voice] 旧实例清理失败', error);
    }
  }

  const container = hostDocument.createElement('div');
  container.id = ROOT_ID;
  container.style.cssText = 'position:fixed;inset:0;z-index:100000;pointer-events:none;';
  hostDocument.body.appendChild(container);

  const app_ = createApp(App);
  app_.mount(container);

  const api = createApi(openPanel, closePanel);
  (hostWindow as any).STBaiBaiVoice = api;
  (hostWindow as any).__ST_BAI_BAI_VOICE_OPEN__ = openPanel;

  const disposers: Array<() => void> = [];
  let disposed = false;

  // 设置一变就通知第三方（它们可能自己在相册里画角色音色）
  disposers.push(
    onSettingsChange((settings) => {
      emitSettings(settings);
    }),
  );

  // —— 扩展菜单入口 ——
  let menuTimer: ReturnType<typeof setInterval> | null = null;

  function removeMenu(): void {
    const el = hostDocument.getElementById(MENU_ID);
    if (!el) return;
    const wrap = el.closest('.extension_container');
    (wrap || el).remove();
  }

  function insertMenu(): boolean {
    const menu = hostDocument.getElementById('extensionsMenu');
    if (!menu) return false;
    if (hostDocument.getElementById(MENU_ID)) return true;
    // 照抄酒馆原生扩展入口的结构（extension_container > list-group-item），否则字号会小一圈
    const wrap = hostDocument.createElement('div');
    wrap.className = 'extension_container interactable';
    wrap.tabIndex = 0;
    wrap.innerHTML = `
      <a id="${MENU_ID}" class="list-group-item" href="#" title="voice 语音端">
        <i class="fa-solid fa-volume-high extensionsMenuExtensionButton"></i>
        <span>语音</span>
      </a>
    `;
    wrap.querySelector('a')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openPanel();
      try {
        const menuEl = hostDocument.getElementById('extensionsMenu');
        if (menuEl) menuEl.style.display = 'none';
      } catch {
        /* ignore */
      }
    });
    menu.appendChild(wrap);
    return true;
  }

  // 酒馆会在切聊天时重建扩展菜单：周期检查比常驻 MutationObserver 便宜
  menuTimer = setInterval(() => {
    if (!hostDocument.getElementById(MENU_ID)) insertMenu();
  }, 6000);
  insertMenu();

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    try {
      app_.unmount();
    } catch {
      /* ignore */
    }
    container.remove();
    removeMenu();
    if (menuTimer) clearInterval(menuTimer);
    menuTimer = null;
    for (const fn of disposers) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    api.dispose();
    if ((hostWindow as any).STBaiBaiVoice === api) delete (hostWindow as any).STBaiBaiVoice;
    if ((hostWindow as any)[RT_KEY] === dispose) delete (hostWindow as any)[RT_KEY];
  }

  (hostWindow as any)[RT_KEY] = dispose;
  const onPageHide = (): void => dispose();
  hostWindow.addEventListener('pagehide', onPageHide, { once: true });
  disposers.push(() => hostWindow.removeEventListener('pagehide', onPageHide));

  try {
    hostWindow.dispatchEvent(new CustomEvent('st-baibai-voice:ready', { detail: { version: VERSION, build: BUILD } }));
  } catch {
    /* ignore */
  }
  notifyReady();

  console.log(`%c[voice]%c v${VERSION} · build ${BUILD}`, 'color:#ff9d7a;font-weight:600', 'color:#888');
  return { dispose };
}

bootstrapEngines();
getSettings();
mount();
