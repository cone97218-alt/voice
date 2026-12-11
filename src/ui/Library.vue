<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getEngine } from '@/engines';
import { cacheBlob, cacheClear, cacheList, cacheRemove, cacheStats } from '@/core/cache';
import { ledgerClear, ledgerDays, ledgerTotal } from '@/core/ledger';
import { stopAudio, app, playBlob, toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import { excerpt, formatBytes, formatTime } from './format';
import Icon from './Icon.vue';

/**
 * 音频库页：缓存了什么 + 用了多少。
 *
 * 列表只读元数据（不把几百兆音频读进内存），点播放才取那一条的 blob。
 * 这里的每一项操作都直接落在 IndexedDB 上，不经过设置。
 *
 * 版式：顶部四个数字（条数 / 占用 / 累计句数 / 累计字数）→ 搜索与筛选 → 列表 → 用量明细。
 */

type Row = Awaited<ReturnType<typeof cacheList>>[number];

const rows = ref<Row[]>([]);
const stats = ref({ count: 0, bytes: 0, limitBytes: 0 });
const days = ref<Awaited<ReturnType<typeof ledgerDays>>>([]);
const total = ref({ lines: 0, chars: 0 });
const filter = ref('');
const search = ref('');
const loading = ref(false);
const confirmClear = ref(false);
const settings = useSettings();

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return rows.value.filter((row) => {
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
    // 四项各自兜底：本地数据库不可用时，别的数字照常显示
    const [list, stat, dayList, totals] = await Promise.all([
      cacheList().catch(() => [] as Row[]),
      cacheStats().catch(() => ({ count: 0, bytes: 0, limitBytes: 0 })),
      ledgerDays().catch(() => [] as Awaited<ReturnType<typeof ledgerDays>>),
      ledgerTotal().catch(() => ({ lines: 0, chars: 0 })),
    ]);
    rows.value = list;
    stats.value = stat;
    days.value = dayList;
    total.value = totals;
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
    const blob = await cacheBlob(row.key);
    if (!blob) return;
    const ext = (blob.type.split('/')[1] || 'mp3').replace('mpeg', 'mp3');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `voice-${row.key.slice(0, 8)}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  })();
}

async function remove(row: Row): Promise<void> {
  if (app.playing === row.key) stopAudio();
  await cacheRemove(row.key);
  rows.value = rows.value.filter((item) => item.key !== row.key);
  await reload();
}

async function clearAll(): Promise<void> {
  if (!confirmClear.value) {
    confirmClear.value = true;
    return;
  }
  confirmClear.value = false;
  stopAudio();
  await cacheClear();
  toast('success', '音频库已清空');
  await reload();
}

async function clearLedger(): Promise<void> {
  await ledgerClear();
  toast('success', '用量记录已清零');
  await reload();
}

function nameOf(id: string): string {
  return getEngine(id)?.name || id;
}

onMounted(reload);
</script>

<template>
  <!-- 四个数字 -->
  <div class="vv-metrics">
    <div class="vv-metric">
      <b>{{ stats.count }}</b>
      <span>条声音</span>
    </div>
    <div class="vv-metric">
      <b>{{ formatBytes(stats.bytes) }}</b>
      <span>占用{{ stats.limitBytes ? ` / ${formatBytes(stats.limitBytes)}` : '' }}</span>
    </div>
    <div class="vv-metric">
      <b>{{ total.lines }}</b>
      <span>累计句数</span>
    </div>
    <div class="vv-metric">
      <b>{{ total.chars }}</b>
      <span>累计字数</span>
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
      <select v-if="engines.length > 1" v-model="filter" class="vv-select" style="flex: 0 0 130px">
        <option value="">全部引擎</option>
        <option v-for="id in engines" :key="id" :value="id">{{ nameOf(id) }}</option>
      </select>
      <button class="vv-btn is-tiny" :disabled="loading" @click="reload">
        <Icon name="refresh" :size="12" />
        刷新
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
    <p>{{ rows.length ? '换个关键词，或把筛选切回全部引擎。' : '到「角色」页点一次生成，这里就会出现；同一句话不会重复计费。' }}</p>
  </div>

  <div v-else class="vv-list">
    <div v-for="row in filtered" :key="row.key" class="vv-list-row">
      <button class="vv-play" :class="{ 'is-on': app.playing === row.key }" :title="app.playing === row.key ? '停止' : '播放'" @click="play(row)">
        <Icon :name="app.playing === row.key ? 'stop' : 'play'" :size="12" />
      </button>
      <span class="vv-row-main vv-ellipsis" :title="row.meta.text">
        {{ excerpt(row.meta.text) }}
        <span class="vv-hint">
          · {{ nameOf(row.meta.engine) }}<template v-if="row.meta.model"> / {{ row.meta.model }}</template
          ><template v-if="row.meta.emotion"> · {{ row.meta.emotion }}</template>
        </span>
      </span>
      <span class="vv-hint vv-mono" style="white-space: nowrap">{{ formatBytes(row.size) }}</span>
      <span class="vv-hint" style="white-space: nowrap">{{ formatTime(row.at) }}</span>
      <button class="vv-btn is-tiny is-icon is-ghost" title="保存到本地" @click="download(row)">
        <Icon name="download" :size="12" />
      </button>
      <button class="vv-btn is-tiny is-icon is-ghost is-danger" title="删除这一条" @click="remove(row)">
        <Icon name="trash" :size="12" />
      </button>
    </div>
  </div>

  <!-- 用量 -->
  <div class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">用量</span>
      <span class="vv-card-sub">只统计新生成，缓存命中不算</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost is-danger" :disabled="!days.length" @click="clearLedger">清零</button>
    </div>
    <p v-if="!days.length" class="vv-hint">还没有记录。</p>
    <div v-for="day in days.slice(0, 30)" :key="day.day" class="vv-row">
      <span class="vv-row-label vv-mono" style="min-width: 92px">{{ day.day }}</span>
      <span class="vv-row-main vv-hint">
        <template v-for="(by, id) in day.byEngine" :key="id">{{ nameOf(String(id)) }} {{ by.lines }} 句 / {{ by.chars }} 字&nbsp;&nbsp;</template>
      </span>
      <span class="vv-hint" style="white-space: nowrap">{{ day.total.lines }} 句</span>
    </div>
    <p v-if="days.length > 30" class="vv-hint">只显示最近 30 天。</p>
  </div>
</template>
