<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { getEngine, listEngines } from '@/engines';
import { audition } from '@/core/tts';
import { testLineFor } from '@/core/settings';
import {
  AGES,
  GENDERS,
  addFavorite,
  listFavorites,
  removeFavorite,
  saveFavorite,
  voiceAges,
  voiceEngines,
  voiceGenders,
  voiceGroups,
  voiceLangs,
  type FavoriteVoice,
} from '@/core/voices';
import { app, playBlob, stopAudio, toast } from '@/state/app';
import { hostDocument } from '@/core/env';
import { downloadBlob } from '@/core/zip';
import { useSettings } from '@/state/useSettings';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';
import BatchBar from './BatchBar.vue';
import { useBatch } from './useBatch';

/**
 * 音色页（WORK.md §6.7）：两个分段——**全部音色** / **音色库**。
 *
 * 版式是"列表 + 就地展开"，**不用弹窗**（用户 2026-12-12 定）：
 * 弹窗在手机上又要算宽高、又要盖一层遮罩，还容易和角色弹窗抢样式；
 * 就地展开没有这些问题——点哪行就在哪行下面长出一块表单，收起来就没了。
 *
 * - 全部音色：选引擎 + 搜索，每行能试听、能收藏；**收藏后自动跳到音色库并展开这一行**。
 * - 音色库：默认**不分组**（选了筛选才在顶上出现表头：`ZH` / 分组名 / `# 标签`）；
 *   筛选是四个并排下拉（引擎 / 语种 / 标签 / 分组），不用打字。
 * - 编辑表单所有字段都"标题在上、控件在下、占满整行"，不会再出现左右错位。
 */

const settings = useSettings();
const engines = computed(() => listEngines().filter((def) => def.voices));

const tab = ref<'all' | 'library'>('all');
const engineId = ref('fish');
const query = ref('');
const loading = ref(false);
const busy = reactive<Record<string, string>>({});

const rows = ref<Array<{ id: string; name: string; info?: string }>>([]);
const favorites = ref<FavoriteVoice[]>([]);
const favQuery = ref('');
const engineFilter = ref('');
const langFilter = ref('');
const groupFilter = ref('');
const genderFilter = ref('');
const ageFilter = ref('');
const limit = ref(60);

/** 正在展开编辑的那一条；`freshId` = 刚收藏进来的（多一行提示） */
const editing = ref('');
const freshId = ref('');
const confirmDelete = ref('');
/** 新建分组 / 新建标签的临时输入 */
const groupDraftFor = ref('');
const groupDraft = ref('');

const shown = computed(() => filteredFavorites.value.slice(0, limit.value));

const engineName = (id: string): string => getEngine(id)?.name || id;

const engineOptions = computed(() => [
  { value: '', label: '引擎' },
  ...voiceEngines(favorites.value).map((id) => ({ value: id, label: engineName(id) })),
]);
const langOptions = computed(() => [
  { value: '', label: '语种' },
  ...voiceLangs(favorites.value).map((lang) => ({ value: lang, label: lang.toUpperCase() })),
]);
const groupOptions = computed(() => [
  { value: '', label: '分组' },
  ...voiceGroups(favorites.value).map((group) => ({ value: group, label: group })),
]);
const genderOptions = computed(() => [
  { value: '', label: '性别' },
  ...GENDERS.filter(([id]) => voiceGenders(favorites.value).includes(id)).map(([id, label]) => ({ value: id, label })),
]);
const ageOptions = computed(() => [
  { value: '', label: '年龄' },
  ...AGES.filter(([id]) => voiceAges(favorites.value).includes(id)).map(([id, label]) => ({ value: id, label })),
]);

