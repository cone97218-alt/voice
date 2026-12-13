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

const REPO = 'cone97218-alt/voice';
const RAW = `https://raw.githubusercontent.com/${REPO}/main`;
export const VERSION_URL = `${RAW}/dist/version.json`;
export const BUNDLE_URL = `${RAW}/dist/st-voice.js`;

const JSDELIVR_HOSTS = [
  'https://fastly.jsdelivr.net',
  'https://gcore.jsdelivr.net',
  'https://testingcf.jsdelivr.net',
  'https://cdn.jsdelivr.net',
];

export interface UpdateInfo {
  current: string;
  latest: string;
  build: string;
  /** true = 服务器上的比本地新 */
  newer: boolean;
  at?: string;
  /** 本次解析到的最新 commit SHA（给多节点精确拉取用） */
  sha?: string;
}

function bust(url: string): string {
  return `${url}?t=${Date.now()}`;
}

function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('请求超时')), timeoutMs);
    fetch(url, { cache: 'no-store' })
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/** 兼容旧 WebView 的竞速（替代 Promise.any） */
function firstFulfilled<T>(promises: Promise<T>[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let pending = promises.length;
    if (!pending) {
      reject(new Error('没有可用的更新节点'));
      return;
    }
    let lastError: unknown;
    for (const p of promises) {
      p.then(resolve, (err) => {
        lastError = err;
        pending -= 1;
        if (pending === 0) reject(lastError || new Error('所有节点都失败了'));
      });
    }
  });
}

/** 先向 GitHub Commits API 拿最新精确 SHA（4s 超时，拿不到退回 raw） */
async function latestCommitSha(): Promise<string> {
  try {
    const res = await fetchWithTimeout(`https://api.github.com/repos/${REPO}/commits/main`, 4000);
    if (!res.ok) return '';
    const data = (await res.json()) as { sha?: string };
    return typeof data?.sha === 'string' && /^[0-9a-f]{7,40}$/i.test(data.sha) ? data.sha : '';
  } catch {
    return '';
  }
}

/** 按精确 SHA 多节点并发竞速（绝不用 @main 竞速，防 jsDelivr 旧缓存）；无 SHA 时直连 raw */
async function fetchRepoText(relPath: string, sha: string, timeoutMs: number): Promise<string> {
  const urls = sha
    ? [
        ...JSDELIVR_HOSTS.map((host) => `${host}/gh/${REPO}@${sha}/${relPath}`),
        `https://raw.githubusercontent.com/${REPO}/${sha}/${relPath}`,
      ]
    : [bust(`${RAW}/${relPath}`)];
  return firstFulfilled(
    urls.map(async (url) => {
      const res = await fetchWithTimeout(url, timeoutMs);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    }),
  );
}

/** 只看版本，不下载整包 */
export async function checkUpdate(): Promise<UpdateInfo> {
  const sha = await latestCommitSha();
  let raw: string;
  try {
    raw = await fetchRepoText('dist/version.json', sha, 9000);
  } catch {
    throw new Error('连不上 GitHub：检查网络，或者酒馆是不是禁止了外网请求');
  }
  const data = JSON.parse(raw) as { version?: string; buildHash?: string; builtAt?: string };
  const latest = String(data.version || '');
  const build = String(data.buildHash || '');
  return {
    current: VERSION,
    latest,
    build,
    newer: !!build && build !== BUILD,
    at: data.builtAt ? String(data.builtAt) : undefined,
    sha,
  };
}

/** 真的换掉当前这份：先编译校验，再卸旧的并跑新的 */
export async function applyUpdate(): Promise<UpdateInfo> {
  const info = await checkUpdate();
  if (!info.newer) return info;
  let code: string;
  try {
    code = await fetchRepoText('dist/st-voice.js', info.sha || '', 25000);
  } catch {
    throw new Error('连不上 GitHub / CDN：更新包没下下来');
  }
  if (!code.includes('[voice]') || code.length < 20000) throw new Error('下载到的不是 voice 的脚本（内容不对），已取消');

  // 先编译再卸载旧实例：若 CSP 拦了 new Function 或代码有语法错，旧面板仍完好
  let run: () => void;
  try {
    // eslint-disable-next-line no-new-func
    run = new Function(code) as () => void;
  } catch (error) {
    throw new Error(`热更新脚本无法编译：${error instanceof Error ? error.message : String(error)}。请刷新页面或重新载入脚本`);
  }

  const wasOpen = Boolean((hostWindow as any).STVoice?.isOpen?.());

  // 先卸掉旧实例：否则会留下两个面板、两个 observer、两套按钮
  try {
    const dispose = (hostWindow as any).__ST_VOICE_DISPOSE__;
    if (typeof dispose === 'function') dispose();
  } catch (error) {
    console.warn('[voice] 卸载旧实例失败，仍然继续更新', error);
  }

  try {
    run();
  } catch (error) {
    const msg = `热更新失败：${error instanceof Error ? error.message : String(error)}。请刷新页面或重新载入脚本`;
    notify('error', msg);
    throw new Error(msg);
  }
  if (wasOpen) {
    try {
      (hostWindow as any).__ST_VOICE_OPEN__?.({ tab: 'settings' });
    } catch {
      /* ignore */
    }
  }
  notify('success', `voice 已更新到 ${info.latest}`);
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
