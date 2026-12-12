<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Engines from './Engines.vue';
import Roles from './Roles.vue';
import Library from './Library.vue';
import SettingsView from './SettingsView.vue';
import Usage from './Usage.vue';
import Voices from './Voices.vue';
import Sfx from './Sfx.vue';
import Prompts from './Prompts.vue';
import PageMenu from './PageMenu.vue';
import Icon from './Icon.vue';
import { formatBytes } from './format';
import { app, rememberUi, stopAudio } from '@/state/app';
import { applyTheme, theme } from '@/state/theme';
import { useSettings } from '@/state/useSettings';
import { updateSettings } from '@/core/settings';
import { queue } from '@/core/queue';
import { listEngines } from '@/engines';
import { voiceStatus } from '@/core/tts';
import { VERSION } from '@/core/build';
import { hostWindow } from '@/core/env';
import { PAGES } from './pages';
import type { PageId } from '@/state/app';

/**
 * 面板外壳：顶栏 + 内容区 + 弹层 + 轻提示。
 *
 * 导航是相册式（WORK.md §6.4）：
 * - 顶栏左边是小图标（点开切换卡）+ 当前页大标题 + 一句实况副标题；
 * - 顶栏右边从右往左：关闭、日夜、设置、用量；
 * - 设置和用量是弹层（app.sheet），不占切换卡里的页面；
 * - 没有常驻 tab 条；当前页记进 localStorage，下次打开直接进上次那一页。
 *
 * 这里不放任何业务：页面只是把 PageId 映射到组件，加一页 = 在 pages.ts 加一行、
 * 在 VIEWS 里加一行、在 ui/ 下加一个文件。
 * 面板没打开时整个组件不渲染（v-if），所以平时不占任何渲染开销。
 */

const settings = useSettings();
const root = ref<HTMLElement | null>(null);
const bodyRef = ref<HTMLElement | null>(null);
const innerRef = ref<HTMLElement | null>(null);

const VIEWS = {
  dub: Roles,
  voices: Voices,
  sfx: Sfx,
  engines: Engines,
  audio: Library,
  prompts: Prompts,
} as const;

const view = computed(() => VIEWS[app.page] || VIEWS.dub);

/** 轻提示左边那个小图标跟着类型走（自己画，不用宿主 toastr） */
const toastIcon = computed(() => {
  if (app.toastKind === 'success') return 'check';
  if (app.toastKind === 'error' || app.toastKind === 'warning') return 'alert';
  return 'info';
});const currentPage = computed(() => PAGES.find((page) => page.id === app.page) || PAGES[0]);
const placeholderProps = computed(() => ({ icon: currentPage.value.icon, label: currentPage.value.label }));

const queueText = computed(() => {
  const { running, waiting } = app.queue;
  if (!running && !waiting) return '';
  return waiting ? `生成中 ${running} · 排队 ${waiting}` : `生成中 ${running}`;
});

/** 大标题下面那行小字：每一页说一句这一页的实况。 */
const subtitle = computed(() => {
  if (app.page === 'engines') {
    const engines = listEngines();
    const keys = engines.reduce((sum, def) => sum + (settings.value.connections[def.id]?.keys?.length || 0), 0);
    return `${engines.length} 家引擎 · ${keys} 把密钥`;
  }
  if (app.page === 'dub') {
    const roles = settings.value.roles;
    const ready = roles.filter((role) => voiceStatus(role.name).ready).length;
    return roles.length ? `${roles.length} 个人 · ${ready} 个可以出声` : '还没有绑定的人';
  }
  if (app.page === 'audio') {
    const { count, bytes } = app.cache;
    return count ? `${count} 条声音 · ${formatBytes(bytes)}` : '还没有生成过声音';
  }
  return `v${VERSION}`;
});

function onKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  // 自绘下拉开着的时候让它自己关（SheetSelect 自己也挂了 Esc），不要把整块面板关掉
  if (app.picker > 0) return;
  // 一层一层关：先弹层，再切换卡，最后才是整个面板
  if (app.sheet) {
    app.sheet = '';
    return;
  }
  if (app.menuOpen) {
    app.menuOpen = false;
    return;
  }
  if (app.open) close();
}

function close(): void {
  app.open = false;
  app.menuOpen = false;
  app.sheet = '';
  stopAudio();
}

/* ── 左右滑动切页（准则 §6.13 的手势） ─────────────────────────────────
   在内容区横向滑：往左滑去下一页、往右滑回上一页。
   开关 / 滑块 / 下拉 / 文本域上的横滑不接管（那是它们自己的手势）。 */
const PAGE_ORDER: PageId[] = ['dub', 'voices', 'sfx', 'audio', 'engines', 'prompts'];
let swipeX = 0;
let swipeY = 0;

/* ── 下拉抽屉 + 回弹（准则 §6.13 的手势） ──────────────────────────────
   列表已经在最顶上还敢继续往下拉：内容跟手走一小段（阻尼 0.42），松手时
   - 拉过 56px：打开切换卡（等于"从上面拽出一个抽屉"），内容弹回原位；
   - 没拉够：直接弹回（回弹用略微过冲的缓动，手感才像手机原生）。
   别的情况一律不接管：滚动、下拉选择器、滑块都还是它们自己的手势。 */
