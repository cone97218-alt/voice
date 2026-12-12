import { BUILD, VERSION } from './build';
import { hostWindow, notify } from './env';
import { getSettings, updateSettings } from './settings';

/**
 * 热更新（设置 → 数据 里的「检查更新 / 现在更新」）。
 *
 * 我们的脚本是"loader 指向 GitHub 上的一个 js"，所以更新只要三步：
 * 1. 拉 `dist/version.json` 比 `buildHash`；
 * 2. 有新的就拉 `dist/st-voice.js` 的文本；
 * 3. 先执行上一份实例的 dispose（`window.__ST_VOICE_DISPOSE__`），再 `new Function(code)()` 跑新的。
 *
 * 为什么用 `new Function` 而不是 `<script src>`：脚本被酒馆助手以全局脚本方式执行，
 * 用 `<script>` 会再插一个标签、而且拿不到"先卸后装"的时序；`new Function` 在当前全局里跑，
 * 新 bundle 自己会接上 `window.STVoice` / `__ST_VOICE_DISPOSE__`。
 * 某些宿主有 CSP 会拦 `new Function`——那时会明确报错，用户可以手动重新载入脚本。
 */

const RAW = 'https://raw.githubusercontent.com/cone97218-alt/voice/main';
export const VERSION_URL = `${RAW}/dist/version.json`;
export const BUNDLE_URL = `${RAW}/dist/st-voice.js`;

export interface UpdateInfo {
  current: string;
  latest: string;
  build: string;
  /** true = 服务器上的比本地新 */
  newer: boolean;
  at?: string;
}

function bust(url: string): string {
  return `${url}?t=${Date.now()}`;
}

/** 只看版本，不下载整包 */
export async function checkUpdate(): Promise<UpdateInfo> {
  let response: Response;
  try {
    response = await fetch(bust(VERSION_URL), { cache: 'no-store' });
  } catch {
    throw new Error('连不上 GitHub：检查网络，或者酒馆是不是禁止了外网请求');
  }
  if (!response.ok) throw new Error(`拉版本文件失败：${response.status}`);
  const data = (await response.json()) as { version?: string; buildHash?: string; builtAt?: string };
  const latest = String(data.version || '');
  const build = String(data.buildHash || '');
  return {
    current: VERSION,
    latest,
    build,
    newer: !!build && build !== BUILD,
    at: data.builtAt ? String(data.builtAt) : undefined,
  };
}

/** 真的换掉当前这份：先卸旧的，再跑新的 */
export async function applyUpdate(): Promise<UpdateInfo> {
  const info = await checkUpdate();
  if (!info.newer) return info;
  let response: Response;
  try {
    response = await fetch(bust(BUNDLE_URL), { cache: 'no-store' });
  } catch {
    throw new Error('连不上 GitHub：更新包没下下来');
  }
  if (!response.ok) throw new Error(`下载更新包失败：${response.status}`);
  const code = await response.text();
  if (!code.includes('[voice]') || code.length < 20000) throw new Error('下载到的不是 voice 的脚本（内容不对），已取消');

  // 先卸掉旧实例：否则会留下两个面板、两个 observer、两套按钮
  try {
    const dispose = (hostWindow as any).__ST_VOICE_DISPOSE__;
    if (typeof dispose === 'function') dispose();
  } catch (error) {
    console.warn('[voice] 卸载旧实例失败，仍然继续更新', error);
  }

  try {
    // eslint-disable-next-line no-new-func
    const run = new Function(code) as () => void;
    run();
  } catch (error) {
    throw new Error(`热更新失败：${error instanceof Error ? error.message : String(error)}。请刷新页面或重新载入脚本`);
  }
  return info;
}

/**
 * 启动时自动检查（设置里的「自动检查更新」开关）。
 * 有新版本只提示，不自动替换——换代码这种事实在不宜悄悄做。
 */
export async function autoCheckOnStart(): Promise<void> {
  if (getSettings().general.autoUpdate !== true) return;
  try {
    const info = await checkUpdate();
    if (info.newer) notify('info', `voice 有新版本 ${info.latest}，可在「设置 → 数据」里更新`);
  } catch {
    /* 网络不通就算了，别打扰用户 */
  }
}

/** 记一笔"上次检查"的时间，界面上显示用 */
export function rememberCheck(): void {
  updateSettings({ general: { ...getSettings().general, lastUpdateCheck: Date.now() } });
}
