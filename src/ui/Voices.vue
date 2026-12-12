<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { getEngine, listEngines } from '@/engines';
import { audition } from '@/core/tts';
import { testLineFor } from '@/core/settings';
import {
  addFavorite,
  listFavorites,
  removeFavorite,
  saveFavorite,
  voiceEngines,
  voiceGroups,
  voiceLangs,
  voiceTags,
  type FavoriteVoice,
} from '@/core/voices';
import { app, playBlob, stopAudio, toast } from '@/state/app';
import { downloadBlob } from '@/core/zip';
import { useSettings } from '@/state/useSettings';
import FavoriteEditor from './FavoriteEditor.vue';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';

/**
 * 音色页（WORK.md §6.7）：两个分段——**全部音色** / **音色库**。
 *
 * - 全部音色：选引擎 + 搜索，列出这家引擎的音色；每一行能试听、能收藏。
 * - 音色库：**默认不分组**（用户 2026-12-12 定）；只有当你选了某个筛选（引擎 / 语种 / 标签 / 分组），
 *   列表顶上才出现那一条表头（比如选了 zh 就显示 `ZH`），不选就老老实实一列排下来。
 *   筛选全是**下拉**，不用打字；收藏那一刻直接弹编辑卡，一次把名字/分组/语种/标签填完。
 *
 * 数据全在 IndexedDB（`core/voices.ts` 的 `voices` 表），不进 localStorage。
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
const tagFilter = ref('');
const groupFilter = ref('');
/** 分页：一次 60 条（§6.14） */
const limit = ref(60);
/** 正在编辑的那条（弹窗）；`fresh = true` 就是刚收藏进来的 */
const editing = ref<{ row: FavoriteVoice; fresh: boolean } | null>(null);

const shown = computed(() => filteredFavorites.value.slice(0, limit.value));

/* ── 下拉选项（都来自库里真实存在的值，不让人打字） ─────────────────── */

const engineName = (id: string): string => getEngine(id)?.name || id;

const engineOptions = computed(() => [
  { value: '', label: '引擎' },
  ...voiceEngines(favorites.value).map((id) => ({ value: id, label: engineName(id) })),
]);

const langOptions = computed(() => [
  { value: '', label: '语种' },
  ...voiceLangs(favorites.value).map((lang) => ({ value: lang, label: lang.toUpperCase() })),
]);

const tagOptions = computed(() => [
  { value: '', label: '标签' },
  ...voiceTags(favorites.value).map((tag) => ({ value: tag, label: tag })),
]);

const groupOptions = computed(() => [
  { value: '', label: '分组' },
  ...voiceGroups(favorites.value).map((group) => ({ value: group, label: group })),
]);

const allGroups = computed(() => voiceGroups(favorites.value));
const allTags = computed(() => voiceTags(favorites.value));
const allLangs = computed(() => {
  const used = voiceLangs(favorites.value);
  const common = ['zh', 'en', 'ja', 'ko', 'yue'];
  return [...new Set([...used, ...common])];
});

const roleOptions = computed(() => [
  { value: '', label: '谁都能用（进随机库）' },
  ...settings.value.roles.map((role) => ({ value: role.name, label: `${role.name} 专用` })),
]);

const filteredFavorites = computed(() => {
  const key = favQuery.value.trim().toLowerCase();
  return favorites.value.filter((row) => {
    if (engineFilter.value && row.engine !== engineFilter.value) return false;
    if (langFilter.value && row.lang !== langFilter.value) return false;
    if (tagFilter.value && !row.tags.includes(tagFilter.value)) return false;
    if (groupFilter.value && String(row.group || '') !== groupFilter.value) return false;
    if (!key) return true;
    return [row.name, row.voice, row.note, row.tags.join(' '), row.source, row.group].some((text) =>
      String(text || '').toLowerCase().includes(key),
    );
  });
});

/** 只有选了筛选才显示表头（默认不分组） */
const headerText = computed(() => {
  if (langFilter.value) return langFilter.value.toUpperCase();
  if (groupFilter.value) return groupFilter.value;
  if (tagFilter.value) return `# ${tagFilter.value}`;
  if (engineFilter.value) return engineName(engineFilter.value);
  return '';
});

const filterCount = computed(
  () => [engineFilter.value, langFilter.value, tagFilter.value, groupFilter.value].filter(Boolean).length,
);

const previewText = computed(() => testLineFor(settings.value.general.defaultLanguage, settings.value.general.testLines));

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

