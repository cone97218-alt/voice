<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { getEngine, listEngines } from '@/engines';
import { audition } from '@/core/tts';
import { testLineFor } from '@/core/settings';
import {
  addFavorite,
  groupByLang,
  listFavorites,
  removeFavorite,
  saveFavorite,
  type FavoriteVoice,
} from '@/core/voices';
import { app, playBlob, stopAudio, toast } from '@/state/app';
import { downloadBlob } from '@/core/zip';
import { useSettings } from '@/state/useSettings';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';

/**
 * 音色页（WORK.md §6.7）：两个分段——**全部音色** / **音色库**。
 *
 * - 全部音色：选引擎 + 搜索，列出这家引擎的音色；每一行能试听、能收藏。
 * - 音色库：收藏过的音色，**默认按语种分组**；每一行能改名、写备注、打标签、分配语种、
 *   独占绑定给某个人（绑了就不进随机库，§6.7.3）、试听、删除。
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
const editing = ref('');
const favQuery = ref('');
const langFilter = ref('');
const tagFilter = ref('');
/** 分页：一次 60 条（§6.14） */
const limit = ref(60);
const shownFavorites = computed(() => filteredFavorites.value.slice(0, limit.value));
const shownGroups = computed(() => groupByLang(shownFavorites.value));

const langOptions = computed(() => {
  const langs = [...new Set(favorites.value.map((row) => row.lang).filter(Boolean))];
  return [{ value: '', label: '全部语种' }, ...langs.map((lang) => ({ value: lang, label: lang }))];
});

const roleOptions = computed(() => [
  { value: '', label: '谁都能用（进随机库）' },
  ...settings.value.roles.map((role) => ({ value: role.name, label: `${role.name} 专用` })),
]);

const tagOptions = computed(() => {
  const tags = [...new Set(favorites.value.flatMap((row) => row.tags))];
  return [{ value: '', label: '全部标签' }, ...tags.map((tag) => ({ value: tag, label: tag }))];
});

const filteredFavorites = computed(() => {
  const key = favQuery.value.trim().toLowerCase();
  return favorites.value.filter((row) => {
    if (langFilter.value && row.lang !== langFilter.value) return false;
    if (tagFilter.value && !row.tags.includes(tagFilter.value)) return false;
    if (!key) return true;
    return [row.name, row.voice, row.note, row.tags.join(' '), row.source].some((text) =>
      String(text || '').toLowerCase().includes(key),
    );
  });
});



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

