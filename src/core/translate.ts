/**
 * 一键翻译（WORK.md §6.6.4）：把中文台词翻成角色说的语言。
 *
 * 用户 2026-12-12 定：**用浏览器/公共翻译接口，不用 AI 模型**——就一句话，别烧 token。
 * 这里走 Google 的公开 gtx 端点（免费、不要密钥、返回 JSON），
 * 走 core/http.ts 的 request()，所以网页直连被 CORS 挡时还有酒馆 `/proxy/` 兜底。
 *
 * 注意：它是个"尽力而为"的功能。端点挂掉 / 被墙 / 语言不支持时会抛错，
 * 调用方要把人话错误显示出来，而不是静默失败。
 */

import { request } from './http';

const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';

/** 目标语言代码归一：接口要 ISO-639-1，中文的 `zh` 要显式给 `zh-CN` 才稳。 */
function normalizeTarget(language: string): string {
  const code = String(language || '').trim().toLowerCase();
  if (!code) return 'zh-CN';
  if (code === 'zh' || code === 'zh-cn' || code === 'zh-hans') return 'zh-CN';
  if (code === 'zh-tw' || code === 'zh-hk' || code === 'zh-hant' || code === 'yue') return 'zh-TW';
  return code.split(/[-_]/)[0];
}

/** 翻译一段文本；返回译文（失败抛 Error，message 是人话）。 */
export async function translateText(text: string, targetLanguage: string): Promise<string> {
  const source = String(text || '').trim();
  if (!source) throw new Error('没有要翻译的文字');
  const target = normalizeTarget(targetLanguage);
  const url = `${ENDPOINT}?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(source)}`;
  const response = await request(url, { method: 'GET' });
  if (!response.ok) throw new Error(`翻译接口返回 ${response.status}，过一会儿再试`);
  let data: any;
  try {
    data = await response.json();
  } catch {
    throw new Error('翻译接口返回的不是 JSON，可能被中转改写了');
  }
  // 返回形如 [[["译文","原文",null,null,...], ...], null, "en"]
  const segments = Array.isArray(data?.[0]) ? data[0] : [];
  const out = segments
    .map((segment: any) => (Array.isArray(segment) ? String(segment[0] || '') : ''))
    .join('')
    .trim();
  if (!out) throw new Error('翻译接口没有给出译文');
  return out;
}
