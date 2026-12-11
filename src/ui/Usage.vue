<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { getEngine } from '@/engines';
import { ledgerClear, ledgerDays, ledgerTotal } from '@/core/ledger';
import { toast } from '@/state/app';
import Icon from './Icon.vue';

/**
 * 用量弹层的内容：累计两个数字 + 按天、按引擎的明细。
 * 原来塞在音频页底部，按准则（docs/DESIGN-RULES.md §10）单独拎出来，从顶栏「用量」图标打开。
 */

type Day = Awaited<ReturnType<typeof ledgerDays>>[number];

const days = ref<Day[]>([]);
const total = ref({ lines: 0, chars: 0 });
const confirmClear = ref(false);
const loading = ref(false);

async function reload(): Promise<void> {
  loading.value = true;
  try {
    const [dayList, totals] = await Promise.all([
      ledgerDays().catch(() => [] as Day[]),
      ledgerTotal().catch(() => ({ lines: 0, chars: 0 })),
    ]);
    days.value = dayList;
    total.value = totals;
  } finally {
    loading.value = false;
  }
}

async function clearLedger(): Promise<void> {
  if (!confirmClear.value) {
    confirmClear.value = true;
    return;
  }
  confirmClear.value = false;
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
  <!-- 累计两个数字 -->
  <div class="vv-metrics">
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
    <div class="vv-card-head">
      <span class="vv-card-title">用量</span>
      <span class="vv-card-sub">只统计新生成，缓存命中不算</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost is-danger" :disabled="!days.length" @click="clearLedger">
        {{ confirmClear ? '再点一次确认' : '清零' }}
      </button>
    </div>
    <p v-if="!days.length" class="vv-hint">{{ loading ? '读取中…' : '还没有记录。' }}</p>
    <div v-for="day in days.slice(0, 30)" :key="day.day" class="vv-row">
      <span class="vv-row-label vv-mono" style="min-width: 92px">{{ day.day }}</span>
      <span class="vv-row-main vv-hint">
        <template v-for="(by, id) in day.byEngine" :key="id">{{ nameOf(String(id)) }} {{ by.lines }} 句 / {{ by.chars }} 字&nbsp;&nbsp;</template>
      </span>
      <span class="vv-hint" style="white-space: nowrap">{{ day.total.lines }} 句</span>
    </div>
    <p v-if="days.length > 30" class="vv-hint">只显示最近 30 天。</p>
    <p class="vv-hint" style="margin-top: 8px">
      <Icon name="info" :size="12" /> 想导出自己的数据，去「音频」页。
    </p>
  </div>
</template>