async function favorite(item: { id: string; name: string; info?: string }): Promise<void> {
  const [engine, ...rest] = item.id.includes(':') ? item.id.split(':') : [engineId.value, item.id];
  const voice = rest.join(':') || item.id;
  try {
    await addFavorite({
      engine: engine || engineId.value,
      voice,
      source: item.name,
      name: item.name,
      lang: settings.value.general.defaultLanguage,
    });
    await reload();
    toast('success', `已收藏：${item.name}`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function isFavorite(voice: string): boolean {
  return favorites.value.some((row) => row.engine === engineId.value && row.voice === voice);
}

async function saveRow(row: FavoriteVoice, patch: Partial<FavoriteVoice>): Promise<void> {
  Object.assign(row, patch);
  try {
    await saveFavorite(row);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

async function drop(id: string): Promise<void> {
  try {
    await removeFavorite(id);
    await reload();
    toast('info', '已从音色库删除');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

/** 参考音频：选一个文件挂到这个音色上（存 IndexedDB，暂不参与请求） */
async function attachRefAudio(row: FavoriteVoice, event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    toast('warning', '参考音频不要超过 10MB');
    return;
  }
  await saveRow(row, { refAudio: file, refAudioName: file.name });
  toast('success', `已挂上参考音频：${file.name}`);
}

/** 音色库导出 / 导入（只导文字信息） */
function exportLibrary(): void {
  const rows = favorites.value.map(({ refAudio, ...rest }) => rest);
  const text = JSON.stringify({ kind: 'voice-library', version: 1, rows }, null, 2);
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

function toggleEdit(id: string): void {
  editing.value = editing.value === id ? '' : id;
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
      <div class="vv-set-row">
        <div class="vv-set-text"><span>引擎</span></div>
        <SheetSelect
          title="选择引擎"
          :model-value="engineId"
          :options="engines.map((def) => ({ value: def.id, label: def.name }))"
          @update="((engineId = $event), (rows = []))"
        />
      </div>
      <div class="vv-chips" style="padding-top: 8px">
        <input v-model="query" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="搜索音色名或 ID，回车检索" @keydown.enter="loadVoices" />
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
          :title="isFavorite(item.id) ? '已收藏' : '收藏到音色库'"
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
        <input v-model="favQuery" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="搜索名字、备注、标签" />
        <SheetSelect compact title="按语种筛选" :model-value="langFilter" :options="langOptions" @update="langFilter = $event" />
        <SheetSelect compact title="按标签筛选" :model-value="tagFilter" :options="tagOptions" @update="tagFilter = $event" />
      </div>
      <div class="vv-chips is-right" style="padding-top: 6px">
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
        {{ favorites.length ? `${favorites.length} 个收藏 · 默认按语种分组` : '还没有收藏。到「全部音色」里点 + 收藏几个。' }}
      </p>
    </div>

    <div v-for="group in shownGroups" :key="group.lang || 'none'" class="vv-card">
      <div class="vv-card-head">
        <span class="vv-card-title">{{ group.lang || '未分类' }}</span>
        <span class="vv-badge">{{ group.rows.length }}</span>
        <span class="vv-spacer" />
      </div>
      <div v-for="row in group.rows" :key="row.id" class="vv-role-row" style="cursor: default">
        <span class="vv-avatar">{{ initialOf(row.name) }}</span>
        <span class="vv-role-main">
          <span class="vv-role-name">
            {{ row.name }}
            <em v-if="row.exclusiveTo" class="vv-role-alias">只给 {{ row.exclusiveTo }}</em>
          </span>
          <span class="vv-hint vv-ellipsis">{{ row.note || row.voice }}</span>
        </span>
        <span v-for="tag in row.tags.slice(0, 3)" :key="tag" class="vv-scope">{{ tag }}</span>
        <button class="vv-btn is-icon is-ghost" :disabled="busy[row.id] === 'play'" title="试听" @click.stop="auditionOne({ engine: row.engine, voice: row.voice, lang: row.lang, id: row.id })">
          <Icon :name="busy[row.id] === 'play' ? 'clock' : 'play'" :size="14" />
        </button>
        <button class="vv-btn is-icon is-ghost" :title="editing === row.id ? '收起' : '编辑'" @click.stop="toggleEdit(row.id)">
          <Icon name="sliders" :size="14" />
        </button>
      </div>

      <!-- 就地编辑 -->
      <template v-for="row in group.rows" :key="`edit-${row.id}`">
        <div v-if="editing === row.id" class="vv-picker" style="margin-top: 6px">
          <div class="vv-set-row">
            <div class="vv-set-text"><span>名字</span></div>
            <input class="vv-input" :value="row.name" @change="saveRow(row, { name: ($event.target as HTMLInputElement).value })" />
          </div>
          <div class="vv-set-row">
            <div class="vv-set-text"><span>备注</span></div>
            <input class="vv-input" :value="row.note" placeholder="这个声音什么感觉" @change="saveRow(row, { note: ($event.target as HTMLInputElement).value })" />
          </div>
          <div class="vv-set-row">
            <div class="vv-set-text"><span>标签</span><small>用「、」或空格分开：女声、青年、温柔</small></div>
            <input
              class="vv-input"
              :value="row.tags.join('、')"
              @change="saveRow(row, { tags: ($event.target as HTMLInputElement).value.split(/[、，,;；\s]+/).map((t) => t.trim()).filter(Boolean) })"
            />
          </div>
          <div class="vv-set-row">
            <div class="vv-set-text"><span>语种</span></div>
            <input class="vv-input" :value="row.lang" placeholder="zh / en / ja …" @change="saveRow(row, { lang: ($event.target as HTMLInputElement).value.trim() })" />
          </div>
          <div class="vv-set-row">
            <div class="vv-set-text"><span>独占绑定</span><small>绑了只给这个人用，不进随机库</small></div>
            <SheetSelect compact title="独占绑定" :model-value="row.exclusiveTo" :options="roleOptions" @update="saveRow(row, { exclusiveTo: $event })" />
          </div>
          <div class="vv-set-row">
            <div class="vv-set-text"><span>参考音频</span><small>存着备用；接引擎要等参考音频通道</small></div>
            <div class="vv-chips is-right">
              <span v-if="row.refAudioName" class="vv-hint vv-ellipsis" style="max-width: 120px">{{ row.refAudioName }}</span>
              <label class="vv-btn is-tiny">
                <Icon name="upload" :size="12" />
                {{ row.refAudio ? '换一个' : '上传' }}
                <input type="file" accept="audio/*" style="display: none" @change="attachRefAudio(row, $event)" />
              </label>
              <button v-if="row.refAudio" class="vv-btn is-tiny is-ghost is-danger" title="去掉参考音频" @click="saveRow(row, { refAudio: undefined, refAudioName: undefined })">
                <Icon name="close" :size="12" />
              </button>
            </div>
          </div>
          <div class="vv-chips is-right">
            <button class="vv-btn is-tiny is-ghost is-danger" @click="drop(row.id)">
              <Icon name="trash" :size="12" />
              删除
            </button>
          </div>
        </div>
      </template>
    </div>
  </template>

  <div v-if="filteredFavorites.length > shownFavorites.length" class="vv-card">
    <div class="vv-chips is-right">
      <button class="vv-btn is-tiny" @click="limit += 60">显示更多（还有 {{ filteredFavorites.length - shownFavorites.length }} 条）</button>
    </div>
  </div>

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
