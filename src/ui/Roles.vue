<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { audition, voiceStatus } from '@/core/tts';
import { listFavorites } from '@/core/voices';
import { currentCardId, currentCharacterName, currentChatId, getSTContext, hostDocument } from '@/core/env';
import { roleLayers, testLineFor, updateSettings, visibleRoles, type RoleBinding, type RoleScope } from '@/core/settings';
import { app, playBlob, stopAudio, toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import RoleEditor from './RoleEditor.vue';
import SheetSelect from './SheetSelect.vue';
import BatchBar from './BatchBar.vue';
import { useBatch } from './useBatch';
import Icon from './Icon.vue';

/**
 * 配音页：谁用哪把嗓子（WORK.md §6.6）。
 *
 * 版式（用户 2026-12-12 定）：
 * ```
 * [角色音色]                            [+ 添加]
 * 3 个人 · 2 个可以出声 · 点一个人改设置
 * ─────────────────────────────────────────
 * 郁森   female-shaonv · zh         角色  ✓   ▶  ›
 * 林晚   7f92f8af… · ja             聊天  !   ▶  ›
 * ```
 * 点一个人（或点「添加」）打开**全屏的角色设置页**（`RoleEditor.vue`）；
 * 行上的 ▶ 只是试听，不会进设置页。改设置必须点「保存」才落地。
 *
 * 列表**按当前现场解析**：同一个名字在聊天档 / 角色档 / 全局档里都有时，
 * 只显示生效的那一条（聊天 > 角色 > 全局），卡上标作用域徽章并提示它盖住了谁。
 */

const settings = useSettings();
const modalLayer = (hostDocument.querySelector('.vv-root') as HTMLElement | null) || hostDocument.body;
/** 收藏音色名称映射（engine|voice → 收藏夹里的名字），有收藏优先显示收藏名，不显示英文乱码 ID */
const favNames = ref<Map<string, string>>(new Map());

async function refreshFavNames(): Promise<void> {
  try {
    const all = await listFavorites();
    const map = new Map<string, string>();
    for (const row of all) {
      if (row.name) map.set(`${row.engine}|${row.voice}`, row.name);
    }
    favNames.value = map;
  } catch {
    /* ignore */
  }
}

function voiceLabel(role: RoleBinding): string {
  if (!role.voice) return '还没有选音色';
  return favNames.value.get(`${role.engine}|${role.voice}`) || role.voiceName || role.voice;
}

/** 当前现场：宿主的 chatId/cardId 不是 Vue 响应式对象，切聊天或打开面板时推一次 tick 强制重算 */
const contextTick = ref(0);
const where = computed(() => {
  void contextTick.value;
  return { cardId: currentCardId(), chatId: currentChatId() };
});
watch(
  () => app.open,
  (opened) => {
    if (opened) {
      contextTick.value += 1;
      void refreshFavNames();
    }
  },
);
let offChatChange: (() => void) | null = null;
onMounted(() => {
  void refreshFavNames();
  const ctx = getSTContext() as any;
  const eventName = ctx?.eventTypes?.CHAT_CHANGED;
  if (ctx?.eventSource?.on && typeof eventName === 'string') {
    const handler = (): void => {
      contextTick.value += 1;
    };
    const off = ctx.eventSource.on(eventName, handler);
    offChatChange = typeof off === 'function' ? off : () => ctx.eventSource.removeListener?.(eventName, handler);
  }
});
onBeforeUnmount(() => {
  offChatChange?.();
  offChatChange = null;
});
const list = computed(() => visibleRoles(where.value, settings.value.roles));
const readyCount = computed(() => list.value.filter((role) => voiceStatus(role.name).ready).length);

const editing = ref<{ role: RoleBinding; creating: boolean } | null>(null);
const busy = reactive<Record<string, string>>({});
/** 长按 / 点 ⋯ 打开的行内动作卡（试听 · 修改 · 删除）。不再用原生 confirm，也不再把"长按"直接等于删人 */
const menu = ref<{ role: RoleBinding; confirmDelete: boolean } | null>(null);
/** 搜索 + 筛选（照小手机的"搜索 + 计数 chips"） */
const query = ref('');
const filter = ref<'' | 'ready' | 'missing'>('');
/** 动作卡刚关掉的那一下不要顺带把编辑页打开 */
let suppressClick = 0;

const SCOPE_TEXT: Record<RoleScope, string> = { chat: '聊天', role: '角色', global: '全局' };

const missingCount = computed(() => list.value.filter((role) => !voiceStatus(role.name).ready).length);
const readyCountText = computed(() => list.value.length - missingCount.value);

/** 预计算每个角色的状态与音色显示名，避免勾选批量项时反复触发 voiceStatus/resolveRole 卡顿 */
const statusMap = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const role of list.value) {
    const status = voiceStatus(role.name);
    out[role.id] = status.ready ? '' : status.missing;
  }
  return out;
});

