<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getEngine } from '@/engines';
import { cacheBlob, cacheClear, cacheList, cacheRemove, cacheSetFavorite, cacheStats } from '@/core/cache';
import { downloadBlob, makeZip, type ZipEntry } from '@/core/zip';
import { stopAudio, app, playBlob, toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import { excerpt, formatBytes, formatTime } from './format';
import SheetSelect from './SheetSelect.vue';
import BatchBar from './BatchBar.vue';
import { useBatch } from './useBatch';
import Icon from './Icon.vue';

/**
 * 音频页：已经生成出来的声音（历史）。
 * 用量不在这里，挪到顶栏的「用量」弹层（WORK.md §6.10 / §6.12）。
 *
 * 列表只读元数据（不把几百兆音频读进内存），点播放才取那一条的 blob。
 * 这里的每一项操作都直接落在 IndexedDB 上，不经过设置。
 * 收藏与导出是后面单独一块要做的事，还没有。
 */

type Row = Awaited<ReturnType<typeof cacheList>>[number];

const rows = ref<Row[]>([]);
const stats = ref({ count: 0, bytes: 0, limitBytes: 0 });
const filter = ref('');
/** 全部 / 只看收藏 */
const onlyFavorite = ref(false);
const search = ref('');
/** 搜索防抖：打字时先不动列表（§6.14 铁律第 5 条） */
const appliedSearch = ref('');
let searchTimer: ReturnType<typeof setTimeout> | null = null;
watch(search, (value) => {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => (appliedSearch.value = value), 180);
});
/** 分页：一次只渲染 60 条，点「显示更多」再加（长列表不卡） */
const limit = ref(60);
const shown = computed(() => filtered.value.slice(0, limit.value));
const loading = ref(false);
/** 左滑删除（§6.13）：手指从右往左滑过 70px 就删这一条 */
let swipeFromX = 0;
let swipeFromY = 0;
let swipeTarget = '';

function onSwipeStart(row: Row, event: TouchEvent): void {
  swipeFromX = event.touches[0]?.clientX || 0;
  swipeFromY = event.touches[0]?.clientY || 0;
  swipeTarget = row.key;
}

