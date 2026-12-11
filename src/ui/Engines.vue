<script setup lang="ts">
import { reactive } from 'vue';
import { listEngines, defaultsOf } from '@/engines';
import { cleanKey, keyTail, parseKeys } from '@/core/keys';
import { updateConnection } from '@/core/settings';
import { toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import Field from './Field.vue';
import Icon from './Icon.vue';

/**
 * 引擎页：一张卡片 = 一家服务。
 *
 * 卡片里的参数全部由 `EngineDef.groups` 声明式生成，所以这张页面**永远不用为新增引擎改代码**。
 * 版式：卡片头（状态点 + 名字 + 当前模型）→ 模型 / 密钥 / 中转 → 参数分组（可折叠）。
 */

const settings = useSettings();
const engines = listEngines();

const drafts = reactive<Record<string, string>>({});
const balances = reactive<Record<string, string>>({});
const busy = reactive<Record<string, string>>({});
const collapsed = reactive<Record<string, boolean>>({});

function connOf(id: string): Record<string, any> {
  return settings.value.connections[id] || {};
}

function ensureConn(id: string): void {
  if (settings.value.connections[id]) return;
  const def = engines.find((item) => item.id === id);
  if (!def) return;
  updateConnection(id, defaultsOf(def));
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
  const def = engines.find((item) => item.id === id);
  if (!def?.balance) return;
  busy[id] = 'balance';
  try {
    const conn = connOf(id);
    const key = conn.keys?.[Number(conn.current) || 0] || null;
    const result = await def.balance(conn, { key, keys: conn.keys || [] });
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

/** 卡片头上的状态点：配好了是绿的，缺密钥/参数不对是黄的，其余不亮。 */
function statusOf(id: string): 'ok' | 'warn' | '' {
  const def = engines.find((item) => item.id === id);
  if (!def) return '';
  const conn = connOf(id);
  const hasKeys = (conn.keys || []).length > 0;
  if (def.needsKey !== false && !hasKeys) return 'warn';
  try {
    if (def.validate?.(conn)) return 'warn';
  } catch {
    return 'warn';
  }
  return hasKeys || def.needsKey === false ? 'ok' : '';
}

function isCollapsed(id: string, groupId: string): boolean {
  // 默认展开第一组（常用设置），其余收起；用户点过的以用户为准
  const def = engines.find((item) => item.id === id);
  const first = def?.groups[0]?.id;
  const picked = collapsed[`${id}:${groupId}`];
  return typeof picked === 'boolean' ? picked : groupId !== first;
}

function toggleGroup(id: string, groupId: string): void {
  const key = `${id}:${groupId}`;
  collapsed[key] = !isCollapsed(id, groupId);
}
</script>

<template>
  <div v-for="def in engines" :key="def.id" class="vv-card">
    <div class="vv-card-head">
      <i class="vv-dot-status" :class="`is-${statusOf(def.id)}`" aria-hidden="true" />
      <span class="vv-card-title">{{ def.name }}</span>
      <span class="vv-badge vv-mono">{{ modelOf(def.id, def.defaultModel) }}</span>
      <span class="vv-spacer" />
      <a v-if="def.docs" class="vv-btn is-tiny is-icon is-ghost" :href="def.docs" target="_blank" rel="noreferrer" title="官方文档">
        <Icon name="external" :size="13" />
      </a>
      <button v-if="def.balance" class="vv-btn is-tiny" :disabled="busy[def.id] === 'balance'" @click="checkBalance(def.id)">
        <Icon name="wallet" :size="13" />
        {{ busy[def.id] === 'balance' ? '查询中' : '查余额' }}
      </button>
    </div>

    <p v-if="balances[def.id]" class="vv-hint">{{ balances[def.id] }}</p>

    <!-- 模型 -->
    <div class="vv-set-row">
      <div class="vv-set-text"><span>模型</span></div>
      <select class="vv-select" :value="modelOf(def.id, def.defaultModel)" @change="patch(def.id, 'model', ($event.target as HTMLSelectElement).value)">
        <option v-for="model in def.models" :key="model" :value="model">{{ model }}</option>
      </select>
    </div>

    <!-- 密钥 -->
    <div v-if="def.needsKey !== false" class="vv-set-row is-column">
      <div class="vv-set-text">
        <span>密钥</span>
        <small>一行一个，可以贴多把轮换；只用一把就贴一把</small>
      </div>
      <textarea
        class="vv-textarea"
        rows="2"
        spellcheck="false"
        placeholder="粘贴 API Key，粘贴后点「保存密钥」"
        v-model="drafts[def.id]"
      />
      <div class="vv-chips">
        <button class="vv-btn is-tiny is-primary" @click="saveKeys(def.id)">
          <Icon name="plus" :size="12" />
          保存密钥
        </button>
        <span class="vv-hint">已保存 {{ keyRows(def.id).length }} 把</span>
      </div>
      <div v-if="keyRows(def.id).length" class="vv-chips">
        <span
          v-for="row in keyRows(def.id)"
          :key="row.index"
          class="vv-chip"
          :class="{ 'is-on': row.current }"
          :title="row.current ? '正在用这把' : '点一下改用这把'"
          @click="!row.current && useThisKey(def.id, row.index)"
        >
          <Icon name="key" :size="11" />
          •••• {{ row.tail }}
          <b v-if="row.current" style="font-weight: 600">在用</b>
          <span class="vv-chip-x" title="删除这把" @click.stop="removeKey(def.id, row.index)">
            <Icon name="close" :size="10" />
          </span>
        </span>
      </div>
    </div>

    <!-- 中转（只有声明了 relay 的引擎显示） -->
    <template v-if="'relay' in connOf(def.id)">
      <div class="vv-set-row">
        <div class="vv-set-text">
          <span>中转地址</span>
          <small>留空 = 直连官方</small>
        </div>
        <input
          class="vv-input"
          :value="connOf(def.id).relay || ''"
          placeholder="留空 = 直连"
          @change="patch(def.id, 'relay', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div v-if="'relayApi' in connOf(def.id)" class="vv-set-row">
        <div class="vv-set-text"><span>中转接口格式</span></div>
        <select class="vv-select" :value="connOf(def.id).relayApi || 'fish'" @change="patch(def.id, 'relayApi', ($event.target as HTMLSelectElement).value)">
          <option value="fish">和官方一样</option>
          <option value="openai">OpenAI 格式（/v1/audio/speech）</option>
        </select>
      </div>
    </template>

    <!-- 参数分组 -->
    <div v-for="group in def.groups" :key="group.id" class="vv-group">
      <button
        class="vv-group-head"
        type="button"
        :aria-expanded="!isCollapsed(def.id, group.id)"
        @click="toggleGroup(def.id, group.id)"
      >
        <Icon name="chevronDown" :size="13" class="vv-chevron" :class="{ 'is-closed': isCollapsed(def.id, group.id) }" />
        <span>{{ group.title }}</span>
        <i />
        <span class="vv-hint">{{ group.fields.length }} 项</span>
      </button>
      <div v-if="!isCollapsed(def.id, group.id)" class="vv-set-group">
        <Field
          v-for="field in group.fields"
          :key="field.key"
          :field="field"
          :model-value="field.key in connOf(def.id) ? connOf(def.id)[field.key] : connOf(def.id).params?.[field.key]"
          @update="(value) => patch(def.id, field.key, value)"
        />
      </div>
    </div>
  </div>

  <p class="vv-hint" style="text-align: center; padding: 6px 0 0">
    参数改了立刻生效；同一句话、同一组参数只会生成一次，之后都走缓存。
  </p>
</template>