const voiceLabelMap = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const role of list.value) out[role.id] = voiceLabel(role);
  return out;
});

const layerHintText = computed(() => {
  const items: string[] = [];
  for (const role of list.value) {
    const hint = layerHint(role.name);
    if (hint) items.push(`${role.name}：${hint}`);
  }
  return items.join('；');
});

const filtered = computed(() => {
  const key = query.value.trim().toLowerCase();
  const sm = statusMap.value;
  const vm = voiceLabelMap.value;
  return list.value.filter((role) => {
    const missing = !!sm[role.id];
    if (filter.value === 'ready' && missing) return false;
    if (filter.value === 'missing' && !missing) return false;
    if (!key) return true;
    const haystack = `${role.name} ${role.alias} ${role.voice} ${vm[role.id] || ''} ${role.language}`.toLowerCase();
    return haystack.includes(key);
  });
});

function blank(): RoleBinding {
  const chatId = currentChatId();
  const cardId = currentCardId();
  const scope: RoleScope = chatId ? 'chat' : cardId ? 'role' : 'global';
  return {
    id: `role_${Date.now().toString(36)}`,
    name: currentCharacterName() || '',
    alias: '',
    scope,
    cardId: scope === 'role' ? cardId : '',
    chatId: scope === 'chat' ? chatId : '',
    engine: 'fish',
    model: '',
    voice: '',
    language: settings.value.general.defaultLanguage || 'zh',
    volume: 1,
    speed: 1,
    testLine: '',
    testEmotion: '',
    useTestLine: false,
  };
}

function openNew(): void {
  editing.value = { role: blank(), creating: true };
}

function openEdit(role: RoleBinding): void {
  editing.value = { role: { ...role }, creating: false };
}

/** 跳到某个人（顶栏那个下拉） */
function jumpTo(id: string): void {
  const role = list.value.find((item) => item.id === id);
  if (role) openEdit(role);
}

/** 弹窗里左右滑：切上一个人 / 下一个人（没保存的草稿会丢，这是有意的） */
function shiftRole(direction: number): void {
  const current = editing.value;
  if (!current || current.creating) return;
  const index = list.value.findIndex((role) => role.id === current.role.id);
  const next = list.value[index + direction];
  if (!next) {
    toast('info', direction < 0 ? '已经是第一个了' : '已经是最后一个了');
    return;
  }
  editing.value = { role: { ...next }, creating: false };
}

function closeEditor(): void {
  editing.value = null;
}

/** 同作用域算不算"同名冲突"：聊天档看聊天，角色档看角色卡，全局档两头都没有才算同一层 */
function clashes(a: RoleBinding, b: RoleBinding): boolean {
  if (a.name !== b.name || a.scope !== b.scope) return false;
  if (a.scope === 'chat') return String(a.chatId || '') === String(b.chatId || '');
  if (a.scope === 'role') return String(a.cardId || '') === String(b.cardId || '');
  return true;
}

