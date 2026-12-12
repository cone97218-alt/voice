<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { defaultsOf, getEngine, listEngines, syncCustomEngines, unregisterEngine } from '@/engines';
import { cleanKey, keyTail, parseKeys } from '@/core/keys';
import {
  addCustomChannel,
  newCustomChannel,
  removeCustomChannel,
  updateConnection,
  updateCustomChannel,
  type CustomChannel,
} from '@/core/settings';
import { httpReason, request } from '@/core/http';
import { refusedKeys } from '@/core/tts';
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

/** 界面上真正给配置的引擎。其余官方引擎一律当壳子排着，等点名再做。 */
const VISIBLE = new Set(['fish', 'elevenlabs', 'mimo', 'doubao']);

/** 自定义渠道的 id 前缀（`ch_`），和官方引擎区分开 */
const isCustomChannel = (id: string): boolean => id.startsWith('ch_');

type Channel = { id: string; name: string; scope: string; soon: boolean; note: string; docs?: string };

const channels = computed<Channel[]>(() => {
  const defs = listEngines();
  const official: Channel[] = defs
    .filter((def) => !isCustomChannel(def.id))
    .map((def) => ({
      id: def.id,
      name: def.name,
      scope: '官方',
      soon: !VISIBLE.has(def.id),
      note: VISIBLE.has(def.id)
        ? `${def.name} 官方接口${def.docs ? '，有文档' : ''}`
        : '引擎已经就绪，界面上暂时不露出（只留接口和注册位）',
      docs: def.docs,
    }));
  const custom: Channel[] = defs
    .filter((def) => isCustomChannel(def.id))
    .map((def) => {
      const row = channelOf(def.id);
      return {
        id: def.id,
        name: def.name,
        scope: '自定义',
        soon: false,
        note: `${row?.api === 'fish' ? 'Fish' : 'OpenAI'} 兼容${row?.base ? ` · ${row.base}` : ' · 还没填地址'}`,
      };
    });
  return [...official, ...custom];
});

function channelOf(id: string): CustomChannel | undefined {
  return (settings.value.customChannels || []).find((channel) => channel.id === id);
}

/* ── 自定义渠道的增 / 改 / 删（§6.5） ─────────────────────────────── */

function addChannel(): void {
  const channel = newCustomChannel(`自定义渠道 ${(settings.value.customChannels || []).length + 1}`);
  addCustomChannel(channel);
  syncCustomEngines();
  pickId.value = channel.id;
  toast('info', '新建好了，先填接口地址和密钥');
}

function patchChannel(id: string, patch: Partial<CustomChannel>): void {
  updateCustomChannel(id, patch);
  // 连接配置也跟着改：relay 就是根地址，模型同源
  if (patch.base !== undefined) updateConnection(id, { relay: patch.base });
  if (patch.model !== undefined) updateConnection(id, { model: patch.model });
  syncCustomEngines();
}

function removeChannel(id: string): void {
  removeCustomChannel(id);
  unregisterEngine(id);
  syncCustomEngines();
  if (pickId.value === id) pickId.value = 'fish';
  toast('info', '已删掉这个渠道');
}

