<script setup lang="ts">
import { computed, reactive } from 'vue';
import { listEngines, defaultsOf } from '@/engines';
import { cleanKey, keyTail, parseKeys } from '@/core/keys';
import { updateConnection } from '@/core/settings';
import { toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import Field from './Field.vue';

/**
 * 引擎页：一张卡片 = 一家服务。
 *
 * 卡片里的参数全部由 `EngineDef.groups` 声明式生成，所以这张页面**永远不用为新增引擎改代码**。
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

const keyRows = computed(() => (id: string) => {
  const conn = connOf(id);
  const keys: string[] = Array.isArray(conn.keys) ? conn.keys : [];
  const current = Number(conn.current) || 0;
  return keys.map((key, index) => ({ key, index, tail: keyTail(cleanKey(key)), current: index === current }));
});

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
  <div class="vv-card" v-for="def in engines" :key="def.id">
    <div class="vv-card-head">
      <span class="vv-card-title">{{ def.name }}</span>
      <span class="vv-card-sub">{{ def.id }}</span>
      <span class="vv-spacer" />
      <a v-if="def.docs" class="vv-hint" :href="def.docs" target="_blank" rel="noreferrer">文档</a>
      <button class="vv-btn is-tiny" :disabled="busy[def.id] === 'balance'" @click="checkBalance(def.id)">
        {{ busy[def.id] === 'balance' ? '查询中…' : '查余额' }}
      </button>
    </div>

    <div v-if="balances[def.id]" class="vv-hint">{{ balances[def.id] }}</div>

    <!-- 模型 -->
    <div class="vv-field">
      <label>模型</label>
      <select class="vv-select" :value="connOf(def.id).model || def.defaultModel" @change="patch(def.id, 'model', ($event.target as HTMLSelectElement).value)">
        <option v-for="model in def.models" :key="model" :value="model">{{ model }}</option>
      </select>
    </div>

    <!-- 密钥 -->
    <div class="vv-field" v-if="def.needsKey !== false">
      <label>密钥</label>
      <div>
        <textarea
          class="vv-textarea"
          rows="2"
          placeholder="粘贴 API Key，一行一个；粘贴后点「保存密钥」"
          v-model="drafts[def.id]"
        />
        <div class="vv-chips" style="margin-top: 8px">
          <button class="vv-btn is-tiny" @click="saveKeys(def.id)">保存密钥</button>
          <span class="vv-hint">已保存 {{ keyRows(def.id).length }} 个</span>
        </div>
        <div v-for="row in keyRows(def.id)" :key="row.index" class="vv-row">
          <span class="vv-row-main vv-ellipsis" style="font-family: var(--vv-mono); font-size: 12px">
            •••• {{ row.tail }}
            <span v-if="row.current" style="color: var(--vv-accent)"> · 正在用</span>
          </span>
          <button v-if="!row.current" class="vv-btn is-tiny is-ghost" @click="useThisKey(def.id, row.index)">用这个</button>
          <button class="vv-btn is-tiny is-ghost is-danger" @click="removeKey(def.id, row.index)">删除</button>
        </div>
      </div>
    </div>

    <!-- 中转（只有声明了 relay 的引擎显示） -->
    <template v-if="'relay' in connOf(def.id)">
      <div class="vv-field">
        <label>中转地址</label>
        <input
          class="vv-input"
          :value="connOf(def.id).relay || ''"
          placeholder="留空 = 直连"
          @change="patch(def.id, 'relay', ($event.target as HTMLInputElement).value)"
        />
      </div>
      <div class="vv-field" v-if="'relayApi' in connOf(def.id)">
        <label>中转接口格式</label>
        <select class="vv-select" :value="connOf(def.id).relayApi || 'fish'" @change="patch(def.id, 'relayApi', ($event.target as HTMLSelectElement).value)">
          <option value="fish">和官方一样</option>
          <option value="openai">OpenAI 格式（/v1/audio/speech）</option>
        </select>
      </div>
    </template>

    <!-- 参数分组 -->
    <div v-for="group in def.groups" :key="group.id">
      <div class="vv-row" style="cursor: pointer" @click="toggleGroup(def.id, group.id)">
        <span class="vv-row-main" style="font-size: 12.5px; color: var(--vv-dim)">{{ group.title }}</span>
        <span class="vv-hint">{{ isCollapsed(def.id, group.id) ? '展开' : '收起' }}</span>
      </div>
      <div v-if="!isCollapsed(def.id, group.id)">
        <Field
          v-for="field in group.fields"
          :key="field.key"
          :field="field"
          :model-value="field.key in connOf(def.id) ? connOf(def.id)[field.key] : connOf(def.id).params?.[field.key]"
          @update="(value) => patch(def.id, field.key, value)"
        />
        <p v-for="field in group.fields.filter((f) => f.help)" :key="`h-${field.key}`" class="vv-hint">
          {{ field.label }}：{{ field.help }}
        </p>
      </div>
    </div>
  </div>
</template>