function saveRole(next: RoleBinding): void {
  const current = editing.value;
  if (!current) return;
  const rows = [...settings.value.roles];
  const cleaned: RoleBinding = {
    ...next,
    // 归属标识在保存时补齐：选「聊天档」就绑到当前聊天，选「角色档」就绑到当前角色卡
    cardId: next.scope === 'role' ? next.cardId || currentCardId() : '',
    chatId: next.scope === 'chat' ? next.chatId || currentChatId() : '',
    // 手动配了音色就清掉「待配」；换了音色就不再算自动挑的
    needsVoice: !next.voice,
    autoVoice: next.voice === current.role.voice ? next.autoVoice === true : false,
    autoReason: next.voice === current.role.voice ? next.autoReason || '' : '',
  };

  // 同一个档位里不允许同名（不同档可以同名——那正是作用域存在的意义）
  const clash = rows.some((row) => row.id !== cleaned.id && clashes(row, cleaned));
  if (clash) {
    toast('warning', '同一个作用域里已经有同名的人了，换个作用域或换个名字');
    return;
  }

  const index = current.creating ? -1 : rows.findIndex((row) => row.id === cleaned.id);
  const scopeChanged = !current.creating && cleaned.scope !== current.role.scope;

  if (scopeChanged) {
    // 「改归属」不是改，是**复制一份**：原记录留给原来的范围，新记录按新范围生效
    rows.push({ ...cleaned, id: `role_${Date.now().toString(36)}` });
  } else if (index >= 0) {
    rows[index] = cleaned;
  } else {
    rows.push(cleaned);
  }

  updateSettings({ roles: rows });
  editing.value = null;
  toast('success', scopeChanged ? '已复制一份到新的作用域（原记录保留）' : '已保存');
}

function removeRole(id: string): void {
  updateSettings({ roles: settings.value.roles.filter((role) => role.id !== id) });
  editing.value = null;
  toast('info', '已删除');
}

function layerHint(name: string): string {
  const layers = roleLayers(name, settings.value.roles);
  if (layers.length < 2) return '';
  const winner = list.value.find((role) => role.name === name);
  const others = layers.filter((role) => role.id !== winner?.id).map((role) => `${SCOPE_TEXT[role.scope]}档`);
  return `这条盖住了${others.join('、')}的同名设置`;
}

async function previewRow(role: RoleBinding): Promise<void> {
  busy[role.id] = 'preview';
  try {
    const blob = await audition({
      engine: role.engine,
      model: role.model || undefined,
      voice: role.voice,
      language: role.language,
      speed: role.speed,
      volume: role.volume,
      text: (role.useTestLine && role.testLine.trim()) || testLineFor(role.language, settings.value.general.testLines),
    });
    await playBlob(blob, role.id, role.volume);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    busy[role.id] = '';
  }
}

/* ── 批量编辑（长按 / 顶栏多选 → 全选 / 反选 / 连选 / 转层级 / 调参数 / 删） ── */

const batch = useBatch(() => filtered.value.map((r) => r.id));
const batchConfirmDelete = ref(false);
watch(() => batch.count.value, () => {
  batchConfirmDelete.value = false;
});

function batchSetScope(scope: string): void {
  const target = (scope === 'chat' || scope === 'role' || scope === 'global' ? scope : 'chat') as RoleScope;
  const ids = new Set(batch.selectedList());
  if (!ids.size) return;
  const chatId = currentChatId();
  const cardId = currentCardId();
  const next = settings.value.roles.map((r) => {
    if (!ids.has(r.id)) return r;
    return {
      ...r,
      scope: target,
      cardId: target === 'role' ? r.cardId || cardId : '',
      chatId: target === 'chat' ? r.chatId || chatId : '',
    };
  });
  updateSettings({ roles: next });
  toast('success', `已将 ${ids.size} 个角色转换为「${SCOPE_TEXT[target]}」层级`);
}

function batchSetVolume(value: string): void {
  const vol = Number(value);
  const ids = new Set(batch.selectedList());
  if (!ids.size || !Number.isFinite(vol)) return;
  updateSettings({
    roles: settings.value.roles.map((r) => (ids.has(r.id) ? { ...r, volume: vol } : r)),
  });
  toast('success', `已将 ${ids.size} 个角色音量设为 ${Math.round(vol * 100)}%`);
}

