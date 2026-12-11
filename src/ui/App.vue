<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Engines from './Engines.vue';
import Roles from './Roles.vue';
import Library from './Library.vue';
import SettingsView from './SettingsView.vue';
import Icon from './Icon.vue';
import { formatBytes } from './format';
import { app, type TabId } from '@/state/app';
import { stopAudio } from '@/state/app';
import { applyTheme, theme } from '@/state/theme';
import { useSettings } from '@/state/useSettings';
import { updateSettings } from '@/core/settings';
import { queue } from '@/core/queue';
import { listEngines } from '@/engines';
import { voiceStatus } from '@/core/tts';
import { BUILD, VERSION } from '@/core/build';
import { hostWindow } from '@/core/env';

/**
 * 面板外壳：标题栏 + 页签 + 内容区 + 轻提示。
 *
 * 这里不放任何业务：页签只是把 TabId 映射到组件，加一页 = 在 TABS 里加一行、在 views/ 下加一个文件。
 * 面板没打开时整个组件不渲染（v-if），所以平时不占任何渲染开销。
 *
 * 外观上和柏宝绘相册是同一套：环境光斑 + 玻璃面板 + 圆形图标按钮 + 分段页签，
 * 标题下面那行小字是「当前这一页在说什么」，不是固定的副标题。
 */

const settings = useSettings();
const root = ref<HTMLElement | null>(null);

const TABS: Array<{ id: TabId; label: string; icon: string; hint: string }> = [
  { id: 'engines', label: '引擎', icon: 'plug', hint: 'API 密钥、模型、参数' },
  { id: 'roles', label: '角色', icon: 'users', hint: '谁用哪把嗓子' },
  { id: 'library', label: '音频库', icon: 'disc', hint: '缓存与用量' },
  { id: 'settings', label: '设置', icon: 'sliders', hint: '外观、缓存、自定义样式' },
];

const view = computed(() => ({ engines: Engines, roles: Roles, library: Library, settings: SettingsView })[app.tab] || Engines);
const currentTab = computed(() => TABS.find((tab) => tab.id === app.tab) || TABS[0]);

const queueText = computed(() => {
  const { running, waiting } = app.queue;
  if (!running && !waiting) return '';
  return waiting ? `生成中 ${running} · 排队 ${waiting}` : `生成中 ${running}`;
});

/** 标题下面那行小字：每一页说一句这一页的实况。 */
const subtitle = computed(() => {
  if (app.tab === 'engines') {
    const engines = listEngines();
    const keys = engines.reduce((sum, def) => sum + (settings.value.connections[def.id]?.keys?.length || 0), 0);
    return `${engines.length} 家引擎 · ${keys} 把密钥`;
  }
  if (app.tab === 'roles') {
    const roles = settings.value.roles;
    const ready = roles.filter((role) => voiceStatus(role.name).ready).length;
    return roles.length ? `${roles.length} 个角色 · ${ready} 个可以出声` : '还没有绑定角色';
  }
  if (app.tab === 'library') {
    const { count, bytes } = app.cache;
    return count ? `${count} 条声音 · ${formatBytes(bytes)}` : '还没有生成过声音';
  }
  return `v${VERSION} · build ${BUILD}`;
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

/** 明暗：点一下固定成相反的那一侧（和相册的行为一致）。 */
function toggleMode(): void {
  const next = theme.mode === 'dark' ? 'light' : 'dark';
  updateSettings({ general: { ...settings.value.general, theme: next } });
}

function nextTab(): void {
  const index = TABS.findIndex((tab) => tab.id === app.tab);
  app.tab = TABS[(index + 1) % TABS.length].id;
}

const offQueue = queue.onChange((stats) => {
  app.queue = { ...stats, byEngine: { ...stats.byEngine } };
});

watch(
  () => settings.value.general,
  (general) => applyTheme(root.value, general),
  { deep: true, immediate: true },
);

/**
 * 面板是 `v-if` 挂上去的：第一次 onMounted 时根节点还不存在，
 * 主题色、圆角这些写到根节点 style 上的变量就落空了。所以每次打开都补一次。
 * （明暗和密度走模板绑定，不受这个时机影响。）
 */
watch(
  () => app.open,
  (open) => {
    if (!open) return;
    void nextTick(() => applyTheme(root.value, settings.value.general));
  },
  { immediate: true },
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
  <div
    v-if="app.open"
    ref="root"
    class="vv-root"
    :data-mode="theme.mode"
    :data-density="settings.general.density"
    role="dialog"
    aria-label="voice"
  >
    <Transition name="vv-fade">
      <div class="vv-scrim" @click="onScrim" />
    </Transition>

    <Transition name="vv-panel" appear>
      <section class="vv-panel">
        <div class="vv-ambient" aria-hidden="true"><i /><i /><i /></div>

        <header class="vv-head">
          <div class="vv-brand">
            <button class="vv-logo" type="button" title="回到引擎页" aria-label="回到引擎页" @click="app.tab = 'engines'">
              <Icon name="waveform" :size="19" />
            </button>
            <div class="vv-brand-text">
              <strong>{{ currentTab.label }}</strong>
              <small>{{ subtitle }}</small>
            </div>
          </div>

          <span v-if="queueText" class="vv-busy"><i class="vv-dot" />{{ queueText }}</span>

          <nav class="vv-tabs" role="tablist" aria-label="voice 页签">
            <button
              v-for="tab in TABS"
              :key="tab.id"
              class="vv-tab"
              type="button"
              role="tab"
              :aria-selected="app.tab === tab.id"
              :class="{ 'is-on': app.tab === tab.id }"
              :title="tab.hint"
              @click="app.tab = tab.id"
            >
              <Icon :name="tab.icon" :size="14" />
              {{ tab.label }}
            </button>
          </nav>

          <div class="vv-head-actions">
            <button
              class="vv-round"
              type="button"
              :title="theme.mode === 'dark' ? '切成浅色' : '切成深色'"
              :aria-label="theme.mode === 'dark' ? '切成浅色' : '切成深色'"
              @click="toggleMode"
            >
              <Icon :name="theme.mode === 'dark' ? 'sun' : 'moon'" :size="16" />
            </button>
            <button class="vv-round" type="button" title="换到下一页" aria-label="换到下一页" @click="nextTab">
              <Icon name="chevronRight" :size="16" />
            </button>
            <button class="vv-round is-close" type="button" title="关闭（Esc）" aria-label="关闭" @click="close">
              <Icon name="close" :size="17" />
            </button>
          </div>
        </header>

        <div class="vv-body">
          <component :is="view" />
        </div>
      </section>
    </Transition>

    <Transition name="vv-toast">
      <div v-if="app.toast" class="vv-toast" :class="`is-${app.toastKind}`">{{ app.toast }}</div>
    </Transition>
  </div>
</template>
