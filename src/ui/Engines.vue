<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { defaultsOf, getEngine, listEngines } from '@/engines';
import { cleanKey, keyTail, parseKeys } from '@/core/keys';
import { updateConnection } from '@/core/settings';
import { toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import Field from './Field.vue';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';
import type { PickOption } from './pick';

/**
 * 引擎页（WORK.md §6.5）。
 *
 * 版式定于 2026-12-12（用户要求）：**渠道是一排并列的选项，用下拉选，不要一页上摊开一排折叠条。**
 *
 * ```
 * [渠道]  Fish Audio ▾        官方渠道 · 已配 2 把密钥
 * ───────────────────────────────────────────────
 * 模型 / 密钥池 / 中转                       ← 选中那家的连接配置
 * [常用] [音频输出] [更多生成]                ← 参数用分段切换，不是折叠条
 * ```
 *
 * 只做 Fish Audio：其余已经注册的引擎（现在是 MiniMax）和「自定义渠道」一起排在下拉里，
 * 但是**壳子**——点进去只有一句说明，没有任何控件。这样"加一家引擎"永远只是
 * 「写一个引擎文件 + 注册一行」，界面按白名单露出（见 VISIBLE）。
 */

const settings = useSettings();

/** 界面上真正给配置的引擎。其余一律当壳子排着，等点名再做。 */
const VISIBLE = new Set(['fish']);

/** 壳子：没有对应引擎的渠道（自定义中转 / 反代 / 兼容站），后面单独做。 */
const SHELLS: Array<{ id: string; name: string; note: string }> = [
  { id: 'custom', name: '自定义渠道', note: '中转 / 反代 / 第三方兼容站，接口定稿后再做' },
];

type Channel = { id: string; name: string; scope: string; soon: boolean; note: string; docs?: string };

const channels = computed<Channel[]>(() => {
  const official: Channel[] = listEngines().map((def) => ({
    id: def.id,
    name: def.name,
    scope: '官方',
    soon: !VISIBLE.has(def.id),
    note: VISIBLE.has(def.id)
      ? `官方接口${def.docs ? ' · 有文档' : ''}`
      : '引擎已经就绪，界面上暂时不露出（只留接口和注册位）',
    docs: def.docs,
  }));
  const custom: Channel[] = SHELLS.map((shell) => ({
    id: shell.id,
    name: shell.name,
    scope: '自定义',
    soon: true,
    note: shell.note,
  }));
  return [...official, ...custom];
});

const pickId = ref('fish');
const pick = computed(() => channels.value.find((item) => item.id === pickId.value) || channels.value[0]);

const pickOptions = computed<PickOption[]>(() =>
  channels.value.map((item) => ({ value: item.id, label: item.name, hint: item.scope, badge: item.soon ? '建设中' : '' })),
);

const def = computed(() => getEngine(pick.value?.id || ''));
const shell = computed(() => !def.value || pick.value?.soon === true);

const drafts = reactive<Record<string, string>>({});
const balances = reactive<Record<string, string>>({});
const busy = reactive<Record<string, string>>({});
/** 参数分段：'' = 用第一组 */
const segment = ref('');
/** 折叠区（密钥 / 中转）：默认全收起，配一次管很久的东西不占地方 */
const open = reactive<Record<string, boolean>>({});

function isOpen(key: string): boolean {
  return open[key] === true;
}

function toggle(key: string): void {
  open[key] = !isOpen(key);
}

const groups = computed(() => def.value?.groups || []);
const activeGroup = computed(() => {
  const list = groups.value;
  if (!list.length) return null;
  return list.find((group) => group.id === segment.value) || list[0];
});

function connOf(id: string): Record<string, any> {
  return settings.value.connections[id] || {};
}

function ensureConn(id: string): void {
  if (settings.value.connections[id]) return;
  const target = getEngine(id);
  if (!target) return;
  updateConnection(id, defaultsOf(target));
}

function patch(id: string, key: string, value: unknown): void {
  ensureConn(id);
  const conn = connOf(id);
  // 引擎参数统一放在 params 下面；密钥、模型、中转这些是平级的
  const target = key in conn || ['relay', 'relayApi'].includes(key) ? { [key]: value } : { params: { ...(conn.params || {}), [key]: value } };
  updateConnection(id, target);
}

function saveKeys(id: string): void {
  const raw = drafts[id] || '';
  if (!raw.trim()) return;
  try {
    const incoming = parseKeys(raw);
    const conn = connOf(id);
    const merged = [...new Set([...(conn.keys || []), ...incoming])];
    updateConnection(id, { keys: merged, current: Math.min(Number(conn.current) || 0, merged.length - 1) });
    drafts[id] = '';
    toast('success', `已保存 ${incoming.length} 个密钥`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function removeKey(id: string, index: number): void {
  const conn = connOf(id);
  const keys = [...(conn.keys || [])];
  keys.splice(index, 1);
  updateConnection(id, { keys, current: Math.min(Number(conn.current) || 0, Math.max(0, keys.length - 1)) });
}

function useThisKey(id: string, index: number): void {
  updateConnection(id, { current: index });
  toast('info', '已改用这个密钥');
}

async function checkBalance(id: string): Promise<void> {
  const target = getEngine(id);
  if (!target?.balance) return;
  busy[id] = 'balance';
  try {
    const conn = connOf(id);
    const key = conn.keys?.[Number(conn.current) || 0] || null;
    const result = await target.balance(conn, { key, keys: conn.keys || [] });
    balances[id] = result.text;
  } catch (error) {
    balances[id] = error instanceof Error ? error.message : String(error);
  } finally {
    busy[id] = '';
  }
}

function keyRows(id: string): Array<{ key: string; index: number; tail: string; current: boolean }> {
  const conn = connOf(id);
  const keys: string[] = Array.isArray(conn.keys) ? conn.keys : [];
  const current = Number(conn.current) || 0;
  return keys.map((key, index) => ({ key, index, tail: keyTail(cleanKey(key)), current: index === current }));
}

function modelOf(id: string, fallback: string): string {
  return connOf(id).model || fallback;
}

/** 状态点：配好了是绿的，缺密钥/参数不对是黄的。 */
function statusOf(id: string): 'ok' | 'warn' | '' {
  const target = getEngine(id);
  if (!target) return '';
  const conn = connOf(id);
  const hasKeys = (conn.keys || []).length > 0;
  if (target.needsKey !== false && !hasKeys) return 'warn';
  try {
    if (target.validate?.(conn)) return 'warn';
  } catch {
    return 'warn';
  }
  return hasKeys || target.needsKey === false ? 'ok' : '';
}

const modelOptions = computed(() =>
  (def.value?.models || []).map((model) => ({ value: model, label: model, badge: model === def.value?.defaultModel ? '默认' : '' })),
);

const relayApiOptions: PickOption[] = [
  { value: 'fish', label: '和官方一样', hint: '中转实现的是 Fish 的接口' },
  { value: 'openai', label: 'OpenAI 格式', hint: '/v1/audio/speech' },
];
</script>

<template>
  <!-- 渠道：一行，下拉选（不占一整块地方） -->
  <div class="vv-card">
    <div class="vv-set-row">
      <div class="vv-set-text">
        <span>渠道</span>
        <small>{{ pick?.scope }} · {{ channels.length }} 个</small>
      </div>
      <SheetSelect :model-value="pickId" :options="pickOptions" title="选择渠道" @update="(value) => (pickId = value)" />
    </div>
    <p class="vv-hint" style="padding-top: 8px">{{ pick?.note }}</p>
  </div>

  <!-- 壳子：占位置，不给控件 -->
  <div v-if="shell" class="vv-empty">
    <span class="vv-empty-icon"><Icon name="layers" :size="22" /></span>
    <h3>{{ pick?.name }} 还没做界面</h3>
    <p>它的位置先留在这儿。现在要配音，请在上面的下拉里切回 Fish Audio。</p>
  </div>

  <template v-else>
    <!-- 连接：模型 / 密钥 / 中转 -->
    <div class="vv-card">
      <div class="vv-card-head">
        <i class="vv-dot-status" :class="`is-${statusOf(pickId)}`" aria-hidden="true" />
        <span class="vv-card-title">{{ pick?.name }}</span>
        <span class="vv-badge vv-mono">{{ modelOf(pickId, def?.defaultModel || '') }}</span>
        <span class="vv-spacer" />
        <a v-if="pick?.docs" class="vv-btn is-tiny is-icon is-ghost" :href="pick.docs" target="_blank" rel="noreferrer" title="官方文档">
          <Icon name="external" :size="13" />
        </a>
        <button
          v-if="def?.balance"
          class="vv-btn is-tiny"
          :disabled="busy[pickId] === 'balance'"
          @click="checkBalance(pickId)"
        >
          <Icon name="wallet" :size="13" />
          {{ busy[pickId] === 'balance' ? '查询中' : '查余额' }}
        </button>
      </div>

      <p v-if="balances[pickId]" class="vv-hint">{{ balances[pickId] }}</p>

      <div class="vv-set-row">
        <div class="vv-set-text"><span>模型</span></div>
        <SheetSelect
          compact
          title="选择模型"
          :model-value="modelOf(pickId, def?.defaultModel || '')"
          :options="modelOptions"
          @update="(value) => patch(pickId, 'model', value)"
        />
      </div>

      <!-- 密钥：低频（配一次管半年），默认收起 -->
      <template v-if="def?.needsKey !== false">
        <button class="vv-group-head" type="button" :aria-expanded="isOpen('keys')" @click="toggle('keys')">
          <Icon name="chevronDown" :size="13" class="vv-chevron" :class="{ 'is-closed': !isOpen('keys') }" />
          <span>密钥</span>
          <i />
          <span class="vv-hint">{{ keyRows(pickId).length ? `已保存 ${keyRows(pickId).length} 把` : '还没有密钥' }}</span>
        </button>
        <div v-if="isOpen('keys')" class="vv-set-group">
          <div class="vv-set-row is-column">
            <div class="vv-set-text"><small>一行一个，可以贴多把轮换；只用一把就贴一把</small></div>
            <textarea
              class="vv-textarea"
              rows="2"
              spellcheck="false"
              placeholder="粘贴 API Key，粘贴后点「保存密钥」"
              v-model="drafts[pickId]"
            />
            <div class="vv-chips">
              <button class="vv-btn is-tiny is-primary" @click="saveKeys(pickId)">
                <Icon name="plus" :size="12" />
                保存密钥
              </button>
            </div>
            <div v-if="keyRows(pickId).length" class="vv-chips">
              <span
                v-for="row in keyRows(pickId)"
                :key="row.index"
                class="vv-chip"
                :class="{ 'is-on': row.current }"
                :title="row.current ? '正在用这把' : '点一下改用这把'"
                @click="!row.current && useThisKey(pickId, row.index)"
              >
                <Icon name="key" :size="11" />
                •••• {{ row.tail }}
                <b v-if="row.current" style="font-weight: 600">在用</b>
                <span class="vv-chip-x" title="删除这把" @click.stop="removeKey(pickId, row.index)">
                  <Icon name="close" :size="10" />
                </span>
              </span>
            </div>
          </div>
        </div>
      </template>

      <!-- 中转：更低频，默认收起 -->
      <template v-if="'relay' in connOf(pickId)">
        <button class="vv-group-head" type="button" :aria-expanded="isOpen('relay')" @click="toggle('relay')">
          <Icon name="chevronDown" :size="13" class="vv-chevron" :class="{ 'is-closed': !isOpen('relay') }" />
          <span>中转</span>
          <i />
          <span class="vv-hint">{{ connOf(pickId).relay ? '已填中转地址' : '直连官方' }}</span>
        </button>
        <div v-if="isOpen('relay')" class="vv-set-group">
          <div class="vv-set-row is-column">
            <div class="vv-set-text">
              <span>中转地址</span>
              <small>留空 = 直连官方</small>
            </div>
            <input
              class="vv-input"
              :value="connOf(pickId).relay || ''"
              placeholder="留空 = 直连"
              @change="patch(pickId, 'relay', ($event.target as HTMLInputElement).value)"
            />
          </div>
          <div v-if="'relayApi' in connOf(pickId)" class="vv-set-row">
            <div class="vv-set-text"><span>接口格式</span></div>
            <SheetSelect
              compact
              title="中转接口格式"
              :model-value="connOf(pickId).relayApi || 'fish'"
              :options="relayApiOptions"
              @update="(value) => patch(pickId, 'relayApi', value)"
            />
          </div>
        </div>
      </template>
    </div>

    <!-- 参数：分段切换，不是一页上的折叠条 -->
    <div class="vv-card">
      <div v-if="groups.length > 1" class="vv-seg" role="tablist">
        <button
          v-for="group in groups"
          :key="group.id"
          type="button"
          role="tab"
          class="vv-seg-item"
          :class="{ 'is-on': activeGroup?.id === group.id }"
          :aria-selected="activeGroup?.id === group.id"
          @click="segment = group.id"
        >
          {{ group.title }}
        </button>
      </div>
      <div v-else-if="groups.length === 1" class="vv-section" style="margin: 0 0 4px">
        <span>{{ groups[0].title }}</span>
        <i />
      </div>

      <div v-if="activeGroup" class="vv-set-group">
        <Field
          v-for="field in activeGroup.fields"
          :key="field.key"
          :field="field"
          :model-value="field.key in connOf(pickId) ? connOf(pickId)[field.key] : connOf(pickId).params?.[field.key]"
          @update="(value) => patch(pickId, field.key, value)"
        />
      </div>
      <p v-else class="vv-hint">这家引擎没有可调的参数。</p>
    </div>

    <p class="vv-hint" style="text-align: center; padding: 6px 0 0">
      参数改了立刻生效；同一句话、同一组参数只会生成一次，之后都走缓存。
    </p>
  </template>
</template>