function batchSetSpeed(value: string): void {
  const speed = Number(value);
  const ids = new Set(batch.selectedList());
  if (!ids.size || !Number.isFinite(speed)) return;
  updateSettings({
    roles: settings.value.roles.map((r) => (ids.has(r.id) ? { ...r, speed } : r)),
  });
  toast('success', `已将 ${ids.size} 个角色语速设为 ${speed.toFixed(2)}x`);
}

function batchSetLanguage(lang: string): void {
  const ids = new Set(batch.selectedList());
  if (!ids.size || !lang) return;
  updateSettings({
    roles: settings.value.roles.map((r) => (ids.has(r.id) ? { ...r, language: lang } : r)),
  });
  toast('success', `已将 ${ids.size} 个角色语种设为 ${lang}`);
}

function batchDeleteRoles(): void {
  const ids = new Set(batch.selectedList());
  if (!ids.size) return;
  if (!batchConfirmDelete.value) {
    batchConfirmDelete.value = true;
    return;
  }
  batchConfirmDelete.value = false;
  updateSettings({ roles: settings.value.roles.filter((r) => !ids.has(r.id)) });
  toast('success', `已删除 ${ids.size} 个角色`);
  batch.exit();
}

function openMenu(role: RoleBinding): void {
  suppressClick = Date.now() + 420;
  menu.value = { role, confirmDelete: false };
}

function closeMenu(): void {
  suppressClick = Date.now() + 320;
  menu.value = null;
}

/** 点行：多选模式下切换勾选（支持 Shift/连选）；普通模式下打开编辑页 */
function onRowClick(role: RoleBinding, event?: MouseEvent | KeyboardEvent): void {
  if (Date.now() < suppressClick || batch.shouldSuppressClick()) return;
  if (batch.active.value) {
    batch.toggle(role.id, event);
    return;
  }
  openEdit(role);
}

function menuPreview(): void {
  const role = menu.value?.role;
  if (!role) return;
  void previewRow(role);
}

function menuEdit(): void {
  const role = menu.value?.role;
  closeMenu();
  if (role) openEdit(role);
}

function menuDelete(): void {
  const current = menu.value;
  if (!current) return;
  if (!current.confirmDelete) {
    current.confirmDelete = true;
    return;
  }
  removeRole(current.role.id);
  closeMenu();
}

function initialOf(name: string): string {
  return String(name || '?').trim().slice(0, 1).toUpperCase();
}
</script>