/** 收藏：写进库，然后**立刻弹出编辑卡**（名字/分组/语种/标签一次填完） */
async function favorite(item: { id: string; name: string; info?: string }): Promise<void> {
  const [engine, ...rest] = item.id.includes(':') ? item.id.split(':') : [engineId.value, item.id];
  const voice = rest.join(':') || item.id;
  try {
    const existed = favorites.value.some((row) => row.engine === (engine || engineId.value) && row.voice === voice);
    const row = await addFavorite({
      engine: engine || engineId.value,
      voice,
      source: item.name,
      name: item.name,
      lang: settings.value.general.defaultLanguage,
    });
    await reload();
    if (existed) toast('info', '这个音色已经在库里了，直接改就行');
    editing.value = { row, fresh: !existed };
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function isFavorite(voice: string): boolean {
  return favorites.value.some((row) => row.engine === engineId.value && row.voice === voice);
}

async function drop(id: string): Promise<void> {
  try {
    await removeFavorite(id);
    editing.value = null;
    await reload();
    toast('info', '已从音色库删除');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

async function afterEdit(): Promise<void> {
  await reload();
}

/** 音色库导出 / 导入（只导文字信息） */
function exportLibrary(): void {
  const rows = favorites.value.map(({ refAudio, ...rest }) => rest);
  const text = JSON.stringify({ kind: 'voice-library', version: 2, rows }, null, 2);
  downloadBlob(new Blob([text], { type: 'application/json' }), 'voice-library.json');
  toast('success', `已导出 ${rows.length} 条`);
}

async function importLibrary(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const rows: any[] = Array.isArray(parsed?.rows) ? parsed.rows : [];
    if (!rows.length) throw new Error('这个文件里没有音色');
    for (const raw of rows) {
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
        exclusiveTo: String(raw.exclusiveTo || ''),
        at: Number(raw.at) || Date.now(),
      });
    }
    await reload();
    toast('success', `导入 ${rows.length} 条`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function openEditor(row: FavoriteVoice): void {
  editing.value = { row: { ...row, tags: [...row.tags] }, fresh: false };
}

function clearFilters(): void {
  engineFilter.value = '';
  langFilter.value = '';
  tagFilter.value = '';
  groupFilter.value = '';
  favQuery.value = '';
  limit.value = 60;
}

onMounted(() => {
  void reload();
});
</script>

<template>
  <!-- 顶部：两个分段 -->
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
          :title="isFavorite(item.id) ? '已收藏（点一下打开编辑）' : '收藏并立即编辑'"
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
      <!-- 四个筛选下拉：同一横行（引擎 / 语种 / 标签 / 分组） -->
      <div class="vv-chips is-nowrap" style="padding-top: 8px">
        <SheetSelect compact title="按引擎筛选" :model-value="engineFilter" :options="engineOptions" @update="((engineFilter = $event), (limit = 60))" />
        <SheetSelect compact title="按语种筛选" :model-value="langFilter" :options="langOptions" @update="((langFilter = $event), (limit = 60))" />
        <SheetSelect compact title="按标签筛选" :model-value="tagFilter" :options="tagOptions" @update="((tagFilter = $event), (limit = 60))" />
        <SheetSelect compact title="按分组筛选" :model-value="groupFilter" :options="groupOptions" @update="((groupFilter = $event), (limit = 60))" />
      </div>
      <div class="vv-chips is-right" style="padding-top: 6px">
        <button v-if="filterCount || favQuery" class="vv-btn is-tiny is-ghost" @click="clearFilters">
          <Icon name="close" :size="11" />
          清除筛选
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
        {{ favorites.length ? `${filteredFavorites.length} / ${favorites.length} 个收藏${filterCount ? '' : ' · 没筛选就不分组'}` : '还没有收藏。到「全部音色」里点 + 收藏一个，收藏时会直接弹出编辑卡。' }}
      </p>
    </div>

    <!-- 只有选了筛选才出现这一条表头（例如选了 zh 就写 ZH） -->
    <div v-if="headerText" class="vv-card">
      <div class="vv-card-head">
        <span class="vv-card-title">{{ headerText }}</span>
        <span class="vv-badge">{{ filteredFavorites.length }}</span>
        <span class="vv-spacer" />
      </div>
    </div>

    <div v-if="filteredFavorites.length" class="vv-card" style="padding: 4px 10px">
      <div v-for="row in shown" :key="row.id" class="vv-role-row" style="cursor: default">
        <span class="vv-avatar">{{ initialOf(row.name) }}</span>
        <span class="vv-role-main">
          <span class="vv-role-name">
            {{ row.name }}
            <em v-if="row.exclusiveTo" class="vv-role-alias">只给 {{ row.exclusiveTo }}</em>
          </span>
          <span class="vv-hint vv-ellipsis">
            <span v-if="row.group" class="vv-scope is-role">{{ row.group }}</span>
            {{ row.note || row.voice }}
          </span>
        </span>
        <span v-for="tag in row.tags.slice(0, 2)" :key="tag" class="vv-scope">{{ tag }}</span>
        <button class="vv-btn is-icon is-ghost" :disabled="busy[row.id] === 'play'" title="试听" @click.stop="auditionOne({ engine: row.engine, voice: row.voice, lang: row.lang, id: row.id })">
          <Icon :name="busy[row.id] === 'play' ? 'clock' : 'play'" :size="14" />
        </button>
        <button class="vv-btn is-icon is-ghost" title="编辑名字 / 分组 / 语种 / 标签" @click.stop="openEditor(row)">
          <Icon name="sliders" :size="14" />
        </button>
      </div>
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

  <!-- 收藏 / 编辑共用的一张卡 -->
  <FavoriteEditor
    v-if="editing"
    :key="editing.row.id + (editing.fresh ? ':new' : '')"
    :row="editing.row"
    :groups="allGroups"
    :tags="allTags"
    :langs="allLangs"
    :role-options="roleOptions"
    :fresh="editing.fresh"
    @close="((editing = null), afterEdit())"
    @saved="afterEdit"
    @remove="drop"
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