/** 编辑表单里用的选项（不带"全部"那一项） */
const editGroupOptions = computed(() => [{ value: '', label: '不分组' }, ...voiceGroups(favorites.value).map((group) => ({ value: group, label: group }))]);
const editLangOptions = computed(() => {
  const common = ['zh', 'en', 'ja', 'ko', 'yue'];
  return [{ value: '', label: '不指定' }, ...[...new Set([...voiceLangs(favorites.value), ...common])].map((lang) => ({ value: lang, label: lang }))];
});
const editGenderOptions = computed(() => [{ value: '', label: '不指定' }, ...GENDERS.map(([id, label]) => ({ value: id, label }))]);
const editAgeOptions = computed(() => [{ value: '', label: '不指定' }, ...AGES.map(([id, label]) => ({ value: id, label }))]);
const roleOptions = computed(() => {
  const names = [...new Set(settings.value.roles.map((role) => role.name).filter(Boolean))];
  return [{ value: '', label: '谁都能用（进随机库）' }, ...names.map((name) => ({ value: name, label: `${name} 专用` }))];
});

const filteredFavorites = computed(() => {
  const key = favQuery.value.trim().toLowerCase();
  return favorites.value.filter((row) => {
    if (engineFilter.value && row.engine !== engineFilter.value) return false;
    if (langFilter.value && row.lang !== langFilter.value) return false;
    if (groupFilter.value && String(row.group || '') !== groupFilter.value) return false;
    if (genderFilter.value && row.gender !== genderFilter.value) return false;
    if (ageFilter.value && row.age !== ageFilter.value) return false;
    if (!key) return true;
    return [row.name, row.voice, row.note, row.tags.join(' '), row.source, row.group].some((text) =>
      String(text || '').toLowerCase().includes(key),
    );
  });
});

const headerText = computed(() => {
  if (langFilter.value) return langFilter.value.toUpperCase();
  if (groupFilter.value) return groupFilter.value;
  if (engineFilter.value) return engineName(engineFilter.value);
  return '';
});

const filterCount = computed(
  () => [engineFilter.value, langFilter.value, groupFilter.value, genderFilter.value, ageFilter.value].filter(Boolean).length,
);

const previewText = computed(() => testLineFor(settings.value.general.defaultLanguage, settings.value.general.testLines));

/* ── 音色库批量编辑（长按 / 多选 → 改分组 / 语种 / 性别 / 年龄 / 解除独占 / 删） ── */

const batch = useBatch(() => filteredFavorites.value.map((r) => r.id));
const batchConfirmDelete = ref(false);
watch(() => batch.count.value, () => {
  batchConfirmDelete.value = false;
});
watch(tab, () => {
  if (batch.active.value) batch.exit();
});

function onFavRowClick(row: FavoriteVoice, event: MouseEvent): void {
  if (batch.shouldSuppressClick()) return;
  if (batch.active.value) {
    batch.toggle(row.id, event);
    return;
  }
}