const PULL_MAX = 96;
const PULL_OPEN = 56;
let pullActive = false;
let pullOffset = 0;

function springBack(): void {
  const inner = innerRef.value;
  pullActive = false;
  pullOffset = 0;
  if (!inner) return;
  inner.style.transition = 'transform 0.34s cubic-bezier(0.22, 1.12, 0.36, 1)';
  inner.style.transform = '';
}

function onTouchStart(event: TouchEvent): void {
  const touch = event.touches[0];
  if (!touch) return;
  swipeX = touch.clientX;
  swipeY = touch.clientY;
  pullActive = false;
  pullOffset = 0;
}

function onTouchMove(event: TouchEvent): void {
  const el = bodyRef.value;
  const inner = innerRef.value;
  const touch = event.touches[0];
  if (!el || !inner || !touch) return;
  const dy = touch.clientY - swipeY;
  const dx = touch.clientX - swipeX;
  // v0.3.0：下拉打开切换卡这个交互已删除（用户 2026-12-12：没必要）。
  // 只要手指动了就直接不接管，交给正常的滚动。
  if (dy || dx) return;
  if (!pullActive) {
    if (el.scrollTop > 0 || dy <= 0) return;
    if (Math.abs(dy) < 12 || Math.abs(dy) <= Math.abs(dx)) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, .vv-range, .vv-pick-field, .vv-pick-menu, .vv-json')) return;
    pullActive = true;
  }
  if (event.cancelable) event.preventDefault();
  pullOffset = Math.min(PULL_MAX, Math.max(0, dy) * 0.42);
  inner.style.transition = 'none';
  inner.style.transform = `translateY(${pullOffset}px)`;
}

/** 松手：返回 true 表示这次触摸是"下拉"，不要再当成横滑 */
function endPull(): boolean {
  if (!pullActive) return false;
  const opened = pullOffset >= PULL_OPEN;
  springBack();
  if (opened) {
    app.menuOpen = true;
    try {
      hostWindow.navigator?.vibrate?.(8);
    } catch {
      /* 桌面端没有振动，忽略 */
    }
  }
  return opened;
}

