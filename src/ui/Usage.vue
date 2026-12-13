<script setup lang="ts">
import { ref } from 'vue';
import { getEngine } from '@/engines';
import { getSettings } from '@/core/settings';
import { ledgerClear, ledgerDays, ledgerTotal } from '@/core/ledger';
import { usedChannels } from '@/core/used';
import { toast } from '@/state/app';
import type { Balance } from '@/engines/types';
import Icon from './Icon.vue';
import { formatTime } from './format';

/**
 * 用量弹层的内容（WORK.md §6.12）：**渠道余额 + 累计数字 + 按天明细**。
 *
 * 余额这一块只列"真用过"的渠道（用户 2026-12-12 的要求）：
 * 用了 Fish 生成语音、用了 ElevenLabs 生成音效 → 这两家都出现；
 * 填了密钥却一次没用过的渠道不出现，免得一屏余额全是 0 或全是报错。
 * 「用过」由 core/used.ts 记（合成 / 试听 / 生成音效成功时各记一次），
 * 老版本没有这份记录，所以再从账本里补一遍引擎名，升级后立刻就有余额看。
 */

type Day = Awaited<ReturnType<typeof ledgerDays>>[number];

interface ChannelRow {
  engine: string;
  name: string;
  /** voice / sfx */
  kinds: string[];
  at: number;
  state: '' | 'loading' | 'done' | 'error';
  text: string;
  extra: string;
}

const days = ref<Day[]>([]);
const total = ref({ lines: 0, chars: 0 });
const channels = ref<ChannelRow[]>([]);
const confirmClear = ref(false);
const loading = ref(false);
const refreshing = ref(false);
const refreshed = ref(0);

const KIND_TEXT: Record<string, string> = { voice: '语音', sfx: '音效' };

function kindText(kinds: string[]): string {
  const list = kinds.map((kind) => KIND_TEXT[kind] || kind).filter(Boolean);
  return list.length ? list.join(' · ') : '用过';
}

/** 余额附注：档位 / 状态 / 什么时候重置 */
function balanceExtra(result: Balance): string {
  const parts: string[] = [];
  if (result.tier) parts.push(`档位 ${result.tier}`);
  if (result.status && result.status !== 'active') parts.push(result.status);
  if (result.resetAt) parts.push(`下个周期 ${formatTime(result.resetAt)}`);
  return parts.join(' · ');
}

/**
 * 要显示哪些渠道：用过的 ∪ 账本里出现过的，去掉"这家引擎根本没有余额接口"的。
 * 已经查到的结果原地保留（刷新时不会闪一下空白）。
 */
function collectChannels(dayList: Day[]): void {
  const seen = new Map<string, { kinds: string[]; at: number }>();
  for (const row of usedChannels()) seen.set(row.engine, { kinds: [...row.kinds], at: row.at });
  for (const day of dayList) {
    for (const id of Object.keys(day.byEngine || {})) {
      const old = seen.get(id);
      if (!old) {
        seen.set(id, { kinds: ['voice'], at: new Date(`${day.day}T00:00:00`).getTime() || 0 });
      } else if (!old.kinds.includes('voice')) {
        old.kinds.push('voice');
      }
    }
  }

  const rows: ChannelRow[] = [];
  for (const [engine, info] of seen) {
    const def = getEngine(engine);
    if (!def?.balance) continue;
    const old = channels.value.find((row) => row.engine === engine);
    rows.push({
      engine,
      name: def.name,
      kinds: info.kinds,
      at: info.at,
      state: old?.state === 'done' || old?.state === 'error' ? old.state : '',
      text: old?.text || '',
      extra: old?.extra || '',
    });
  }
  rows.sort((a, b) => b.at - a.at);
  channels.value = rows;
}

/**
 * 逐家查余额。各自失败各自显示（Fish 的密钥缺 billing:read 就是这种情况：
 * 只有那一条报错，别的渠道照样显示）。最后都查完才更新时间戳。
 */
async function loadBalances(): Promise<void> {
  if (!channels.value.length) return;
  refreshing.value = true;
  const settings = getSettings();
  await Promise.all(
    channels.value.map(async (row) => {
      const def = getEngine(row.engine);
      if (!def?.balance) return;
      row.state = 'loading';
      try {
        const conn = settings.connections[row.engine] || {};
        const key = conn.keys?.[Number(conn.current) || 0] || null;
        const result = await def.balance(conn, { key, keys: conn.keys || [] });
        row.text = result.text;
        row.extra = balanceExtra(result);
        row.state = 'done';
      } catch (error) {
        row.text = error instanceof Error ? error.message : String(error);
        row.extra = '';
        row.state = 'error';
      }
    }),
  );
  refreshed.value = Date.now();
  refreshing.value = false;
}

async function reload(): Promise<void> {
  loading.value = true;
  try {
    const [dayList, totals] = await Promise.all([
      ledgerDays().catch(() => [] as Day[]),
      ledgerTotal().catch(() => ({ lines: 0, chars: 0 })),
    ]);
    days.value = dayList;
    total.value = totals;
    collectChannels(dayList);
  } finally {
    loading.value = false;
  }
  // 打开这一页就是来看余额的，所以每次都顺手查一遍（查到之前会显示"读取中"）
  await loadBalances();
}

async function clearLedger(): Promise<void> {
  if (!confirmClear.value) {
    confirmClear.value = true;
    return;
  }
  confirmClear.value = false;
  try {
    await ledgerClear();
    toast('success', '用量记录已清零');
    await reload();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function nameOf(id: string): string {
  return getEngine(id)?.name || id;
}

void reload();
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

  <!-- 渠道余额：只列真用过的渠道 -->
  <div class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">渠道余额</span>
      <span class="vv-card-sub">{{ refreshed ? `上次刷新 ${formatTime(refreshed)}` : '只列用过的渠道' }}</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost" :disabled="refreshing || !channels.length" title="重新查一遍余额" @click="loadBalances">
        <Icon :name="refreshing ? 'clock' : 'refresh'" :size="12" />
        {{ refreshing ? '查询中' : '刷新' }}
      </button>
    </div>

    <p v-if="!channels.length" class="vv-hint">
      还没有用过任何渠道。生成一段语音或一个音效之后，这里就会列出它们的余额（没用过的不占位子）。
    </p>

    <div v-for="row in channels" :key="row.engine" class="vv-row">
      <span class="vv-row-label" style="min-width: 92px">{{ row.name }}</span>
      <span class="vv-row-main">
        <span v-if="row.state === 'loading'" class="vv-hint">读取中…</span>
        <span v-else-if="row.state === 'error'" class="vv-hint" style="color: var(--vv-warn)">{{ row.text }}</span>
        <template v-else>
          {{ row.text }}
          <small v-if="row.extra" class="vv-hint"> · {{ row.extra }}</small>
        </template>
      </span>
      <span class="vv-badge">{{ kindText(row.kinds) }}</span>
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
