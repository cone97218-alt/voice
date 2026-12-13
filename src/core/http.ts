import { hostWindow, requestHeaders } from './env';
import { getSettings } from './settings';

/**
 * 网络层：超时、外部中止、酒馆转发兜底。
 *
 * 为什么要单独一层：
 * - 浏览器直连第三方语音服务会被 CORS 挡，酒馆的 `/proxy/<完整地址>` 能转发，但**不是所有酒馆都有**
 *   （TauriTavern 这类 App 版就没有），所以只能"失败后再试"，不能默认走。
 * - 语音请求普遍很慢（10–60 秒），必须能超时、能被用户取消，否则界面会一直转圈。
 */

export class HttpError extends Error {
  status: number;
  body: string;
  constructor(message: string, status: number, body = '') {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 直连失败后是否尝试酒馆转发 */
  proxy?: boolean;
}

/** 把外部 signal 和超时合成一个（按运行上下文选用对应的 AbortController，避免跨 iframe AbortSignal 报错）。 */
function linkedSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  Ctor: typeof AbortController = AbortController,
): { signal: AbortSignal; done: () => void } {
  const controller = new Ctor();
  const timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), timeoutMs);
  const onAbort = (): void => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

function proxyUrl(url: string): string {
  // 酒馆的转发地址就是 /proxy/ + 完整目标地址
  const path = `/proxy/${url}`;
  try {
    return new URL(path, hostWindow.location.href).href;
  } catch {
    return path;
  }
}

function isProxyTarget(target: string): boolean {
  if (/^\/proxy\//.test(target)) return true;
  try {
    const u = new URL(target, hostWindow.location.href);
    return u.origin === hostWindow.location.origin && u.pathname.startsWith('/proxy/');
  } catch {
    return false;
  }
}

export async function request(url: string, options: RequestOptions = {}): Promise<Response> {
  const general = getSettings().general;
  const timeoutMs = options.timeoutMs ?? general.timeoutMs;
  const method = (options.method || 'GET').toUpperCase();

  const attempt = async (target: string): Promise<Response> => {
    const viaProxy = isProxyTarget(target);
    const headers: Record<string, string> = {};
    if (viaProxy) {
      // 只有同源酒馆 /proxy/ 才附带酒馆头（含 X-CSRF-Token）；绝不发给第三方上游
      for (const [k, v] of Object.entries(requestHeaders())) {
        if (method === 'GET' && !options.body && k.toLowerCase() === 'content-type') continue;
        headers[k] = v;
      }
    }
    if (options.headers) Object.assign(headers, options.headers);

    const useHost = viaProxy && typeof hostWindow.fetch === 'function';
    const Ctor = (useHost && (hostWindow as any).AbortController) || AbortController;
    const link = linkedSignal(options.signal, timeoutMs, Ctor);
    try {
      const fetchFn = useHost ? hostWindow.fetch.bind(hostWindow) : fetch;
      return await fetchFn(target, {
        method,
        headers,
        body: options.body,
        credentials: viaProxy ? 'same-origin' : 'omit',
        signal: link.signal,
      });
    } finally {
      link.done();
    }
  };

  try {
    return await attempt(url);
  } catch (error) {
    const isAbort = error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError');
    if (isAbort) throw error;
    const allowProxy = options.proxy ?? general.proxyFallback;
    if (!allowProxy || isProxyTarget(url)) throw error;
    // 直连失败（多半是 CORS / 网络）：退到酒馆转发再试一次。
    try {
      return await attempt(proxyUrl(url));
    } catch (second) {
      let hostLabel = url;
      try {
        hostLabel = new URL(url).host;
      } catch {
        /* ignore */
      }
      const wrapped = new Error(
        `连不上 ${hostLabel}：直连和酒馆转发都没成功。` +
          `服务要允许网页跨域（CORS）；如果酒馆是 App 版（没有转发功能），只能自己搭一个允许跨域的中转。`,
      ) as Error & { cause?: unknown };
      wrapped.cause = second;
      throw wrapped;
    }
  }
}

/** 读 JSON 并带上错误体，方便把服务端的原话转给用户。 */
export async function readJson(response: Response): Promise<any> {
  const text = await response.text();
  if (!response.ok) throw new HttpError(httpReason(response.status), response.status, text.slice(0, 600));
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError('服务返回的不是 JSON', response.status, text.slice(0, 600));
  }
}

export async function readBytes(response: Response): Promise<Uint8Array> {
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new HttpError(httpReason(response.status), response.status, text.slice(0, 600));
  }
  const buffer = await response.arrayBuffer();
  if (!buffer.byteLength) throw new Error('语音接口没有返回音频');
  return new Uint8Array(buffer);
}

/** 常见状态码的人话（各家通用）。 */
export function httpReason(status: number): string {
  switch (status) {
    case 400:
      return '请求里有服务不接受的内容';
    case 401:
      return '密钥没有通过验证。请回官网重新复制密钥，粘贴后点「保存」';
    case 402:
      return '额度不足，或需要付费档';
    case 403:
      return '这个账户没有权限';
    case 404:
      return '找不到这个音色或模型';
    case 413:
      return '请求太大（多半是参考音频）';
    case 422:
      return '请求里有服务不接受的内容';
    case 429:
      return '请求太频繁或额度不足，稍后再试';
    default:
      return `服务返回 ${status}`;
  }
}