function onTouchEnd(event: TouchEvent): void {
  if (endPull()) return;
  const touch = event.changedTouches[0];
  if (!touch) return;
  const dx = touch.clientX - swipeX;
  const dy = touch.clientY - swipeY;
  if (Math.abs(dx) < 72 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, .vv-range, .vv-pick-field, .vv-pick-menu, .vv-seg, .vv-json')) return;
  if (app.picker > 0) return;
  const index = PAGE_ORDER.indexOf(app.page);
  const next = PAGE_ORDER[Math.min(PAGE_ORDER.length - 1, Math.max(0, index + (dx < 0 ? 1 : -1)))];
  if (next && next !== app.page) app.page = next;
}

function onScrim(event: MouseEvent): void {
  if (event.target === event.currentTarget) close();
}

/** 明暗：点一下固定成相反的那一侧（和相册的行为一致）。 */
function toggleMode(): void {
  const next = theme.mode === 'dark' ? 'light' : 'dark';
  updateSettings({ general: { ...settings.value.general, theme: next } });
}

const offQueue = queue.onChange((stats) => {
  app.queue = { ...stats, byEngine: { ...stats.byEngine } };
});

watch(
  () => settings.value.general,
  (general) => applyTheme(root.value, general),
  { deep: true, immediate: true },
);

// 切页时记一笔，下次打开还在这一页
watch(
  () => app.page,
  () => rememberUi(),
);

/**
 * 面板挂在**宿主页面**上，所以量尺寸也必须量宿主，不能量 iframe。
 * 酒馆助手跑脚本的 iframe 可能只有 0×0 或者几十像素（它只是个执行壳），
 * 拿它的 visualViewport 算出来的高度会让面板塌成一条缝——看起来就是"点了没反应"。
 */
function hostViewport(): { width: number; height: number; top: number } {
  const view = hostWindow.visualViewport;
  const width = view && view.width > 0 ? view.width : hostWindow.innerWidth;
  const height = view && view.height > 0 ? view.height : hostWindow.innerHeight;
  return {
    width: Math.round(width || 0),
    height: Math.round(height || 0),
    top: Math.max(0, Math.round(view?.offsetTop || 0)),
  };
}

/**
 * 手机端面板高度不能靠 vh：手机浏览器的 100vh 是按"地址栏收起"算的，地址栏一露出来，
 * 面板就比可视区高，再叠加居中，上下各被裁掉一截——就是"半截在屏幕外"。
 * 这里把宿主的真实可视高度写进 --vv-vh，并顺手把"是不是手机"落到 data-layout 上。
 * （不靠 CSS 媒体查询判断手机：媒体查询量的是 iframe，不是宿主。）
 */
function syncViewport(): void {
  const el = root.value;
  if (!el) return;
  const { width, height, top } = hostViewport();
  // 量不到（iframe 被裁成 0）时给个下限，宁可铺满也不要塌成 0
  const safeHeight = height > 240 ? height : Math.max(hostWindow.innerHeight || 0, 640);
  el.style.setProperty('--vv-vh', `${safeHeight}px`);
  el.style.setProperty('--vv-vt', `${top}px`);
  el.dataset.layout = width > 0 && width <= 720 ? 'phone' : 'desktop';
}

function onViewportChange(): void {
  if (app.open) syncViewport();
}

/**
 * 面板是 `v-if` 挂上去的：第一次 onMounted 时根节点还不存在，
 * 主题色、圆角这些写到根节点 style 上的变量就落空了。所以每次打开都补一次。
 * （明暗和密度走模板绑定，不受这个时机影响。）
 */
watch(
  () => app.open,
  (open) => {
    if (!open) return;
    void nextTick(() => {
      applyTheme(root.value, settings.value.general);
      syncViewport();
    });
  },
  { immediate: true },
);

// 主题色 / 圆角这类皮肤旋钮在面板第一次渲染时根节点还不存在，挂上后补一次
onMounted(() => {
  applyTheme(root.value, settings.value.general);
  syncViewport();
  hostWindow.addEventListener('keydown', onKey, true);
  hostWindow.addEventListener('resize', onViewportChange);
  hostWindow.addEventListener('orientationchange', onViewportChange);
  hostWindow.visualViewport?.addEventListener('resize', onViewportChange);
  hostWindow.visualViewport?.addEventListener('scroll', onViewportChange);
});

onBeforeUnmount(() => {
  hostWindow.removeEventListener('keydown', onKey, true);
  hostWindow.removeEventListener('resize', onViewportChange);
  hostWindow.removeEventListener('orientationchange', onViewportChange);
  hostWindow.visualViewport?.removeEventListener('resize', onViewportChange);
  hostWindow.visualViewport?.removeEventListener('scroll', onViewportChange);
  offQueue();
});
</script>

<template>
  <div
    v-if="app.open"
    ref="root"
    class="vv-root"
    :data-mode="theme.mode"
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
            <button
              class="vv-logo"
              type="button"
              :title="`切换页面（当前：${currentPage.label}）`"
              aria-label="切换页面"
              @click="app.menuOpen = !app.menuOpen"
            >
              <Icon :name="currentPage.icon" :size="19" />
            </button>
            <div class="vv-brand-text">
              <strong>{{ currentPage.label }}</strong>
              <small>{{ subtitle }}</small>
            </div>
          </div>

          <span v-if="queueText" class="vv-busy"><i class="vv-dot" />{{ queueText }}</span>

          <div class="vv-head-actions">
            <button class="vv-round" type="button" title="用量" aria-label="用量" @click="app.sheet = 'usage'">
              <Icon name="clock" :size="16" />
            </button>
            <button class="vv-round" type="button" title="设置" aria-label="设置" @click="app.sheet = 'settings'">
              <Icon name="sliders" :size="16" />
            </button>
            <button
              class="vv-round"
              type="button"
              :title="theme.mode === 'dark' ? '切成浅色' : '切成深色'"
              :aria-label="theme.mode === 'dark' ? '切成浅色' : '切成深色'"
              @click="toggleMode"
            >
              <Icon :name="theme.mode === 'dark' ? 'sun' : 'moon'" :size="16" />
            </button>
            <button class="vv-round is-close" type="button" title="关闭（Esc）" aria-label="关闭" @click="close">
              <Icon name="close" :size="17" />
            </button>
          </div>
        </header>

        <div
          ref="bodyRef"
          class="vv-body"
          @touchstart.passive="onTouchStart"
          @touchmove="onTouchMove"
          @touchend="onTouchEnd"
          @touchcancel="springBack"
        >
          <div ref="innerRef" class="vv-body-inner">
            <component :is="view" v-bind="currentPage.soon ? placeholderProps : {}" />
          </div>
        </div>
      </section>
    </Transition>

    <Transition name="vv-fade">
      <PageMenu v-if="app.menuOpen" />
    </Transition>

    <Transition name="vv-fade">
      <div v-if="app.sheet" class="vv-sheet-wrap" role="dialog" @click.self="app.sheet = ''">
        <section class="vv-sheet" :data-sheet="app.sheet">
          <header class="vv-sheet-head">
            <span>{{ app.sheet === 'settings' ? '设置' : '用量' }}</span>
            <button class="vv-round" type="button" aria-label="关闭" @click="app.sheet = ''">
              <Icon name="close" :size="14" />
            </button>
          </header>
          <div class="vv-sheet-body">
            <SettingsView v-if="app.sheet === 'settings'" />
            <Usage v-else />
          </div>
        </section>
      </div>
    </Transition>

    <Transition name="vv-toast">
      <div v-if="app.toast" class="vv-toast" :class="`is-${app.toastKind}`">
        <span class="vv-toast-icon" aria-hidden="true">
          <Icon :name="toastIcon" :size="12" />
        </span>
        <span>{{ app.toast }}</span>
      </div>
    </Transition>
  </div>
</template>
