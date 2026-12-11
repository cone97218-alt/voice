import { hostDocument, hostWindow } from '@/core/env';
import type { GeneralSettings } from '@/core/settings';
import { reactive } from 'vue';

/**
 * 外观：**全部通过 CSS 变量换皮，不改组件**。
 *
 * 三层，由里到外优先级递增：
 * 1. styles/main.css 里 `.vv-root` 的默认变量（和相册同一套视觉语言）；
 * 2. 设置里的「皮肤旋钮」：主题色、圆角、密度 —— 由这里写到根节点的 style 上；
 * 3. 用户的 customCss —— 原样注入到 `<style id="st-baibai-voice-custom">`，排在最后，所以能覆盖前面所有。
 *
 * 第三方脚本也可以调 applyTheme() 之外的东西：任何 `.vv-*` 类名都是公开钩子，可以随意加样式。
 */

const CUSTOM_STYLE_ID = 'st-baibai-voice-custom';

export const theme = reactive({
  /** 实际生效的明暗（'system' 已经解析完） */
  mode: 'dark' as 'dark' | 'light',
});

function hostPrefersDark(): boolean {
  try {
    return hostWindow.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return true;
  }
}

export function resolvedMode(setting: GeneralSettings['theme']): 'dark' | 'light' {
  if (setting === 'light') return 'light';
  if (setting === 'dark') return 'dark';
  return hostPrefersDark() ? 'dark' : 'light';
}

function hexToRgb(hex: string): string {
  const value = String(hex || '').trim();
  const match = /^#?([0-9a-f]{6})$/i.exec(value);
  if (!match) return '255, 157, 122';
  const n = parseInt(match[1], 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/** 把设置写进根节点。root 就是 App.vue 的 .vv-root。 */
export function applyTheme(root: HTMLElement | null, general: GeneralSettings): void {
  theme.mode = resolvedMode(general.theme);
  if (!root) return;
  root.dataset.mode = theme.mode;
  root.dataset.density = general.density;
  const accent = /^#?[0-9a-f]{6}$/i.test(String(general.accent || '').trim()) ? general.accent.trim() : '#ff9d7a';
  const rgb = hexToRgb(accent);
  root.style.setProperty('--vv-accent', accent.startsWith('#') ? accent : `#${accent}`);
  root.style.setProperty('--vv-accent-rgb', rgb);
  root.style.setProperty('--vv-accent-soft', `rgba(${rgb}, 0.13)`);
  root.style.setProperty('--vv-accent-line', `rgba(${rgb}, 0.32)`);
  root.style.setProperty('--vv-radius-panel', `${general.radius}px`);
  root.style.setProperty('--vv-radius-card', `${Math.max(6, Math.round(general.radius * 0.54))}px`);
  root.style.setProperty('--vv-radius-btn', `${Math.max(6, Math.round(general.radius * 0.38))}px`);
  injectCustomCss(general.customCss);
}

export function injectCustomCss(css: string | undefined): void {
  const text = String(css || '');
  let el = hostDocument.getElementById(CUSTOM_STYLE_ID) as HTMLStyleElement | null;
  if (!text) {
    el?.remove();
    return;
  }
  if (!el) {
    el = hostDocument.createElement('style');
    el.id = CUSTOM_STYLE_ID;
    hostDocument.head.appendChild(el);
  }
  el.textContent = text;
}

export function removeCustomCss(): void {
  hostDocument.getElementById(CUSTOM_STYLE_ID)?.remove();
}
