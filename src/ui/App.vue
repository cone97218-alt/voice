<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Engines from './Engines.vue';
import Roles from './Roles.vue';
import Library from './Library.vue';
import SettingsView from './SettingsView.vue';
import { app, type TabId } from '@/state/app';
import { stopAudio } from '@/state/app';
import { applyTheme } from '@/state/theme';
import { useSettings } from '@/state/useSettings';
import { queue } from '@/core/queue';
import { hostWindow } from '@/core/env';

/**
 * 面板外壳：标题栏 + 页签 + 内容区 + 轻提示。
 *
 * 这里不放任何业务：页签只是把 TabId 映射到组件，加一页 = 在 TABS 里加一行、在 views/ 下加一个文件。
 * 面板没打开时整个组件不渲染（v-if），所以平时不占任何渲染开销。
 */

const settings = useSettings();
const root = ref<HTMLElement | null>(null);

const TABS: Array<{ id: TabId; label: string; hint: string }> = [
  { id: 'engines', label: '引擎', hint: 'API 密钥、模型、参数' },
  { id: 'roles', label: '角色', hint: '谁用哪把嗓子' },
  { id: 'library', label: '音频库', hint: '缓存与用量' },
  { id: 'settings', label: '设置', hint: '外观、缓存、自定义样式' },
];

const view = computed(() => ({ engines: Engines, roles: Roles, library: Library, settings: SettingsView })[app.tab] || Engines);
const queueText = computed(() => {
  const { running, waiting } = app.queue;
  if (!running && !waiting) return '';
  return waiting ? `生成中 ${running} · 排队 ${waiting}` : `生成中 ${running}`;
});

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape' && app.open) close();
}

function close(): void {
  app.open = false;
  stopAudio();
}

function onScrim(event: MouseEvent): void {
  if (event.target === event.currentTarget) close();
}

const offQueue = queue.onChange((stats) => {
  app.queue = { ...stats, byEngine: { ...stats.byEngine } };
});

watch(
  () => settings.value.general,
  (general) => applyTheme(root.value, general),
  { deep: true, immediate: true },
);

// 主题色 / 圆角这类皮肤旋钮在面板第一次渲染时根节点还不存在，挂上后补一次
onMounted(() => {
  applyTheme(root.value, settings.value.general);
  hostWindow.addEventListener('keydown', onKey, true);
});

onBeforeUnmount(() => {
  hostWindow.removeEventListener('keydown', onKey, true);
  offQueue();
});
</script>

<template>
  <div v-if="app.open" ref="root" class="vv-root" role="dialog" aria-label="voice">
    <div class="vv-scrim" @click="onScrim" />
    <section class="vv-panel">
      <header class="vv-head">
        <div class="vv-brand">
          <b>voice</b>
          <span>语音端</span>
        </div>
        <span v-if="queueText" class="vv-busy"><i class="vv-dot" />{{ queueText }}</span>
        <nav class="vv-tabs">
          <button
            v-for="tab in TABS"
            :key="tab.id"
            class="vv-tab"
            :class="{ 'is-on': app.tab === tab.id }"
            :title="tab.hint"
            @click="app.tab = tab.id"
          >
            {{ tab.label }}
          </button>
        </nav>
        <button class="vv-close" title="关闭（Esc）" @click="close">×</button>
      </header>
      <div class="vv-body">
        <component :is="view" />
      </div>
    </section>
    <div v-if="app.toast" class="vv-toast" :class="`is-${app.toastKind}`">{{ app.toast }}</div>
  </div>
</template>