<template>
  <!-- 顶部：一个小条 + 一行小字备注 -->
  <div class="vv-card is-bar">
    <div class="vv-bar">
      <span class="vv-bar-title">角色音色</span>
      <span class="vv-spacer" />
      <SheetSelect
        v-if="list.length > 1"
        compact
        title="跳到某个人"
        placeholder="跳到…"
        :model-value="''"
        :options="list.map((role) => ({ value: role.id, label: role.name, hint: SCOPE_TEXT[role.scope] }))"
        @update="jumpTo"
      />
      <button
        v-if="list.length"
        class="vv-btn is-tiny"
        :class="{ 'is-primary': batch.active.value }"
        title="批量编辑（也可长按任意角色行进入）"
        @click="batch.active.value ? batch.exit() : batch.enter()"
      >
        <Icon name="checklist" :size="12" />
        {{ batch.active.value ? '退出多选' : '多选' }}
      </button>
      <button class="vv-btn is-tiny is-primary" @click="openNew">
        <Icon name="plus" :size="12" />
        添加
      </button>
    </div>
    <p class="vv-hint">
      {{ list.length }} 个人 · {{ readyCount }} 个可以出声 · {{ batch.active.value ? '点行勾选，支持全选 / 反选 / 连选' : '点一个人改设置，长按可进入批量编辑' }}
    </p>
  </div>

  <!-- 找人：搜索 + 计数筛选（人多了才出现） -->
  <div v-if="list.length > 3" class="vv-card">
    <div class="vv-chips">
      <input v-model="query" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="搜名字 / 别名 / 音色" />
    </div>
    <div class="vv-chips" style="padding-top: 8px">
      <button class="vv-btn is-tiny" :class="{ 'is-primary': filter === '' }" @click="filter = ''">全部 · {{ list.length }}</button>
      <button class="vv-btn is-tiny" :class="{ 'is-primary': filter === 'ready' }" @click="filter = 'ready'">
        可以出声 · {{ readyCountText }}
      </button>
      <button class="vv-btn is-tiny" :class="{ 'is-primary': filter === 'missing' }" @click="filter = 'missing'">
        待配音 · {{ missingCount }}
      </button>
    </div>
  </div>

  <!-- 空状态 -->
  <div v-if="!list.length" class="vv-empty">
    <span class="vv-empty-icon"><Icon name="users" :size="22" /></span>
    <h3>还没有绑定任何角色</h3>
    <p>点右上角「添加」建一个人，再给它选音色。相册留声、正文配音都靠这里的绑定找人。</p>
  </div>

  <!-- 列表 -->
  <div v-else class="vv-card" style="padding: 4px 12px">
    <p v-if="!filtered.length" class="vv-hint" style="padding: 10px 2px">没有符合条件的人，换个搜索词或把筛选切回「全部」。</p>
    <div
      v-for="role in filtered"
      :key="role.id"
      class="vv-role-row"
      :class="{ 'is-batch-on': batch.active.value, 'is-selected': batch.active.value && batch.isSelected(role.id) }"
      role="button"
      tabindex="0"
      @click="onRowClick(role, $event)"
      @keydown.enter="onRowClick(role, $event)"
      @contextmenu.prevent
      @touchstart.passive="batch.startPress(role.id, $event)"
      @touchmove.passive="batch.movePress($event)"
      @touchend="batch.endPress()"
      @touchcancel="batch.endPress()"
      @mousedown="batch.startPress(role.id, $event)"
      @mousemove="batch.movePress($event)"
      @mouseup="batch.endPress()"
      @mouseleave="batch.endPress()"
    >
      <span v-if="batch.active.value" class="vv-check" :class="{ 'is-on': batch.isSelected(role.id) }" aria-hidden="true">
        <Icon v-if="batch.isSelected(role.id)" name="check" :size="12" />
      </span>
      <span class="vv-avatar">{{ initialOf(role.name) }}</span>
      <span class="vv-role-main">
        <span class="vv-role-line1">
          <span class="vv-role-name">{{ role.name }}</span>
          <em v-if="role.alias" class="vv-role-alias">@{{ role.alias }}</em>
          <span class="vv-role-sub" :style="statusMap[role.id] ? 'color: var(--vv-warn)' : ''">
            {{ statusMap[role.id] || `${voiceLabelMap[role.id]} · ${role.language}` }}
          </span>
        </span>
        <span class="vv-role-tags">
          <span class="vv-scope" :class="`is-${role.scope}`">{{ SCOPE_TEXT[role.scope] }}</span>
          <span v-if="role.needsVoice" class="vv-badge is-warn" title="标注时自动建的角色，去给它选一个音色">待配</span>
          <span v-else-if="role.autoVoice" class="vv-badge" title="音色是 AI 自动挑的，不满意可以换">自动挑的</span>
          <span v-if="!statusMap[role.id]" class="vv-badge is-ok"><Icon name="check" :size="10" />可以出声</span>
        </span>
      </span>
      <button
        class="vv-btn is-tiny is-icon"
        :disabled="busy[role.id] === 'preview'"
        title="试听（念设置里这个语种那一句）"
        @click.stop="previewRow(role)"
      >
        <Icon :name="busy[role.id] === 'preview' ? 'clock' : 'play'" :size="12" />
      </button>
      <button class="vv-btn is-tiny is-icon is-ghost" title="更多：试听 / 修改 / 删除（长按这一行也一样）" @click.stop="openMenu(role)">
        <Icon name="sliders" :size="12" />
      </button>
      <Icon name="chevronRight" :size="14" class="vv-role-go" />
    </div>
  </div>

  <!-- 行内动作卡：Teleport 到 .vv-root 避免被 .vv-body-inner 的 transform 裁切错位 -->
  <Teleport :to="modalLayer">
    <div v-if="menu" class="vv-modal-wrap" @click.self="closeMenu">
      <div class="vv-action-card">
        <div class="vv-card-head">
          <span class="vv-card-title">{{ menu.role.name }}</span>
          <span class="vv-scope" :class="`is-${menu.role.scope}`">{{ SCOPE_TEXT[menu.role.scope] }}</span>
          <span class="vv-spacer" />
          <button class="vv-btn is-icon is-ghost" title="关闭" @click="closeMenu">
            <Icon name="close" :size="14" />
          </button>
        </div>
        <p class="vv-hint">{{ statusMap[menu.role.id] || `${voiceLabelMap[menu.role.id]} · ${menu.role.language}` }}</p>
        <button class="vv-btn" @click="menuPreview">
          <Icon name="play" :size="12" />
          试听这一句
        </button>
        <button class="vv-btn" @click="menuEdit">
          <Icon name="sliders" :size="12" />
          修改设置
        </button>
        <button class="vv-btn is-ghost is-danger" @click="menuDelete">
          <Icon name="trash" :size="12" />
          {{ menu.confirmDelete ? '再点一次：真的删掉' : '删除这个人' }}
        </button>
        <p class="vv-hint">删除只影响这一档的记录，用着它的角色不受影响。</p>
      </div>
    </div>
  </Teleport>

  <p v-if="layerHintText" class="vv-hint" style="padding: 4px 4px 0">
    <Icon name="info" :size="11" />
    {{ layerHintText }}
  </p>

  <!-- 批量操作悬浮底栏 -->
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
    <SheetSelect
      compact
      title="批量转换层级"
      placeholder="转层级…"
      :model-value="''"
      :options="[
        { value: 'chat', label: '聊天层级', hint: '只属于当前这份聊天' },
        { value: 'role', label: '角色层级', hint: '属于当前角色卡的所有聊天' },
        { value: 'global', label: '全局层级', hint: '所有角色卡与聊天通用' },
      ]"
      @update="batchSetScope"
    />
    <SheetSelect
      compact
      title="批量设置音量"
      placeholder="音量…"
      :model-value="''"
      :options="[
        { value: '0.5', label: '50%' },
        { value: '0.75', label: '75%' },
        { value: '1', label: '100%（默认）' },
        { value: '1.25', label: '125%' },
        { value: '1.5', label: '150%' },
        { value: '1.8', label: '180%' },
        { value: '2', label: '200%' },
      ]"
      @update="batchSetVolume"
    />
    <SheetSelect
      compact
      title="批量设置语速"
      placeholder="语速…"
      :model-value="''"
      :options="[
        { value: '0.8', label: '0.80x' },
        { value: '0.9', label: '0.90x' },
        { value: '1', label: '1.00x（默认）' },
        { value: '1.1', label: '1.10x' },
        { value: '1.2', label: '1.20x' },
      ]"
      @update="batchSetSpeed"
    />
    <SheetSelect
      compact
      title="批量设置语种"
      placeholder="语种…"
      :model-value="''"
      :options="[
        { value: 'zh', label: '中文 (zh)' },
        { value: 'ja', label: '日语 (ja)' },
        { value: 'en', label: '英语 (en)' },
        { value: 'ko', label: '韩语 (ko)' },
        { value: 'yue', label: '粤语 (yue)' },
      ]"
      @update="batchSetLanguage"
    />
    <span class="vv-spacer" />
    <button
      type="button"
      class="vv-btn is-tiny is-danger"
      :disabled="!batch.count.value"
      @click="batchDeleteRoles"
    >
      <Icon name="trash" :size="12" />
      {{ batchConfirmDelete ? `确认删 ${batch.count.value} 个` : '删除' }}
    </button>
  </BatchBar>

  <!-- 全屏角色设置 -->
  <RoleEditor
    v-if="editing"
    :key="editing.role.id"
    :role="editing.role"
    :creating="editing.creating"
    @close="closeEditor"
    @save="saveRole"
    @sibling="shiftRole"
    @remove="removeRole"
  />

  <div v-if="app.playing" class="vv-card is-playing">
    <div class="vv-bar">
      <span class="vv-busy"><i class="vv-dot" />正在播放</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost" @click="stopAudio">
        <Icon name="stop" :size="11" />
        停止
      </button>
    </div>
  </div>
</template>
