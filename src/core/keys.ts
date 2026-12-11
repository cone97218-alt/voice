/**
 * 密钥：清洗 + 校验 + 多密钥池。
 *
 * 从网页/聊天软件复制来的密钥常带看不见的字符（零宽空格、换行）、中文输入法的全角字母、
 * 引号，或者 "Bearer " 前缀。服务端会直接回 401，而用户以为是密钥错了。
 * 这里在「保存」和「读取」两端都洗一遍 —— 这是小手机踩过的坑，直接沿用。
 */

const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

export function cleanKey(value: unknown): string {
  let key = String(value ?? '').normalize('NFKC').replace(INVISIBLE, '');
  key = key.trim().replace(/^bearer\s+/i, '').replace(/\s+/g, '');
  key = key.replace(/^["'`“”‘’「」]+|["'`“”‘’「」]+$/g, '');
  return key;
}

export function checkKey(key: string): string {
  if (key.length > 4096) throw new Error('密钥格式无效');
  if (/[^\x21-\x7E]/.test(key)) throw new Error('密钥里有不是英文字母、数字或符号的字，请回到官网重新复制一次');
  return key;
}

export const KEY_LIMIT = 50;

/** 一次粘贴多个：换行、逗号、分号、空格都算分隔符；重复的只留一次，顺序不变。 */
export function parseKeys(value: unknown): string[] {
  const parts = String(value ?? '')
    .normalize('NFKC')
    .split(/[\s,;，；、]+/)
    .map(cleanKey)
    .filter((part) => part && !/^bearer$/i.test(part));
  const keys = [...new Set(parts)];
  if (keys.length > KEY_LIMIT) throw new Error(`最多填 ${KEY_LIMIT} 个密钥`);
  return keys.map(checkKey);
}

/** 末尾 4 位：让用户能核对是哪一个，又不把密钥显示出来。 */
export const keyTail = (key: string): string => (key && key.length >= 8 ? key.slice(-4) : '');

/** 错误信息里出现密钥时打码。 */
export function maskKey(text: string, keys: string[]): string {
  let out = String(text ?? '');
  for (const key of keys) {
    if (!key) continue;
    out = out.split(key).join('***').split(encodeURIComponent(key)).join('***');
  }
  return out;
}
