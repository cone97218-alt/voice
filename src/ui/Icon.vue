<script setup lang="ts">
withDefaults(defineProps<{ name: string; size?: number }>(), { size: 17 });

/**
 * 图标：内联 SVG，和相册同一套画法（24×24 描边、1.7 粗细、圆角端点）。
 *
 * 不引第三方图标字体：酒馆里 font-awesome 的版本和加载时机都不由我们控制，
 * 内联 SVG 一定画得出来，而且颜色跟着 currentColor 走，明暗切换不用管。
 */

const icons: Record<string, string[]> = {
  // 页签
  plug: ['M9 3v6', 'M15 3v6', 'M7 9h10v3a5 5 0 0 1-10 0V9Z', 'M12 17v4'],
  users: ['M9 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M16.5 6.2a3.2 3.2 0 0 1 0 6.1', 'M18 14.4a6 6 0 0 1 3.5 5.6'],
  disc: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M12 3v2', 'M4.6 7.5l1.7 1'],
  sliders: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', 'M15 7a2 2 0 1 0 0-.01', 'M9 17a2 2 0 1 0 0-.01'],

  // 通用
  close: ['M6 6l12 12', 'M18 6L6 18'],
  check: ['M5 12.5l4.5 4.5L20 6.5'],
  checklist: ['M4 7l2 2 3.5-3.5', 'M13 7h7', 'M4 17l2 2 3.5-3.5', 'M13 17h7', 'M4 12h16'],
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
  trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v6', 'M14 11v6'],
  download: ['M12 3v12', 'M7 11l5 5 5-5', 'M4 20h16'],
  upload: ['M12 16V4', 'M7 9l5-5 5 5', 'M4 20h16'],
  copy: ['M9 9h10v10H9z', 'M5 15V5h10'],
  search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z', 'M21 21l-4.3-4.3'],
  refresh: ['M20 12a8 8 0 1 1-2.3-5.6', 'M20 4v5h-5'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 11v6', 'M12 8h.01'],
  alert: ['M12 3 2.8 20h18.4L12 3Z', 'M12 9v5', 'M12 17h.01'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M19 14v5H5V5h5'],
  chevronDown: ['M6 9l6 6 6-6'],
  chevronRight: ['M9 6l6 6-6 6'],

  // 滑块锁定：锁上就拖不动，防误触
  lock: ['M6 11h12v9H6z', 'M9 11V8a3 3 0 0 1 6 0v3'],
  unlock: ['M6 11h12v9H6z', 'M9 11V8a3 3 0 0 1 5.5-1.6'],

  // 明暗
  sun: ['M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z', 'M12 2v2', 'M12 20v2', 'M4.9 4.9l1.4 1.4', 'M17.7 17.7l1.4 1.4', 'M2 12h2', 'M20 12h2', 'M4.9 19.1l1.4-1.4', 'M17.7 6.3l1.4-1.4'],
  moon: ['M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z'],

  // 播放
  play: ['M8 5.5l11 6.5-11 6.5V5.5Z'],
  stop: ['M7 7h10v10H7z'],
  pause: ['M9 5v14', 'M15 5v14'],

  // 业务
  key: ['M14.5 4a5 5 0 1 1-3.4 8.6L4 19.7V21h2.3l1.2-1.2V18h1.5l1.2-1.2V15h1.5l1.4-1.4A5 5 0 0 1 14.5 4Z', 'M16 8h.01'],
  wallet: ['M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z', 'M16 13h2', 'M4 10h16'],
  waveform: ['M4 10v4', 'M8 7v10', 'M12 4v16', 'M16 8v8', 'M20 11v2'],
  mic: ['M12 15a4 4 0 0 0 4-4V6a4 4 0 1 0-8 0v5a4 4 0 0 0 4 4Z', 'M5 11a7 7 0 0 0 14 0', 'M12 18v3'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7v5l3 2'],
  layers: ['M12 3l9 5-9 5-9-5 9-5Z', 'M3 13l9 5 9-5', 'M3 17l9 5 9-5'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M4.5 20a7.5 7.5 0 0 1 15 0'],
  sparkles: ['M12 3l1.6 4.8L18 9.4l-4.4 1.6L12 16l-1.6-5L6 9.4l4.4-1.6L12 3Z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z'],
  volume: ['M5 10v4h3l4 3V7L8 10H5Z', 'M16 9.5a3.5 3.5 0 0 1 0 5', 'M18.5 7a7 7 0 0 1 0 10'],
};

const paths = (name: string): string[] => icons[name] || icons.info;
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path v-for="(d, i) in paths(name)" :key="i" :d="d" />
  </svg>
</template>