async function batchPatchFavorites(patch: Partial<FavoriteVoice>, label: string): Promise<void> {
  const ids = new Set(batch.selectedList());
  if (!ids.size) return;
  const targets = favorites.value.filter((r) => ids.has(r.id));
  try {
    for (const row of targets) {
      await saveFavorite({ ...row, ...patch });
    }
    await reload();
    toast('success', `已更新 ${targets.length} 个音色的${label}`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

async function batchDeleteFavorites(): Promise<void> {
  const ids = batch.selectedList();
  if (!ids.length) return;
  if (!batchConfirmDelete.value) {
    batchConfirmDelete.value = true;
    return;
  }
  batchConfirmDelete.value = false;
  try {
    for (const id of ids) {
      await removeFavorite(id);
    }
    if (ids.includes(editing.value)) editing.value = '';
    await reload();
    toast('success', `已删除 ${ids.length} 个音色收藏`);
    batch.exit();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function initialOf(name: string): string {
  return String(name || '?').trim().slice(0, 1).toUpperCase();
}

async function reload(): Promise<void> {
  favorites.value = await listFavorites();
}

async function loadVoices(): Promise<void> {
  const def = getEngine(engineId.value);
  if (!def?.voices) {
    toast('warning', '这家引擎没有音色列表');
    return;
  }
  loading.value = true;
  try {
    const conn = settings.value.connections[engineId.value] || {};
    const key = conn.keys?.[Number(conn.current) || 0] || null;
    const list = await def.voices(conn, { key, keys: conn.keys || [] }, query.value.trim());
    rows.value = list;
    if (!list.length) toast('warning', '没有读到音色，检查密钥或中转');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    loading.value = false;
  }
}

async function auditionOne(target: { engine: string; voice: string; lang?: string; id?: string }): Promise<void> {
  const id = target.id || `${target.engine}:${target.voice}`;
  busy[id] = 'play';
  try {
    const blob = await audition({
      engine: target.engine,
      voice: target.voice,
      language: target.lang || settings.value.general.defaultLanguage,
      text: previewText.value,
    });
    await playBlob(blob, id);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    busy[id] = '';
  }
}

/** 收藏：写进库 → 跳到音色库 → 立刻展开这一行的编辑表单 */
async function favorite(item: { id: string; name: string; info?: string }): Promise<void> {
  const engine = engineId.value;
  const voice = item.id;
  try {
    const existed = favorites.value.some((row) => row.engine === engine && row.voice === voice);
    const row = await addFavorite({
      engine,
      voice,
      source: item.name,
      name: item.name,
      lang: settings.value.general.defaultLanguage,
    });
    await reload();
    tab.value = 'library';
    clearFilters();
    openEditor(row.id, !existed);
    if (existed) toast('info', '这个音色已经在库里了，直接改就行');
    else toast('success', '已收藏，下面把名字和标签补一下');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function isFavorite(voice: string): boolean {
  return favorites.value.some((row) => row.engine === engineId.value && row.voice === voice);
}

function openEditor(id: string, fresh = false): void {
  editing.value = id;
  freshId.value = fresh ? id : '';
  confirmDelete.value = '';
  groupDraftFor.value = '';
  void nextTick(() => {
    // 面板挂在宿主页面上，所以要查宿主的 document（iframe 的 document 是空的）
    const element = hostDocument.querySelector(`[data-fav-id="${id}"]`);
    element?.scrollIntoView({ block: 'nearest' });
  });
}

async function saveRow(row: FavoriteVoice, patch: Partial<FavoriteVoice>): Promise<void> {
  Object.assign(row, patch);
  try {
    await saveFavorite(row);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function commitGroup(row: FavoriteVoice): void {
  const value = groupDraft.value.trim();
  groupDraft.value = '';
  groupDraftFor.value = '';
  if (value) void saveRow(row, { group: value });
}

function attachRefAudio(row: FavoriteVoice, event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    toast('warning', '参考音频不要超过 10MB');
    return;
  }
  void saveRow(row, { refAudio: file, refAudioName: file.name });
}

async function drop(id: string): Promise<void> {
  try {
    await removeFavorite(id);
    if (editing.value === id) editing.value = '';
    await reload();
    toast('info', '已从音色库删除');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

/** 音色库导出 / 导入（只导文字信息） */
function exportLibrary(): void {
  const rowsOut = favorites.value.map(({ refAudio, ...rest }) => rest);
  const text = JSON.stringify({ kind: 'voice-library', version: 2, rows: rowsOut }, null, 2);
  downloadBlob(new Blob([text], { type: 'application/json' }), 'voice-library.json');
  toast('success', `已导出 ${rowsOut.length} 条`);
}

async function importLibrary(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const list: any[] = Array.isArray(parsed?.rows) ? parsed.rows : [];
    if (!list.length) throw new Error('这个文件里没有音色');
    let imported = 0;
    for (const raw of list) {
      if (!raw?.engine || !raw?.voice) continue;
      await saveFavorite({
        id: `${raw.engine}:${raw.voice}`,
        engine: String(raw.engine),
        voice: String(raw.voice),
        source: String(raw.source || ''),
        name: String(raw.name || raw.voice),
        note: String(raw.note || ''),
        tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
        lang: String(raw.lang || ''),
        group: String(raw.group || ''),
        gender: String(raw.gender || ''),
        age: String(raw.age || ''),
        exclusiveTo: String(raw.exclusiveTo || ''),
        at: Number(raw.at) || Date.now(),
      });
      imported += 1;
    }
    await reload();
    toast('success', `导入 ${imported} 条`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function clearFilters(): void {
  engineFilter.value = '';
  langFilter.value = '';
  groupFilter.value = '';
  genderFilter.value = '';
  ageFilter.value = '';
  favQuery.value = '';
  limit.value = 60;
}

/** 别的页面（角色弹窗里顺手收藏）把 id 放在 app.voiceEdit 上，这里读一次就展开 */
watch(
  () => app.voiceEdit,
  async (id) => {
    if (!id) return;
    app.voiceEdit = '';
    await reload();
    tab.value = 'library';
    clearFilters();
    openEditor(id, true);
  },
  { immediate: true },
);

onMounted(() => {
  void reload();
});
</script>

<template>
  <div class="vv-card is-bar">
    <div class="vv-bar">
      <span class="vv-bar-title">音色</span>
      <span class="vv-spacer" />
      <div class="vv-seg" style="margin: 0">
        <button class="vv-seg-item" :class="{ 'is-on': tab === 'all' }" @click="tab = 'all'">全部音色</button>
        <button class="vv-seg-item" :class="{ 'is-on': tab === 'library' }" @click="((tab = 'library'), reload())">
          音色库 {{ favorites.length ? favorites.length : '' }}
        </button>
      </div>
    </div>
  </div>

  <!-- 全部音色 -->
  <template v-if="tab === 'all'">
    <div class="vv-card">
      <div class="vv-set-row is-inline">
        <div class="vv-set-text"><span>引擎</span></div>
        <SheetSelect
          title="选择引擎"
          :model-value="engineId"
          :options="engines.map((def) => ({ value: def.id, label: def.name }))"
          @update="((engineId = $event), (rows = []))"
        />
      </div>
      <div class="vv-chips" style="padding-top: 8px">
        <input v-model="query" class="vv-input" placeholder="搜索音色名或 ID，回车检索" @keydown.enter="loadVoices" />
        <button class="vv-btn is-tiny" :disabled="loading" @click="loadVoices">
          <Icon :name="loading ? 'clock' : 'search'" :size="12" />
          {{ loading ? '读取中' : '读取音色' }}
        </button>
      </div>
      <p class="vv-hint" style="padding-top: 6px">
        {{ rows.length ? `${rows.length} 个音色` : '点「读取音色」从这家引擎拉一次（Fish 不需要密钥也能读）' }}
      </p>
    </div>

    <div v-if="rows.length" class="vv-card" style="padding: 4px 10px">
      <div v-for="item in rows" :key="item.id" class="vv-role-row">
        <span class="vv-avatar">{{ initialOf(item.name) }}</span>
        <span class="vv-role-main">
          <span class="vv-role-name">{{ item.name }}</span>
          <span class="vv-hint vv-ellipsis">{{ item.info || item.id }}</span>
        </span>
        <button class="vv-btn is-icon is-ghost" :disabled="busy[`${engineId}:${item.id}`] === 'play'" title="试听" @click.stop="auditionOne({ engine: engineId, voice: item.id })">
          <Icon :name="busy[`${engineId}:${item.id}`] === 'play' ? 'clock' : 'play'" :size="14" />
        </button>
        <button
          class="vv-btn is-icon"
          :class="{ 'is-ghost': isFavorite(item.id) }"
          :title="isFavorite(item.id) ? '已收藏（打开编辑）' : '收藏并编辑'"
          @click.stop="favorite(item)"
        >
          <Icon :name="isFavorite(item.id) ? 'check' : 'plus'" :size="14" />
        </button>
      </div>
    </div>
  </template>

  <!-- 音色库 -->
  <template v-else>
    <div class="vv-card">
      <div class="vv-chips">
        <input v-model="favQuery" class="vv-input" placeholder="搜索名字、备注、标签" />
      </div>
      <!-- 六个筛选下拉：两行各三个（性别 / 年龄是 v0.3.0 内置的固定项） -->
      <div class="vv-chips is-nowrap vv-filter-row" style="padding-top: 8px">
        <SheetSelect compact title="按引擎筛选" :model-value="engineFilter" :options="engineOptions" @update="((engineFilter = $event), (limit = 60))" />
        <SheetSelect compact title="按语种筛选" :model-value="langFilter" :options="langOptions" @update="((langFilter = $event), (limit = 60))" />
        <SheetSelect compact title="按分组筛选" :model-value="groupFilter" :options="groupOptions" @update="((groupFilter = $event), (limit = 60))" />
      </div>
      <div class="vv-chips is-nowrap vv-filter-row" style="padding-top: 6px">
        <SheetSelect compact title="按性别筛选" :model-value="genderFilter" :options="genderOptions" @update="((genderFilter = $event), (limit = 60))" />
        <SheetSelect compact title="按年龄筛选" :model-value="ageFilter" :options="ageOptions" @update="((ageFilter = $event), (limit = 60))" />
      </div>
      <div class="vv-chips is-right" style="padding-top: 6px">
        <button v-if="filterCount || favQuery" class="vv-btn is-tiny is-ghost" @click="clearFilters">
          <Icon name="close" :size="11" />
          清除筛选
        </button>
        <button
          v-if="filteredFavorites.length"
          class="vv-btn is-tiny"
          :class="{ 'is-primary': batch.active.value }"
          title="批量编辑音色（也可长按任意音色行进入）"
          @click="batch.active.value ? batch.exit() : batch.enter()"
        >
          <Icon name="checklist" :size="12" />
          {{ batch.active.value ? '退出多选' : '多选' }}
        </button>
        <button class="vv-btn is-tiny" :disabled="!favorites.length" @click="exportLibrary">
          <Icon name="download" :size="12" />
          导出音色库
        </button>
        <label class="vv-btn is-tiny">
          <Icon name="upload" :size="12" />
          导入
          <input type="file" accept="application/json,.json" style="display: none" @change="importLibrary" />
        </label>
      </div>
      <p class="vv-hint" style="padding-top: 6px">
        {{ favorites.length ? `${filteredFavorites.length} / ${favorites.length} 个收藏${filterCount ? '' : ' · 没筛选就不分组'}` : '还没有收藏。到「全部音色」里点 + 收藏一个，收藏后会直接跳到这页并把那一行展开。' }}
      </p>
    </div>

    <!-- 选了筛选才出现表头 -->
    <div v-if="headerText" class="vv-card">
      <div class="vv-card-head">
        <span class="vv-card-title">{{ headerText }}</span>
        <span class="vv-badge">{{ filteredFavorites.length }}</span>
        <span class="vv-spacer" />
      </div>
    </div>

    <div v-if="filteredFavorites.length" class="vv-card" style="padding: 4px 10px">
      <template v-for="row in shown" :key="row.id">
        <div
          class="vv-role-row"
          :class="{ 'is-batch-on': batch.active.value, 'is-selected': batch.active.value && batch.isSelected(row.id) }"
          :data-fav-id="row.id"
          style="cursor: default"
          @click="onFavRowClick(row, $event)"
          @contextmenu.prevent
          @touchstart.passive="batch.startPress(row.id, $event)"
          @touchmove.passive="batch.movePress($event)"
          @touchend="batch.endPress()"
          @touchcancel="batch.endPress()"
          @mousedown="batch.startPress(row.id, $event)"
          @mousemove="batch.movePress($event)"
          @mouseup="batch.endPress()"
          @mouseleave="batch.endPress()"
        >
          <span v-if="batch.active.value" class="vv-check" :class="{ 'is-on': batch.isSelected(row.id) }" aria-hidden="true">
            <Icon v-if="batch.isSelected(row.id)" name="check" :size="12" />
          </span>
          <span class="vv-avatar">{{ initialOf(row.name) }}</span>
          <span class="vv-role-main">
            <span class="vv-role-name">
              {{ row.name }}
              <em v-if="row.exclusiveTo" class="vv-role-alias">只给 {{ row.exclusiveTo }}</em>
            </span>
            <span class="vv-hint vv-ellipsis">
              <span v-if="row.group" class="vv-scope is-role">{{ row.group }}</span>
              <span v-if="row.lang" class="vv-scope">{{ row.lang }}</span>
              {{ row.note || row.voice }}
            </span>
          </span>
         
          <button class="vv-btn is-icon is-ghost" :disabled="busy[row.id] === 'play'" title="试听" @click.stop="auditionOne({ engine: row.engine, voice: row.voice, lang: row.lang, id: row.id })">
            <Icon :name="busy[row.id] === 'play' ? 'clock' : 'play'" :size="14" />
          </button>
          <button class="vv-btn is-icon is-ghost" :title="editing === row.id ? '收起' : '编辑'" @click.stop="editing = editing === row.id ? '' : row.id">
            <Icon name="sliders" :size="14" />
          </button>
        </div>

        <!-- 就地展开的编辑表单：标题在上、控件在下、占满整行 -->
        <div v-if="editing === row.id" class="vv-fav-form">
          <p v-if="freshId === row.id" class="vv-hint">刚收藏进来：起个名字，顺手分个组、选个性别年龄和语种，以后找起来就快了。</p>

          <div class="vv-fav-field">
            <label>名字</label>
            <input class="vv-input" :value="row.name" placeholder="你认得出来的叫法" @change="saveRow(row, { name: ($event.target as HTMLInputElement).value })" />
          </div>

          <div class="vv-fav-field">
            <label>备注</label>
            <input class="vv-input" :value="row.note" placeholder="这个声音什么感觉" @change="saveRow(row, { note: ($event.target as HTMLInputElement).value })" />
          </div>

          <div class="vv-fav-grid">
            <div class="vv-fav-field">
              <label>分组（自己起名）</label>
              <div class="vv-fav-inline">
                <SheetSelect compact title="分组" :model-value="row.group || ''" :options="editGroupOptions" @update="saveRow(row, { group: $event })" />
                <button class="vv-btn is-icon is-ghost" title="新建分组" @click="groupDraftFor = groupDraftFor === row.id ? '' : row.id">
                  <Icon name="plus" :size="12" />
                </button>
              </div>
            </div>

            <div class="vv-fav-field">
              <label>语种</label>
              <SheetSelect compact title="语种" :model-value="row.lang || ''" :options="editLangOptions" @update="saveRow(row, { lang: $event })" />
            </div>
          </div>

          <div class="vv-fav-grid">
            <div class="vv-fav-field">
              <label>性别</label>
              <SheetSelect compact title="性别" :model-value="row.gender || ''" :options="editGenderOptions" @update="saveRow(row, { gender: $event })" />
            </div>

            <div class="vv-fav-field">
              <label>年龄</label>
              <SheetSelect compact title="年龄" :model-value="row.age || ''" :options="editAgeOptions" @update="saveRow(row, { age: $event })" />
            </div>
          </div>

          <div v-if="groupDraftFor === row.id" class="vv-fav-inline">
            <input v-model="groupDraft" class="vv-input" placeholder="新分组名，例如 主角 / 旁白" @keydown.enter="commitGroup(row)" />
            <button class="vv-btn is-tiny is-primary" @click="commitGroup(row)">加</button>
          </div>


          <div class="vv-fav-field">
            <label>独占绑定</label>
            <SheetSelect compact title="独占绑定" :model-value="row.exclusiveTo" :options="roleOptions" @update="saveRow(row, { exclusiveTo: $event })" />
          </div>

          <div class="vv-fav-field">
            <label>参考音频</label>
            <div class="vv-chips">
              <span v-if="row.refAudioName" class="vv-hint vv-ellipsis" style="max-width: 140px">{{ row.refAudioName }}</span>
              <label class="vv-btn is-tiny">
                <Icon name="upload" :size="12" />
                {{ row.refAudio ? '换一个' : '上传' }}
                <input type="file" accept="audio/*" style="display: none" @change="attachRefAudio(row, $event)" />
              </label>
              <button v-if="row.refAudio" class="vv-btn is-tiny is-ghost" title="去掉参考音频" @click="saveRow(row, { refAudio: undefined, refAudioName: undefined })">
                <Icon name="close" :size="12" />
              </button>
            </div>
          </div>

          <p class="vv-hint vv-mono" style="word-break: break-all">{{ row.engine }} · {{ row.voice }}</p>

          <div class="vv-chips is-right">
            <button class="vv-btn is-tiny is-ghost" @click="editing = ''">收起</button>
            <button class="vv-btn is-tiny is-ghost is-danger" @click="confirmDelete === row.id ? drop(row.id) : (confirmDelete = row.id)">
              <Icon name="trash" :size="12" />
              {{ confirmDelete === row.id ? '再点一次：删掉' : '删除' }}
            </button>
          </div>
        </div>
      </template>
    </div>

    <div v-else-if="favorites.length" class="vv-empty">
      <span class="vv-empty-icon"><Icon name="search" :size="22" /></span>
      <h3>这个筛选下没有音色</h3>
      <p>换一个引擎 / 语种 / 标签 / 分组，或者点「清除筛选」。</p>
    </div>
  </template>

  <div v-if="filteredFavorites.length > shown.length" class="vv-card">
    <div class="vv-chips is-right">
      <button class="vv-btn is-tiny" @click="limit += 60">显示更多（还有 {{ filteredFavorites.length - shown.length }} 条）</button>
    </div>
  </div>

  <BatchBar
    :active="tab === 'library' && batch.active.value"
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
      title="批量改分组"
      placeholder="改分组…"
      :model-value="''"
      :options="editGroupOptions"
      @update="(value) => batchPatchFavorites({ group: value }, '分组')"
    />
    <SheetSelect
      compact
      title="批量改语种"
      placeholder="语种…"
      :model-value="''"
      :options="editLangOptions"
      @update="(value) => batchPatchFavorites({ lang: value }, '语种')"
    />
    <SheetSelect
      compact
      title="批量改性别"
      placeholder="性别…"
      :model-value="''"
      :options="editGenderOptions"
      @update="(value) => batchPatchFavorites({ gender: value as FavoriteVoice['gender'] }, '性别')"
    />
    <SheetSelect
      compact
      title="批量改年龄"
      placeholder="年龄…"
      :model-value="''"
      :options="editAgeOptions"
      @update="(value) => batchPatchFavorites({ age: value as FavoriteVoice['age'] }, '年龄')"
    />
    <button
      type="button"
      class="vv-btn is-tiny"
      :disabled="!batch.count.value"
      title="让选中音色回到公共随机库，不再独占给某个人"
      @click="batchPatchFavorites({ exclusiveTo: '' }, '独占状态')"
    >
      解除独占
    </button>
    <span class="vv-spacer" />
    <button
      type="button"
      class="vv-btn is-tiny is-danger"
      :disabled="!batch.count.value"
      @click="batchDeleteFavorites"
    >
      <Icon name="trash" :size="12" />
      {{ batchConfirmDelete ? `确认删 ${batch.count.value} 个` : '删除' }}
    </button>
  </BatchBar>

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