function onSwipeEnd(event: TouchEvent): void {
  if (!swipeTarget) return;
  const dx = (event.changedTouches[0]?.clientX || 0) - swipeFromX;
  const dy = (event.changedTouches[0]?.clientY || 0) - swipeFromY;
  const key = swipeTarget;
  swipeTarget = '';
  if (dx > -70 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
  event.stopPropagation();
  const row = rows.value.find((item) => item.key === key);
  if (row) void remove(row);
}

const confirmClear = ref(false);
const settings = useSettings();

/* ── 音频库批量编辑（长按 / 多选 → 收藏 / 取消收藏 / 导出 zip / 删除） ── */

const batch = useBatch(() => filtered.value.map((r) => r.key));
const batchConfirmDelete = ref(false);
watch(() => batch.count.value, () => {
  batchConfirmDelete.value = false;
});

function onRowClick(row: Row, event: MouseEvent): void {
  if (batch.shouldSuppressClick()) return;
  if (batch.active.value) {
    batch.toggle(row.key, event);
  }
}

function onRowTouchStart(row: Row, event: TouchEvent): void {
  batch.startPress(row.key, event);
  if (!batch.active.value) onSwipeStart(row, event);
}

function onRowTouchEnd(event: TouchEvent): void {
  batch.endPress();
  if (!batch.active.value) onSwipeEnd(event);
}

async function batchFavorite(fav: boolean): Promise<void> {
  const keys = batch.selectedList();
  if (!keys.length) return;
  try {
    for (const key of keys) {
      await cacheSetFavorite(key, fav);
    }
    const set = new Set(keys);
    rows.value = rows.value.map((item) => (set.has(item.key) ? { ...item, favorite: fav } : item));
    toast('success', fav ? `已收藏 ${keys.length} 条音频` : `已取消收藏 ${keys.length} 条音频`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

async function batchExport(): Promise<void> {
  const keys = new Set(batch.selectedList());
  const targets = rows.value.filter((r) => keys.has(r.key));
  if (!targets.length) return;
  try {
    const entries: ZipEntry[] = [];
    for (let i = 0; i < targets.length; i += 1) {
      const row = targets[i];
      const blob = await cacheBlob(row.key);
      if (!blob) continue;
      const ext = blob.type.includes('wav') ? 'wav' : blob.type.includes('ogg') ? 'ogg' : 'mp3';
      const safe = excerpt(row.meta.text, 24).replace(/[\\/:*?"<>|\s]+/g, '_') || row.key.slice(0, 8);
      entries.push({ name: `${String(i + 1).padStart(3, '0')}_${safe}.${ext}`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    if (!entries.length) {
      toast('warning', '选中的音频已不在本地缓存中');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    downloadBlob(makeZip(entries), `voice-selected-${stamp}.zip`);
    toast('success', `已打包导出 ${entries.length} 条音频`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

async function batchDelete(): Promise<void> {
  const keys = batch.selectedList();
  if (!keys.length) return;
  if (!batchConfirmDelete.value) {
    batchConfirmDelete.value = true;
    return;
  }
  batchConfirmDelete.value = false;
  try {
    for (const key of keys) {
      if (app.playing === key) stopAudio();
      await cacheRemove(key);
    }
    toast('success', `已删除 ${keys.length} 条缓存音频`);
    batch.exit();
    await reload();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

const filtered = computed(() => {
  const q = appliedSearch.value.trim().toLowerCase();
  return rows.value.filter((row) => {
    if (onlyFavorite.value && !row.favorite) return false;
    if (filter.value && row.meta.engine !== filter.value) return false;
    if (!q) return true;
    const meta = row.meta || ({} as Row['meta']);
    return [meta.text, meta.voice, meta.model].some((x) => String(x || '').toLowerCase().includes(q));
  });
});

const engines = computed(() => [...new Set(rows.value.map((row) => row.meta?.engine).filter(Boolean))]);
const usedPct = computed(() => (stats.value.limitBytes ? Math.min(100, (stats.value.bytes / stats.value.limitBytes) * 100) : 0));

async function reload(): Promise<void> {
  loading.value = true;
  try {
    // 两项各自兜底：本地数据库不可用时，别的数字照常显示
    const [list, stat] = await Promise.all([
      cacheList().catch(() => [] as Row[]),
      cacheStats().catch(() => ({ count: 0, bytes: 0, limitBytes: 0 })),
    ]);
    rows.value = list;
    stats.value = stat;
    app.cache = { ...stat };
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    loading.value = false;
  }
}

async function play(row: Row): Promise<void> {
  if (app.playing === row.key) {
    stopAudio();
    return;
  }
  try {
    const blob = await cacheBlob(row.key);
    if (!blob) {
      toast('warning', '这条音频已经不在了，列表会刷新');
      await reload();
      return;
    }
    await playBlob(blob, row.key);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function download(row: Row): void {
  void (async () => {
    try {
      const blob = await cacheBlob(row.key);
      if (!blob) return;
      const ext = (blob.type.split('/')[1] || 'mp3').replace('mpeg', 'mp3');
      downloadBlob(blob, `voice-${row.key.slice(0, 8)}.${ext}`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error));
    }
  })();
}

/** 收藏 / 取消收藏：只动标记，不删音频 */
async function toggleFavorite(row: Row): Promise<void> {
  try {
    await cacheSetFavorite(row.key, !row.favorite);
    await reload();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

/** 批量导出：把当前筛选出来的音频打成一个 zip（几百条也不会刷爆下载列表） */
async function exportAll(): Promise<void> {
  const list = filtered.value;
  if (!list.length) return;
  toast('info', `正在打包 ${list.length} 条…`);
  try {
    const entries: ZipEntry[] = [];
    for (const row of list) {
      const blob = await cacheBlob(row.key).catch(() => null);
      if (!blob) continue;
      const ext = (blob.type.split('/')[1] || 'mp3').replace('mpeg', 'mp3');
      const name = `${excerpt(row.meta.text).replace(/[\\/:*?"<>|]/g, '_').slice(0, 24) || 'voice'}-${row.key.slice(0, 6)}.${ext}`;
      entries.push({ name, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    if (!entries.length) {
      toast('warning', '没有可导出的音频');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    downloadBlob(makeZip(entries), `voice-${stamp}.zip`);
    toast('success', `已打包 ${entries.length} 条`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}
async function remove(row: Row): Promise<void> {
  try {
    if (app.playing === row.key) stopAudio();
    await cacheRemove(row.key);
    rows.value = rows.value.filter((item) => item.key !== row.key);
    await reload();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

async function clearAll(): Promise<void> {
  if (!confirmClear.value) {
    confirmClear.value = true;
    return;
  }
  confirmClear.value = false;
  try {
    stopAudio();
    await cacheClear();
    toast('success', '音频库已清空');
    await reload();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function nameOf(id: string): string {
  return getEngine(id)?.name || id;
}

onMounted(reload);
onBeforeUnmount(() => {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
});
</script>

<template>
  <!-- 两个数字 + 容量条 -->
  <div class="vv-metrics">
    <div class="vv-metric">
      <b>{{ stats.count }}</b>
      <span>条声音</span>
    </div>
    <div class="vv-metric">
      <b>{{ formatBytes(stats.bytes) }}</b>
      <span>占用{{ stats.limitBytes ? ` / ${formatBytes(stats.limitBytes)}` : '' }}</span>
    </div>
  </div>

  <div class="vv-card">
    <div v-if="stats.limitBytes" class="vv-meter" :title="`已用 ${usedPct.toFixed(1)}%`">
      <i :style="{ transform: `scaleX(${usedPct / 100})` }" />
    </div>
    <p v-else-if="!settings.general.cacheEnabled" class="vv-hint">缓存已关闭：每次都会重新生成并计费。</p>
    <p v-else class="vv-hint">读不到本地数据库：浏览器可能禁用了 IndexedDB，这次先把缓存当作关闭处理。</p>

    <div class="vv-chips" style="margin-top: 2px">
      <input v-model="search" class="vv-input" style="flex: 1 1 200px; min-width: 0" placeholder="搜索台词、音色或模型" />
      <SheetSelect
        v-if="engines.length > 1"
        compact
        style="flex: 0 0 132px"
        title="按引擎筛选"
        :model-value="filter"
        :options="[{ value: '', label: '全部引擎' }, ...engines.map((id) => ({ value: String(id), label: nameOf(String(id)) }))]"
        @update="(value) => (filter = value)"
      />
      <button class="vv-btn is-tiny" :class="{ 'is-ghost': !onlyFavorite }" :title="onlyFavorite ? '看全部' : '只看收藏'" @click="onlyFavorite = !onlyFavorite">
        <Icon name="check" :size="12" />
        {{ onlyFavorite ? '只看收藏' : '全部' }}
      </button>
      <button
        v-if="filtered.length"
        class="vv-btn is-tiny"
        :class="{ 'is-primary': batch.active.value }"
        title="批量编辑音频（也可长按任意音频行进入）"
        @click="batch.active.value ? batch.exit() : batch.enter()"
      >
        <Icon name="checklist" :size="12" />
        {{ batch.active.value ? '退出多选' : '多选' }}
      </button>
      <button class="vv-btn is-tiny" :disabled="loading" @click="reload">
        <Icon name="refresh" :size="12" />
        刷新
      </button>
      <button class="vv-btn is-tiny" :disabled="!filtered.length" title="导出当前筛选出来的全部音频" @click="exportAll">
        <Icon name="download" :size="12" />
        导出全部
      </button>
      <button class="vv-btn is-tiny is-ghost is-danger" :disabled="!stats.count" @click="clearAll">
        {{ confirmClear ? '再点一次确认清空' : '清空' }}
      </button>
    </div>
  </div>

  <!-- 列表 -->
  <div v-if="!filtered.length && !loading" class="vv-empty">
    <span class="vv-empty-icon"><Icon :name="rows.length ? 'search' : 'disc'" :size="22" /></span>
    <h3>{{ rows.length ? '没有符合条件的声音' : '还没有生成过声音' }}</h3>
    <p>{{ rows.length ? '换个关键词，或把筛选切回全部引擎。' : '到「配音」页点一次生成，这里就会出现；同一句话不会重复计费。' }}</p>
  </div>

  <div v-else class="vv-list">
    <div
      v-for="row in shown"
      :key="row.key"
      class="vv-list-row"
      :class="{ 'is-batch-on': batch.active.value, 'is-selected': batch.active.value && batch.isSelected(row.key) }"
      @click="onRowClick(row, $event)"
      @contextmenu.prevent
      @touchstart.passive="onRowTouchStart(row, $event)"
      @touchmove.passive="batch.movePress($event)"
      @touchend="onRowTouchEnd"
      @touchcancel="batch.endPress()"
      @mousedown="batch.startPress(row.key, $event)"
      @mousemove="batch.movePress($event)"
      @mouseup="batch.endPress()"
      @mouseleave="batch.endPress()"
    >
      <span v-if="batch.active.value" class="vv-check" :class="{ 'is-on': batch.isSelected(row.key) }" aria-hidden="true">
        <Icon v-if="batch.isSelected(row.key)" name="check" :size="12" />
      </span>
      <button class="vv-play" :class="{ 'is-on': app.playing === row.key }" :title="app.playing === row.key ? '停止' : '播放'" @click.stop="play(row)">
        <Icon :name="app.playing === row.key ? 'stop' : 'play'" :size="12" />
      </button>
      <span class="vv-row-main vv-ellipsis" :title="row.meta.text">
        {{ excerpt(row.meta.text) }}
        <span class="vv-hint">
          {{ nameOf(row.meta.engine) }} · {{ row.meta.model }}{{ row.meta.emotion ? ` · ${row.meta.emotion}` : '' }}
        </span>
      </span>
      <span class="vv-hint vv-mono" style="white-space: nowrap">{{ formatBytes(row.size) }}</span>
      <span class="vv-hint" style="white-space: nowrap">{{ formatTime(row.at) }}</span>
      <button class="vv-btn is-tiny is-icon is-ghost" :class="{ 'is-on': row.favorite }" :title="row.favorite ? '取消收藏' : '收藏'" @click.stop="toggleFavorite(row)">
        <Icon :name="row.favorite ? 'check' : 'plus'" :size="12" />
      </button>
      <button class="vv-btn is-tiny is-icon is-ghost" title="下载" @click.stop="download(row)">
        <Icon name="download" :size="12" />
      </button>
      <button class="vv-btn is-tiny is-icon is-ghost is-danger" title="删除这一条" @click.stop="remove(row)">
        <Icon name="trash" :size="12" />
      </button>
    </div>
  </div>

  <BatchBar
    :active="batch.active.value"
    :count="batch.count.value"
    :total="batch.total.value"
    :all-selected="batch.allSelected.value"
    :range-mode="batch.rangeMode.value"
    @select-all="batch.selectAll()"
    @invert="batch.invert()"
    @toggle-range="batch.toggleRange()"
    @exit="batch.exit()"
  >
    <button type="button" class="vv-btn is-tiny" :disabled="!batch.count.value" @click="batchFavorite(true)">
      <Icon name="check" :size="12" />
      收藏
    </button>
    <button type="button" class="vv-btn is-tiny is-ghost" :disabled="!batch.count.value" @click="batchFavorite(false)">
      取消收藏
    </button>
    <button type="button" class="vv-btn is-tiny" :disabled="!batch.count.value" @click="batchExport">
      <Icon name="download" :size="12" />
      导出 zip
    </button>
    <span class="vv-spacer" />
    <button type="button" class="vv-btn is-tiny is-danger" :disabled="!batch.count.value" @click="batchDelete">
      <Icon name="trash" :size="12" />
      {{ batchConfirmDelete ? `确认删 ${batch.count.value} 条` : '删除' }}
    </button>
  </BatchBar>

  <div v-if="filtered.length > shown.length" class="vv-card">
    <div class="vv-chips is-right">
      <button class="vv-btn is-tiny" @click="limit += 60">显示更多（还有 {{ filtered.length - shown.length }} 条）</button>
    </div>
  </div>
</template>
