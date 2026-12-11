/**
 * 构建期常量。scripts/build.mjs 会把下面两个占位符字符串替换成真实值；
 * 开发态（vite dev）保留占位符，格式不对就退回默认值。
 *
 * 占位符必须写在字符串里、用格式判断：构建脚本做的是纯文本替换，
 * 如果写成 typeof __X__ 这种裸标识符，替换后会变成 typeof 0.1.0，整份 bundle 语法错误。
 */

const VERSION_RAW = '__VOICE_VERSION__';
const HASH_RAW = '__VOICE_BUILD_HASH__';

export const VERSION: string = /^\d+\.\d+\.\d+$/.test(VERSION_RAW) ? VERSION_RAW : '0.0.0';
export const BUILD: string = /^[0-9a-f]{8,16}$/.test(HASH_RAW) ? HASH_RAW : 'dev';