onMounted(() => {
  // 进来先对齐一次：设置里有几条自定义渠道，注册表里就该有几家
  syncCustomEngines();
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
/** 测通结果 / 请求预览开关 */
const probes = reactive<Record<string, string>>({});
const previews = reactive<Record<string, boolean>>({});
/** 折叠区（密钥 / 中转 / 参数分组）：默认全收起，配一次管很久的东西不占地方 */
const open = reactive<Record<string, boolean>>({});

function isOpen(key: string): boolean {
  return open[key] === true;
}

function toggle(key: string): void {
  open[key] = !isOpen(key);
}

/** 参数分组：第一条默认展开，其余收起；点过的以用户为准 */
function groupOpen(id: string, index: number): boolean {
  const picked = open[`g:${id}`];
  return typeof picked === 'boolean' ? picked : index === 0;
}

function toggleGroup(id: string, index: number): void {
  open[`g:${id}`] = !groupOpen(id, index);
}

const groups = computed(() => def.value?.groups || []);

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

/** 密钥打码：预览里不能把真 key 露出来 */
function maskIn(text: string, conn: Record<string, any>): string {
  let out = text;
  for (const key of (conn.keys || []) as string[]) {
    if (key) out = out.split(key).join(`••••${keyTail(cleanKey(key))}`);
  }
  return out;
}

/** 这一家现在会发出去的请求（预览用；密钥已打码） */
function previewOf(id: string): string {
  const target = getEngine(id);
  if (!target) return '';
  try {
    const conn = connOf(id);
    const key = conn.keys?.[Number(conn.current) || 0] || null;
    const built = target.build(conn, { text: '（这里是要念的台词）', voice: '（音色 ID）', model: conn.model || target.defaultModel }, key);
    const shown = {
      url: built.url,
      method: built.method,
      headers: built.headers,
      body: built.body ? maskIn(String(built.body), conn) : undefined,
      format: built.format,
    };
    return maskIn(JSON.stringify(shown, null, 2), conn);
  } catch (error) {
    return `拼不出请求：${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * 测通：发一个最小请求探一下通不通。
 * 判读照 WORK.md §6.8：**有回应就算通**（400/422 说明地址和鉴权链路是活的），
 * 只有网络层失败（跨域 / DNS / 超时）才算不通。不扣费（400 不会被计费）。
 */
async function probe(id: string): Promise<void> {
  const target = getEngine(id);
  if (!target) return;
  busy[id] = 'probe';
  try {
    const conn = connOf(id);
    const key = conn.keys?.[Number(conn.current) || 0] || null;
    const built = target.build(conn, { text: '测试', voice: 'probe', model: conn.model || target.defaultModel }, key);
    const response = await request(built.url, { method: built.method, headers: built.headers, body: built.body });
    probes[id] = response.ok
      ? '通了：服务器直接返回了音频'
      : `通了：服务器回了 ${response.status}（${httpReason(response.status)}）。这是**预期的**——测通故意发一个占位音色的空请求，服务器拒掉它（400/422）就说明地址和鉴权链路是活的；真正能不能出声看下面「查余额」和角色页的试听。`;
  } catch (error) {
    probes[id] = `不通：${error instanceof Error ? error.message : String(error)}（多半是地址不对 / 跨域被拦 / 没有网络）`;
  } finally {
    busy[id] = '';
  }
}

function keyRows(id: string): Array<{ key: string; index: number; tail: string; current: boolean; refused: boolean }> {
  const conn = connOf(id);
  const keys: string[] = Array.isArray(conn.keys) ? conn.keys : [];
  const current = Number(conn.current) || 0;
  const refused = new Set(refusedKeys(id));
  return keys.map((key, index) => ({
    key,
    index,
    tail: keyTail(cleanKey(key)),
    current: index === current,
    refused: refused.has(key),
  }));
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
  <!-- 渠道：标题 + 下拉框占满整行；说明小字放在这行下面 -->
  <div class="vv-card">
    <div class="vv-set-row">
      <div class="vv-set-text"><span>渠道</span></div>
      <SheetSelect :model-value="pickId" :options="pickOptions" title="选择渠道" @update="(value) => (pickId = value)" />
    </div>
    <div class="vv-chips" style="padding-top: 6px">
      <span class="vv-hint" style="flex: 1 1 auto">{{ pick?.scope }} · {{ pick?.note }}</span>
      <button class="vv-btn is-tiny is-ghost" title="新建一个自定义渠道（中转 / 反代 / 兼容站）" @click="addChannel">
        <Icon name="plus" :size="12" />
        渠道
      </button>
    </div>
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
          class="vv-btn is-tiny is-icon"
          title="查余额"
          :disabled="busy[pickId] === 'balance'"
          @click="checkBalance(pickId)"
        >
          <Icon :name="busy[pickId] === 'balance' ? 'clock' : 'wallet'" :size="13" />
        </button>
        <button class="vv-btn is-tiny is-icon is-ghost" title="测通：发一个最小请求看链路通不通" :disabled="busy[pickId] === 'probe'" @click="probe(pickId)">
          <Icon :name="busy[pickId] === 'probe' ? 'clock' : 'alert'" :size="13" />
        </button>
        <button
          class="vv-btn is-tiny is-icon is-ghost"
          :title="previews[pickId] ? '收起请求预览' : '请求预览：看会发出去什么'"
          @click="previews[pickId] = !previews[pickId]"
        >
          <Icon name="copy" :size="13" />
        </button>
      </div>

      <p v-if="balances[pickId]" class="vv-hint">{{ balances[pickId] }}</p>
      <p v-if="probes[pickId]" class="vv-hint">{{ probes[pickId] }}</p>
      <pre v-if="previews[pickId]" class="vv-json">{{ previewOf(pickId) }}</pre>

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

      <!-- 自定义渠道自己的身份信息：名字 / 地址 / 接口格式 / 默认模型 -->
      <template v-if="isCustomChannel(pickId)">
        <div class="vv-set-row">
          <div class="vv-set-text"><span>渠道名</span><small>只是显示用，方便你认</small></div>
          <input class="vv-input" :value="channelOf(pickId)?.name || ''" @change="patchChannel(pickId, { name: ($event.target as HTMLInputElement).value.trim() || '自定义渠道' })" />
        </div>
        <div class="vv-set-row">
          <div class="vv-set-text"><span>接口地址</span><small>根地址，不带 /v1/audio/speech</small></div>
          <input class="vv-input" :value="channelOf(pickId)?.base || ''" placeholder="https://api.example.com" @change="patchChannel(pickId, { base: ($event.target as HTMLInputElement).value.trim() })" />
        </div>
        <div class="vv-set-row is-inline">
          <div class="vv-set-text"><span>接口格式</span></div>
          <SheetSelect
            title="接口格式"
            :model-value="channelOf(pickId)?.api || 'openai'"
            :options="[
              { value: 'openai', label: 'OpenAI 兼容', hint: '/v1/audio/speech' },
              { value: 'fish', label: 'Fish 兼容', hint: '/v1/tts' },
            ]"
            @update="(value) => patchChannel(pickId, { api: value as 'openai' | 'fish' })"
          />
        </div>
        <div class="vv-set-row">
          <div class="vv-set-text"><span>默认模型</span><small>角色里还能单独覆盖</small></div>
          <input class="vv-input" :value="channelOf(pickId)?.model || ''" placeholder="tts-1 / s2.1-pro …" @change="patchChannel(pickId, { model: ($event.target as HTMLInputElement).value.trim() })" />
        </div>
        <div class="vv-chips is-right" style="padding-top: 6px">
          <button class="vv-btn is-tiny is-ghost is-danger" title="删掉这个渠道" @click="removeChannel(pickId)">
            <Icon name="trash" :size="12" />
            删除渠道
          </button>
        </div>
      </template>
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
            <div class="vv-chips is-right">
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
                :class="{ 'is-on': row.current, 'is-warn': row.refused }"
                :title="row.refused ? '这把刚被服务拒过（冷却中，10 分钟后自动恢复）' : row.current ? '正在用这把' : '点一下改用这把'"
                @click="!row.current && useThisKey(pickId, row.index)"
              >
                <Icon name="key" :size="11" />
                •••• {{ row.tail }}
                <b v-if="row.current" style="font-weight: 600">在用</b>
                <b v-else-if="row.refused" style="font-weight: 600; color: #d78074">被拒</b>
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

    <!-- 参数：三个分组，一个框里的三条折叠条（用户 2026-12-12 改） -->
    <div class="vv-card">
      <template v-for="(group, index) in groups" :key="group.id">
        <button
          class="vv-group-head"
          type="button"
          :aria-expanded="groupOpen(group.id, index)"
          @click="toggleGroup(group.id, index)"
        >
          <Icon name="chevronDown" :size="13" class="vv-chevron" :class="{ 'is-closed': !groupOpen(group.id, index) }" />
          <span>{{ group.title }}</span>
          <i />
          <span class="vv-hint">{{ group.fields.length }} 项</span>
        </button>
        <div v-if="groupOpen(group.id, index)" class="vv-set-group">
          <Field
            v-for="field in group.fields"
            :key="field.key"
            :field="field"
            :model-value="field.key in connOf(pickId) ? connOf(pickId)[field.key] : connOf(pickId).params?.[field.key]"
            @update="(value) => patch(pickId, field.key, value)"
          />
        </div>
      </template>
      <p v-if="!groups.length" class="vv-hint">这家引擎没有可调的参数。</p>
    </div>

    <p class="vv-hint" style="text-align: center; padding: 6px 0 0">
      参数改了立刻生效；同一句话、同一组参数只会生成一次，之后都走缓存。
    </p>
  </template>
</template>
