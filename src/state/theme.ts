import { hostDocument, hostWindow } from '@/core/env';
import type { GeneralSettings } from '@/core/settings';
import { reactive } from 'vue';

/**
 * 外观：**全部通过 CSS 变量换皮，不改组件**。
 *
 * 2026-12-12 起简化了（WORK.md §6.11）：主题色 / 圆角 / 密度 / 自定义 CSS 输入框四样都删了——
 * 它们是"旋钮"，用户调不出更好看的界面，只调得出更坏的。现在的层次只剩两层：
 *
 * 1. `styles/main.css` 里 `.vv-root` 的默认变量（和相册同一套视觉语言）；
 * 2. 用户**导入的样式文件**（`customCss`）——原样注入到 `<style id="st-voice-custom">`，
 *    排在最后，所以能覆盖前面所有。不提供在线编辑，只能导入文件。
 *
 * 第三方脚本想要更深的改动：任何 `.vv-*` 类名都是公开钩子，可以随意加样式。
 */

const CUSTOM_STYLE_ID = 'st-voice-custom';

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

/** 把设置写进根节点。root 就是 App.vue 的 .vv-root；声波外观变量挂在宿主 html 上，正文区也能读到。 */
export function applyTheme(root: HTMLElement | null, general: GeneralSettings): void {
  theme.mode = resolvedMode(general.theme);
  applyWaveVars(general);
  if (!root) return;
  root.dataset.mode = theme.mode;
  injectCustomCss(general.customCss);
}

export function applyWaveVars(general: GeneralSettings): void {
  const docEl = hostDocument.documentElement;
  if (!docEl) return;
  const scale = Number(general.waveScale) || 0.65;
  const amp = Number(general.waveAmplitude) || 0.8;
  const minY = Math.max(0.15, Number((1 - 0.65 * amp).toFixed(3)));
  const maxY = Number((1 + 0.35 * amp).toFixed(3));
  docEl.style.setProperty('--vv-wave-scale', String(scale));
  docEl.style.setProperty('--vv-wave-min', String(minY));
  docEl.style.setProperty('--vv-wave-max', String(maxY));
  if (general.waveThemeColor === false && general.waveColor) {
    docEl.dataset.vvWaveColor = 'custom';
    docEl.style.setProperty('--vv-wave-custom', general.waveColor);
    docEl.style.setProperty('--vv-wave-body', general.waveColor);
    docEl.style.setProperty('--vv-wave-quote', general.waveColor);
    docEl.style.setProperty('--vv-wave-em', general.waveColor);
    docEl.style.setProperty('--vv-wave-under', general.waveColor);
  } else {
    delete docEl.dataset.vvWaveColor;
    docEl.style.removeProperty('--vv-wave-custom');
    // 跟随酒馆 SmartTheme：从宿主实时读取，读不到再退回 CSS 变量链，避免被浏览器默认按钮蓝覆盖
    let bodyColor = '';
    let quoteColor = '';
    let emColor = '';
    let underColor = '';
    try {
      const cs = hostWindow.getComputedStyle(docEl);
      bodyColor = cs.getPropertyValue('--SmartThemeBodyColor').trim();
      quoteColor = cs.getPropertyValue('--SmartThemeQuoteColor').trim();
      emColor = cs.getPropertyValue('--SmartThemeEmColor').trim();
      underColor = cs.getPropertyValue('--SmartThemeUnderlineColor').trim();
    } catch {
      /* ignore */
    }
    docEl.style.setProperty('--vv-wave-body', bodyColor || 'var(--SmartThemeBodyColor, currentColor)');
    docEl.style.setProperty('--vv-wave-quote', quoteColor || bodyColor || 'var(--SmartThemeQuoteColor, var(--SmartThemeBodyColor, currentColor))');
    docEl.style.setProperty('--vv-wave-em', emColor || bodyColor || 'var(--SmartThemeEmColor, var(--SmartThemeBodyColor, currentColor))');
    docEl.style.setProperty('--vv-wave-under', underColor || emColor || bodyColor || 'var(--SmartThemeUnderlineColor, var(--SmartThemeEmColor, currentColor))');
  }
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
  const docEl = hostDocument.documentElement;
  if (docEl) {
    delete docEl.dataset.vvWaveColor;
    docEl.style.removeProperty('--vv-wave-scale');
    docEl.style.removeProperty('--vv-wave-min');
    docEl.style.removeProperty('--vv-wave-max');
    docEl.style.removeProperty('--vv-wave-custom');
  }
}
