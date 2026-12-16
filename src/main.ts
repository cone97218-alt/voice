import { createApp } from 'vue';
import App from './ui/App.vue';
import './styles/main.css';
import { BUILD, VERSION } from './core/build';
import { hostDocument, hostWindow } from './core/env';
import { getSettings, onSettingsChange } from './core/settings';
import { bootstrapEngines } from './engines';
import { app, normalizePage, restoreUi } from './state/app';
import { applyWaveVars, removeCustomCss } from './state/theme';
import { createApi, emitSettings, notifyOpen, notifyReady, type OpenOptions, type VoiceApi } from './api';
import { attachStory, detachStory, refreshStory } from './core/story';
import { registerVoiceStApiConsumer } from './core/model';
import { attachOutgoing, detachOutgoing, stripChat } from './core/outgoing';
import { autoCheckOnStart } from './core/update';

/**
 * 入口。酒馆助手把整份 bundle 当全局脚本执行，这里做四件事：
 * 1. 注册引擎、读设置；
 * 2. 在宿主页面上挂一个容器，把 Vue 面板挂进去；
 * 3. 把 window.STVoice 交给外面；
 * 4. 在酒馆的「扩展」菜单里放一个入口。
 *
 * 热更新或切聊天时酒馆助手可能重新执行这份脚本：同一个 build 已经活着就直接复用，
 * 不同 build 先把旧实例清干净再挂新的（否则会留下两个面板、两个菜单项）。
 */

declare global {
  interface Window {
    STVoice?: VoiceApi;
  }
}

const RT_KEY = '__ST_VOICE_DISPOSE__';
const ROOT_ID = 'st-voice-root';
const MENU_ID = 'st-voice-menu-entry';

interface Runtime {
  dispose: () => void;
}

function openPanel(options?: OpenOptions): void {
  if (options?.tab) {
    // 设置和用量是顶栏弹层，不是切换卡里的页面
    if (options.tab === 'settings') app.sheet = 'settings';
    else if (options.tab === 'usage') app.sheet = 'usage';
    else app.page = normalizePage(options.tab);
  }
  app.open = true;
  notifyOpen(true);
}

function closePanel(): void {
  app.open = false;
  notifyOpen(false);
}

function mount(): Runtime {
  const existing = (hostWindow as any).STVoice as { build?: string } | undefined;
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
  (hostWindow as any).STVoice = api;
  (hostWindow as any).__ST_VOICE_OPEN__ = openPanel;

  const disposers: Array<() => void> = [];
  disposers.push(registerVoiceStApiConsumer());
  let disposed = false;

  applyWaveVars(getSettings().general);
  // 监听酒馆切换主题/皮肤：自动刷新「跟随酒馆主题」的声波颜色
  try {
    const MO = hostWindow.MutationObserver || MutationObserver;
    const themeObs = new MO(() => {
      if (getSettings().general.waveThemeColor !== false) applyWaveVars(getSettings().general);
    });
    themeObs.observe(hostDocument.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    if (hostDocument.body) themeObs.observe(hostDocument.body, { attributes: true, attributeFilter: ['class', 'style'] });
    disposers.push(() => themeObs.disconnect());
  } catch {
    /* ignore */
  }
  // 设置一变就通知第三方（它们可能自己在相册里画角色音色）
  disposers.push(
    onSettingsChange((settings) => {
      emitSettings(settings);
      applyWaveVars(settings.general);
      // 正文配音的开关 / 格式变了：立刻按新状态重刷聊天里的声波
      refreshStory();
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
    menu.appendChild(wrap);
    return true;
  }

  /**
   * 点击走**事件委托**，不挂在元素上。
   * 热更新之后旧实例的入口可能没删干净（酒馆会重建 #extensionsMenu），
   * 那种残留元素上的旧监听指向的是已经 unmount 的 Vue 实例——点了没反应。
   * 委托到 document 上，不管点到的是哪一份入口，召出的都是当前这个面板。
   */
  function onMenuClick(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    if (!target.closest(`#${MENU_ID}`)) return;
    event.preventDefault();
    event.stopPropagation();
    openPanel();
    try {
      const menuEl = hostDocument.getElementById('extensionsMenu');
      if (menuEl) menuEl.style.display = 'none';
    } catch {
      /* ignore */
    }
  }
  hostDocument.addEventListener('click', onMenuClick, true);
  disposers.push(() => hostDocument.removeEventListener('click', onMenuClick, true));

  // 酒馆会在切聊天时重建扩展菜单：周期检查比常驻 MutationObserver 便宜。
  // 头几秒密一点——扩展菜单常常比脚本晚挂上去，等 6 秒用户早以为坏了。
  let ticks = 0;
  menuTimer = setInterval(() => {
    ticks += 1;
    if (!hostDocument.getElementById(MENU_ID)) insertMenu();
    if (ticks === 20 && menuTimer) {
      clearInterval(menuTimer);
      menuTimer = setInterval(() => {
        if (!hostDocument.getElementById(MENU_ID)) insertMenu();
      }, 6000);
    }
  }, 400);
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
    detachStory();
    detachOutgoing();
    removeCustomCss();
    api.dispose();
    if ((hostWindow as any).STVoice === api) delete (hostWindow as any).STVoice;
    if ((hostWindow as any)[RT_KEY] === dispose) delete (hostWindow as any)[RT_KEY];
  }

  (hostWindow as any)[RT_KEY] = dispose;
  const onPageHide = (): void => dispose();
  hostWindow.addEventListener('pagehide', onPageHide, { once: true });
  disposers.push(() => hostWindow.removeEventListener('pagehide', onPageHide));

  try {
    hostWindow.dispatchEvent(new CustomEvent('st-voice:ready', { detail: { version: VERSION, build: BUILD } }));
  } catch {
    /* ignore */
  }
  notifyReady();

  // 正文配音与发送前清理只在真正挂载新实例时绑定，避免同 build 复用时重复挂载无法清理
  attachStory();
  attachOutgoing();
  void autoCheckOnStart();

  console.log(`%c[voice]%c v${VERSION} · build ${BUILD}`, 'color:#ff9d7a;font-weight:600', 'color:#888');
  return { dispose };
}

bootstrapEngines();
getSettings();
restoreUi();
mount();
/**
 * 酒馆的 manifest 式生成拦截器（`generate_interceptor`）要找的是全局函数。
 * 我们是以全局脚本加载的，正常情况下用不到；但有的整合版会统一转发，
 * 留一个同名入口不吃亏：有就调，没有也不影响。
 */
(hostWindow as any).voiceGenerateInterceptor = async (chat: any): Promise<void> => {
  try {
    if (Array.isArray(chat)) stripChat(chat);
  } catch (error) {
    console.warn('[voice] 生成拦截器出错', error);
  }
};
