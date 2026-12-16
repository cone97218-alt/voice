<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import {
  KIND_TEXT,
  LAYER_TEXT,
  ensureBuiltinSounds,
  groupSounds,
  listSounds,
  nameFromFile,
  newSoundId,
  pickVersion,
  removeSound,
  resolveSoundBlob,
  saveSound,
  type SoundKind,
  type SoundLayer,
  type SoundRow,
  type SoundStrength,
} from '@/core/sounds';
import { app, playBlob, stopAudio, toast } from '@/state/app';
import { missingSoundNames, generateSfx, guessPrompt, sfxGenReason } from '@/core/sfxGen';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';
import BatchBar from './BatchBar.vue';
import { useBatch } from './useBatch';

/**
 * 音效页（WORK.md §6.9）：导入 + 分组 + 多版本随机 + 分类。
 *
 * 分类照抄原小手机：**音效**（响一下就完）/ **氛围音**（循环的底色，分「底子 / 点缀」），
 * 再叠一个轻重。同一个名字下可以导入多个文件，播放时随机挑一个。
 * 数据全在 IndexedDB 的 `sounds` 表（`core/sounds.ts`）。
 */

const rows = ref<SoundRow[]>([]);
const query = ref('');
const groupFilter = ref('');
const kindFilter = ref('');
const editing = ref('');
const seeding = ref(false);
const busy = reactive<Record<string, string>>({});
/** 分组折叠状态（默认折叠；搜索或选定单一分组时自动展开） */
const openFolders = reactive<Record<string, boolean>>({});

/* ── 音效库批量编辑（长按 / 多选 → 改分组 / 改类型 / 删除） ── */

const batch = useBatch(() => filtered.value.flatMap((g) => g.rows.map((r) => r.id)));
const batchConfirmDelete = ref(false);
watch(() => batch.count.value, () => {
  batchConfirmDelete.value = false;
});

const batchGroupOptions = computed(() => {
  const names = [...new Set(rows.value.map((r) => String(r.group || '').trim()).filter(Boolean))];
  return [{ value: '', label: '未分组' }, ...names.map((g) => ({ value: g, label: g }))];
});

function onSoundRowClick(row: SoundRow, event: MouseEvent): void {
  if (batch.shouldSuppressClick()) return;
  if (batch.active.value) {
    batch.toggle(row.id, event);
  }
}

async function batchPatchSounds(changes: Partial<SoundRow>, label: string): Promise<void> {
  const ids = new Set(batch.selectedList());
  if (!ids.size) return;
  const targets = rows.value.filter((r) => ids.has(r.id));
  try {
    for (const row of targets) {
      const nextKind = changes.kind ?? row.kind;
      const nextLayer: SoundLayer = nextKind === 'ambience' ? (changes.layer ?? (row.layer || 'bed')) : '';
      await saveSound({ ...row, ...changes, kind: nextKind, layer: nextLayer });
    }
    rows.value = await listSounds();
    toast('success', `已更新 ${targets.length} 个音效的${label}`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

async function batchDeleteSounds(): Promise<void> {
  const ids = batch.selectedList();
  if (!ids.length) return;
  if (!batchConfirmDelete.value) {
    batchConfirmDelete.value = true;
    return;
  }
  batchConfirmDelete.value = false;
  try {
    for (const id of ids) {
      if (app.playing === id) stopAudio();
      await removeSound(id);
    }
    if (ids.includes(editing.value)) editing.value = '';
    rows.value = await listSounds();
    toast('success', `已删除 ${ids.length} 个音效文件`);
    batch.exit();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

/* ── 缺失音效 / 现场生成（§6.9 G7） ───────────────────────────────────
   正文里标了、库里没有的名字，可以就地让 ElevenLabs 做一个。
   只在用户点「生成」时发请求：绝不会自动烧钱。 */
const missing = ref<string[]>([]);
const genOpen = ref(false);
const genName = ref('');
const genPrompt = ref('');
const genSeconds = ref(0);
const genInfluence = ref(0.3);
const genBusy = ref('');
const genReason = ref('');

async function refreshMissing(): Promise<void> {
  genReason.value = sfxGenReason();
  try {
    missing.value = missingSoundNames(rows.value.map((row) => row.name));
  } catch {
    missing.value = [];
  }
}

/** 「生成」一个：名字 → 预填描述 → 生成 → 入库 */
async function makeOne(name: string, prompt: string): Promise<boolean> {
  const wanted = name.trim();
  if (!wanted) return false;
  genBusy.value = wanted;
  try {
    const result = await generateSfx({
      prompt: prompt || guessPrompt(wanted),
      seconds: genSeconds.value,
      influence: genInfluence.value,
    });
    await saveSound({
      id: newSoundId(),
      name: wanted,
      group: '',
      kind: 'sfx',
      layer: '',
      strength: '',
      mime: result.mime,
      size: result.blob.size,
      at: Date.now(),
      blob: result.blob,
    });
    return true;
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    genBusy.value = '';
  }
}

async function generateFor(name: string): Promise<void> {
  if (await makeOne(name, guessPrompt(name))) {
    await reload();
    toast('success', `「${name}」生成好了，已经进库`);
  }
}

const IGNORED_MISSING_KEY = 'st-voice:sfx-ignored:v1';
function loadIgnoredMissing(): Set<string> {
  try {
    const raw = window.parent?.localStorage?.getItem(IGNORED_MISSING_KEY) ?? localStorage.getItem(IGNORED_MISSING_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.map(String) : []);
  } catch {
    return new Set();
  }
}
function saveIgnoredMissing(set: Set<string>): void {
  try {
    const raw = JSON.stringify([...set]);
    (window.parent?.localStorage || localStorage).setItem(IGNORED_MISSING_KEY, raw);
  } catch {
    /* ignore */
  }
}

const ignoredMissing = ref<Set<string>>(loadIgnoredMissing());
const visibleMissing = computed(() => missing.value.filter((name) => !ignoredMissing.value.has(name)));
const ignoredHitCount = computed(() => missing.value.filter((name) => ignoredMissing.value.has(name)).length);

function ignoreMissing(name: string): void {
  const next = new Set(ignoredMissing.value);
  next.add(name);
  ignoredMissing.value = next;
  saveIgnoredMissing(next);
}

function ignoreAllMissing(): void {
  const next = new Set(ignoredMissing.value);
  for (const name of visibleMissing.value) next.add(name);
  ignoredMissing.value = next;
  saveIgnoredMissing(next);
  toast('info', '已忽略当前缺失音效提示');
}

function restoreIgnoredMissing(): void {
  ignoredMissing.value = new Set();
  saveIgnoredMissing(ignoredMissing.value);
}

async function generateAll(): Promise<void> {
  const todo = [...visibleMissing.value];
  if (!todo.length) return;
  let ok = 0;
  for (const name of todo) {
    if (await makeOne(name, guessPrompt(name))) ok++;
  }
  await reload();
  toast(ok ? 'success' : 'error', ok ? `生成好了 ${ok} 个音效` : '一个都没生成成功');
}

async function generateCustom(): Promise<void> {
  const name = genName.value.trim();
  if (!name) {
    toast('warning', '先给这个音效起个名字（正文里就用这个名字）');
    return;
  }
  if (await makeOne(name, genPrompt.value.trim())) {
    await reload();
    toast('success', `「${name}」生成好了，已经进库`);
    genName.value = '';
    genPrompt.value = '';
  }
}

const groups = computed(() => groupSounds(rows.value));

const groupOptions = computed(() => {
  const list = [...new Set(rows.value.map((row) => row.group).filter(Boolean))];
  return [{ value: '', label: '全部分组' }, ...list.map((group) => ({ value: group, label: group }))];
});

const kindOptions = [
  { value: '', label: '全部类型' },
  { value: 'sfx', label: '音效' },
  { value: 'ambience', label: '氛围音' },
];

const filtered = computed(() => {
  const key = query.value.trim().toLowerCase();
  const out: Array<{ name: string; rows: SoundRow[] }> = [];
  for (const group of groups.value) {
    const hits = group.rows.filter((row) => {
      if (groupFilter.value && (row.group || '未分组') !== groupFilter.value) return false;
      if (kindFilter.value && row.kind !== kindFilter.value) return false;
      if (key) {
        const hay = `${group.name} ${row.group || ''} ${row.describe || ''} ${KIND_TEXT[row.kind] || ''}`.toLowerCase();
        if (!hay.includes(key)) return false;
      }
      return true;
    });
    if (hits.length) out.push({ name: group.name, rows: hits });
  }
  return out;
});

interface SoundFolder {
  folder: string;
  items: Array<{ name: string; rows: SoundRow[]; hasAmbience: boolean; hasSfx: boolean; layers: string[] }>;
  sfxCount: number;
  ambCount: number;
}

const folders = computed<SoundFolder[]>(() => {
  const map = new Map<string, Array<{ name: string; rows: SoundRow[] }>>();
  for (const item of filtered.value) {
    const folder = item.rows[0]?.group?.trim() || '未分组';
    const list = map.get(folder) || [];
    list.push(item);
    map.set(folder, list);
  }
  const out: SoundFolder[] = [];
  for (const [folder, rawItems] of map.entries()) {
    let sfxCount = 0;
    let ambCount = 0;
    const items = rawItems.map((item) => {
      const hasAmbience = item.rows.some((r) => r.kind === 'ambience');
      const hasSfx = item.rows.some((r) => r.kind !== 'ambience');
      if (hasAmbience) ambCount++;
      if (hasSfx) sfxCount++;
      const layers = [...new Set(item.rows.filter((r) => r.kind === 'ambience' && r.layer).map((r) => LAYER_TEXT[r.layer as 'bed' | 'dot'] || r.layer))];
      return { ...item, hasAmbience, hasSfx, layers };
    });
    out.push({ folder, items, sfxCount, ambCount });
  }
  return out.sort((a, b) => {
    if (a.folder === '未分组') return 1;
    if (b.folder === '未分组') return -1;
    return a.folder.localeCompare(b.folder, 'zh');
  });
});

function isFolderOpen(folder: string): boolean {
  if (query.value.trim() || groupFilter.value) return true;
  return !!openFolders[folder];
}

function toggleFolder(folder: string): void {
  openFolders[folder] = !isFolderOpen(folder);
}

const allFoldersOpen = computed(() => folders.value.length > 0 && folders.value.every((f) => isFolderOpen(f.folder)));

function toggleAllFolders(): void {
  const next = !allFoldersOpen.value;
  for (const f of folders.value) openFolders[f.folder] = next;
}

const total = computed(() => rows.value.length);

async function reload(): Promise<void> {
  rows.value = await listSounds();
  await refreshMissing();
}

async function restoreBuiltins(): Promise<void> {
  if (seeding.value) return;
  seeding.value = true;
  try {
    const added = await ensureBuiltinSounds(true);
    await reload();
    toast('success', added ? `已补齐 ${added} 条默认音效` : '默认音效都在库里了');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    seeding.value = false;
  }
}

/** 音频扩展名（zip 里按它挑；zip 外面直接用 file.type 判断） */
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|webm|weba)$/i;

function mimeOfName(name: string): string {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const table: Record<string, string> = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    opus: 'audio/ogg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    flac: 'audio/flac',
    webm: 'audio/webm',
  };
  return table[ext] || 'audio/mpeg';
}

/** 存一个音频（名字取文件名；zip 里的子目录名当分组） */
async function saveAudioFile(name: string, blob: Blob, group = ''): Promise<void> {
  const row: SoundRow = {
    id: newSoundId(),
    name: nameFromFile(name) || '未命名',
    group,
    kind: 'sfx',
    layer: '',
    strength: '',
    mime: blob.type || mimeOfName(name),
    size: blob.size,
    at: Date.now(),
    blob,
  };
  await saveSound(row);
}

async function onImport(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files || [])];
  input.value = '';
  if (!files.length) return;
  let count = 0;
  const failed: string[] = [];
  for (const file of files) {
    // 支持直接导入小手机 / pjy 的 .json 音效包
    if (/\.json$/i.test(file.name)) {
      try {
        const parsed = JSON.parse(await file.text()) as { sounds?: any[] };
        const list = Array.isArray(parsed?.sounds) ? parsed.sounds : [];
        for (const item of list) {
          const name = String(item?.name || '').trim();
          const data = String(item?.data || '').replace(/^data:[^,]+,/, '');
          if (!name || !data) continue;
          const binary = atob(data);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const mime = String(item.mime || 'audio/mpeg');
          const blob = new Blob([bytes as unknown as BlobPart], { type: mime });
          const kind: SoundKind = item.type === 'ambience' ? 'ambience' : 'sfx';
          const desc = String(item.describe || '');
          const group = String(item.group || '') || (/NSFW/i.test(desc) ? '亲密与NSFW' : nameFromFile(file.name));
          await saveSound({
            id: newSoundId(),
            name,
            group,
            kind,
            layer: kind === 'ambience' ? (item.layer === 'dot' ? 'dot' : 'bed') : '',
            strength: item.strength === '轻' || item.strength === '重' ? item.strength : '',
            mime,
            size: blob.size,
            seconds: Number(item.seconds) || 0,
            describe: desc,
            at: Date.now(),
            blob,
          });
          count++;
        }
      } catch (error) {
        failed.push(file.name);
        toast('error', `${file.name} 解析失败：${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }
    const isZip = /\.zip$/i.test(file.name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
    if (!isZip) {
      try {
        await saveAudioFile(file.name, file);
        count++;
      } catch (error) {
        failed.push(file.name);
        console.warn('[voice] 导入音频失败', file.name, error);
      }
      continue;
    }
    // zip：里面的音频按"子目录 = 分组"批量入库（v0.3.0，用户要能一次导入多个压缩包）
    try {
      const { readZip } = await import('@/core/zip');
      const entries = await readZip(file);
      for (const [path, bytes] of entries) {
        if (!AUDIO_EXT.test(path)) continue;
        const parts = path.split('/').filter(Boolean);
        const base = parts[parts.length - 1] || path;
        const group = parts.length > 1 ? parts[parts.length - 2] : '';
        try {
          const blob = new Blob([bytes as unknown as BlobPart], { type: mimeOfName(base) });
          await saveAudioFile(base, blob, group);
          count++;
        } catch (error) {
          failed.push(`${file.name}/${base}`);
          console.warn('[voice] 导入压缩包里的音频失败', path, error);
        }
      }
    } catch (error) {
      failed.push(file.name);
      toast('error', `${file.name} 解压失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await reload();
  if (count) toast('success', `导入了 ${count} 个音频${failed.length ? ` · ${failed.length} 个失败（看控制台）` : ''}`);
  else if (!failed.length) toast('warning', '这些文件里没有音频（支持的：mp3 / wav / ogg / m4a / flac / zip）');
}

async function play(row: SoundRow): Promise<void> {
  if (app.playing === row.id) {
    stopAudio();
    return;
  }
  busy[row.id] = 'play';
  try {
    const blob = await resolveSoundBlob(row);
    row.blob = blob;
    await playBlob(blob, row.id);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    busy[row.id] = '';
  }
}

/** 随机播这个名字下的某一个版本（多版本随机的入口） */
async function playRandom(name: string): Promise<void> {
  const picked = pickVersion(rows.value, name);
  if (picked) await play(picked);
}

async function patch(row: SoundRow, next: Partial<SoundRow>): Promise<void> {
  Object.assign(row, next);
  try {
    await saveSound(row);
    await reload();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

async function drop(id: string): Promise<void> {
  try {
    if (app.playing === id) stopAudio();
    await removeSound(id);
    await reload();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

onMounted(async () => {
  await ensureBuiltinSounds();
  await reload();
});
</script>

<template>
  <div class="vv-card is-bar">
    <div class="vv-bar">
      <span class="vv-bar-title">音效</span>
      <span class="vv-spacer" />
      <button
        v-if="filtered.length"
        class="vv-btn is-tiny"
        :class="{ 'is-primary': batch.active.value }"
        title="批量编辑音效（也可长按任意音效行进入）"
        @click="batch.active.value ? batch.exit() : batch.enter()"
      >
        <Icon name="checklist" :size="12" />
        {{ batch.active.value ? '退出多选' : '多选' }}
      </button>
      <button class="vv-btn is-tiny is-ghost" :disabled="seeding" title="补回缺失的默认音效（不覆盖已修改的备注和分组）" @click="restoreBuiltins">
        <Icon name="refresh" :size="12" />
        {{ seeding ? '拉取中…' : '默认音效' }}
      </button>
      <label class="vv-btn is-tiny is-primary">
        <Icon name="upload" :size="12" />
        导入音频 / 包
        <input type="file" accept="audio/*,.zip,.json,application/zip,application/json" multiple style="display: none" @change="onImport" />
      </label>
    </div>
    <p class="vv-hint">
      {{ total ? `${total} 个版本 · ${groups.length} 个音效/氛围音名（默认音效托管在 GitHub，点播自动缓存，可改备注或删除）` : '正在加载默认音效库…也可以导入 mp3 / wav / zip / json 音效包' }}
    </p>
  </div>

  <div class="vv-card">
    <div style="display: flex; flex-direction: column; gap: 8px">
      <input v-model="query" class="vv-input" style="width: 100%" placeholder="搜索音效名 / 分组 / 备注" />
      <div style="display: flex; gap: 8px; align-items: stretch">
        <div style="flex: 1 1 0; min-width: 0">
          <SheetSelect title="按分组筛选" :model-value="groupFilter" :options="groupOptions" @update="groupFilter = $event" />
        </div>
        <div style="flex: 1 1 0; min-width: 0">
          <SheetSelect title="按类型筛选" :model-value="kindFilter" :options="kindOptions" @update="kindFilter = $event" />
        </div>
      </div>
      <div v-if="folders.length" class="vv-chips" style="justify-content: space-between; align-items: center">
        <span class="vv-hint">{{ folders.length }} 个分组 · {{ filtered.length }} 个声音</span>
        <button v-if="!query.trim() && !groupFilter" class="vv-btn is-tiny is-ghost" @click="toggleAllFolders">
          {{ allFoldersOpen ? '全部收起' : '全部展开' }}
        </button>
      </div>
    </div>
  </div>

  <!-- 缺失音效：正文里标了、库里还没有 -->
  <div v-if="visibleMissing.length || ignoredHitCount" class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">缺失音效</span>
      <span v-if="visibleMissing.length" class="vv-badge">{{ visibleMissing.length }}</span>
      <span class="vv-spacer" />
      <button v-if="ignoredHitCount" class="vv-btn is-tiny is-ghost" @click="restoreIgnoredMissing">
        恢复已忽略 ({{ ignoredHitCount }})
      </button>
      <button v-if="visibleMissing.length" class="vv-btn is-tiny is-ghost" title="忽略当前全部缺失音效提示" @click="ignoreAllMissing">
        全部忽略
      </button>
      <button class="vv-btn is-tiny is-icon is-ghost" title="重新扫一遍聊天里的音效标记" @click="refreshMissing">
        <Icon name="refresh" :size="13" />
      </button>
      <button v-if="visibleMissing.length" class="vv-btn is-tiny is-primary" :disabled="!!genBusy" title="按名字逐个现场生成（每个都会花 ElevenLabs 额度）" @click="generateAll">
        <Icon name="sparkles" :size="12" />
        全部生成
      </button>
    </div>
    <p v-if="visibleMissing.length" class="vv-hint">正文里标了这些名字，但库里没有，点 ♪ 是没声音的。点星号现场生成，或点 × 忽略。</p>
    <p v-else class="vv-hint">已忽略 {{ ignoredHitCount }} 个缺失音效提示，可点右上角随时恢复。</p>
    <div v-for="name in visibleMissing" :key="name" class="vv-role-row" style="cursor: default">
      <span class="vv-role-main">
        <span class="vv-role-name">♪ {{ name }}</span>
        <span class="vv-hint">{{ genBusy === name ? '生成中…' : '正文里用到，库里还没有' }}</span>
      </span>
      <button class="vv-btn is-icon is-ghost" title="按这个名字现场生成一个音效" :disabled="!!genBusy" @click="generateFor(name)">
        <Icon name="sparkles" :size="14" />
      </button>
      <button class="vv-btn is-icon is-ghost" title="忽略这个缺失音效提示" @click="ignoreMissing(name)">
        <Icon name="close" :size="14" />
      </button>
    </div>
  </div>

  <!-- 现场生成：文字描述 → 音效（ElevenLabs sound-generation） -->
  <div class="vv-card">
    <button class="vv-group-head" type="button" @click="genOpen = !genOpen">
      <Icon name="chevronDown" :size="13" class="vv-chevron" :class="{ 'is-closed': !genOpen }" />
      <span>现场生成音效</span>
      <i />
      <span class="vv-hint" :title="genReason || 'ElevenLabs'">{{ genReason ? '需要配置' : 'ElevenLabs' }}</span>
    </button>
    <div v-if="genOpen" class="vv-set-group">
      <p class="vv-hint">
        用 ElevenLabs 按文字描述造一段音效，做好直接进库。名字要和正文里写的一致
        （正文里 <code>&lt;sfx&gt;雨声&lt;/sfx&gt;</code> 就填「雨声」）。
      </p>
      <p v-if="genReason" class="vv-hint" style="color: var(--vv-danger)">{{ genReason }}</p>
      <div class="vv-set-row is-column">
        <div class="vv-set-text"><span>名字</span><small>正文里的音效名，一个字都别差</small></div>
        <input v-model="genName" class="vv-input" placeholder="雨声" />
      </div>
      <div class="vv-set-row is-column">
        <div class="vv-set-text"><span>描述</span><small>越具体越准；英文效果最好</small></div>
        <textarea v-model="genPrompt" class="vv-textarea" rows="3" spellcheck="false" placeholder="Rain tapping on a window, close and steady, no music, no voices" />
      </div>
      <div class="vv-set-row">
        <div class="vv-set-text"><span>时长</span><small>{{ genSeconds ? `${genSeconds.toFixed(1)} 秒` : '自动（由 ElevenLabs 定）' }}</small></div>
        <div class="vv-range">
          <input type="range" min="0" max="30" step="0.5" :value="genSeconds" @input="genSeconds = Number(($event.target as HTMLInputElement).value)" />
          <span>{{ genSeconds ? `${genSeconds.toFixed(1)}s` : '自动' }}</span>
        </div>
      </div>
      <div class="vv-set-row">
        <div class="vv-set-text"><span>贴着描述的程度</span><small>越高越照描述来</small></div>
        <div class="vv-range">
          <input type="range" min="0" max="1" step="0.05" :value="genInfluence" @input="genInfluence = Number(($event.target as HTMLInputElement).value)" />
          <span>{{ Math.round(genInfluence * 100) }}%</span>
        </div>
      </div>
      <div class="vv-chips is-right">
        <button class="vv-btn is-tiny is-primary" :disabled="!!genBusy || !!genReason" @click="generateCustom">
          <Icon name="sparkles" :size="12" />
          {{ genBusy ? '生成中…' : '生成并入库' }}
        </button>
      </div>
    </div>
  </div>

  <div v-if="!filtered.length" class="vv-empty">
    <span class="vv-empty-icon"><Icon name="volume" :size="22" /></span>
    <h3>{{ total ? '没有符合条件的音效' : '音效库还是空的' }}</h3>
    <p>{{ total ? '换个关键词或把筛选切回全部。' : '点右上角「导入音频」选几个文件，它们会存在本地数据库里。' }}</p>
  </div>

  <div v-for="bucket in folders" :key="bucket.folder" class="vv-card">
    <button class="vv-group-head" type="button" @click="toggleFolder(bucket.folder)">
      <Icon name="chevronDown" :size="13" class="vv-chevron" :class="{ 'is-closed': !isFolderOpen(bucket.folder) }" />
      <span>{{ bucket.folder }}</span>
      <span v-if="bucket.ambCount" class="vv-badge" style="background: color-mix(in srgb, var(--vv-accent, #7c8cff) 18%, transparent); color: var(--vv-accent, #7c8cff)">
        氛围音 {{ bucket.ambCount }}
      </span>
      <span v-if="bucket.sfxCount" class="vv-badge">音效 {{ bucket.sfxCount }}</span>
      <i />
      <span class="vv-hint">{{ bucket.items.length }} 项</span>
    </button>

    <div v-if="isFolderOpen(bucket.folder)" style="display: flex; flex-direction: column; gap: 10px; padding-top: 8px">
      <div
        v-for="group in bucket.items"
        :key="group.name"
        style="border-top: 1px solid var(--vv-line, rgba(128,128,128,0.16)); padding-top: 8px"
      >
        <div class="vv-card-head" style="margin-bottom: 4px">
          <span class="vv-card-title">{{ group.name }}</span>
          <span
            v-if="group.hasAmbience"
            class="vv-badge"
            style="background: color-mix(in srgb, var(--vv-accent, #7c8cff) 18%, transparent); color: var(--vv-accent, #7c8cff)"
          >
            氛围音{{ group.layers.length ? ` · ${group.layers.join('/')}` : '' }}
          </span>
          <span v-if="group.hasSfx" class="vv-badge">音效</span>
          <span v-if="group.rows.length > 1" class="vv-badge">{{ group.rows.length }} 版</span>
          <span class="vv-spacer" />
          <button class="vv-btn is-tiny is-icon is-ghost" title="随机播一个版本" @click="playRandom(group.name)">
            <Icon name="play" :size="13" />
          </button>
        </div>

        <div
          v-for="row in group.rows"
          :key="row.id"
          class="vv-role-row"
          :class="{ 'is-batch-on': batch.active.value, 'is-selected': batch.active.value && batch.isSelected(row.id) }"
          style="cursor: default"
          @click="onSoundRowClick(row, $event)"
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
          <button class="vv-play" :class="{ 'is-on': app.playing === row.id }" :title="app.playing === row.id ? '停止' : '播放'" @click.stop="play(row)">
            <Icon :name="app.playing === row.id ? 'stop' : 'play'" :size="12" />
          </button>
          <span class="vv-role-main">
            <span class="vv-role-name">{{ row.name }}</span>
            <span class="vv-hint">
              {{ KIND_TEXT[row.kind] }}{{ row.kind === 'ambience' && row.layer ? ` · ${LAYER_TEXT[row.layer as 'bed' | 'dot']}` : '' }}{{ row.strength ? ` · ${row.strength}` : '' }}{{ row.describe ? ` · ${row.describe}` : '' }}
            </span>
          </span>
          <button class="vv-btn is-icon is-ghost" :title="editing === row.id ? '收起' : '编辑'" @click.stop="editing = editing === row.id ? '' : row.id">
            <Icon name="sliders" :size="14" />
          </button>
          <button class="vv-btn is-icon is-ghost is-danger" title="删除这个文件" @click.stop="drop(row.id)">
            <Icon name="trash" :size="14" />
          </button>
        </div>

        <!-- 就地编辑某个版本 -->
        <template v-for="row in group.rows" :key="`edit-${row.id}`">
          <div v-if="editing === row.id" class="vv-picker" style="margin-top: 6px">
            <div class="vv-set-row">
              <div class="vv-set-text"><span>名字</span><small>同名 = 同一个音效的不同版本</small></div>
              <input class="vv-input" :value="row.name" @change="patch(row, { name: ($event.target as HTMLInputElement).value.trim() || row.name })" />
            </div>
            <div class="vv-set-row">
              <div class="vv-set-text"><span>分组</span></div>
              <input class="vv-input" :value="row.group" placeholder="雨 / 室内 / 战斗 …" @change="patch(row, { group: ($event.target as HTMLInputElement).value.trim() })" />
            </div>
            <div class="vv-set-row is-column">
              <div class="vv-set-text"><span>备注（给 AI 看的用途说明）</span><small>标注时会一起发给模型，帮助它挑准音效</small></div>
              <input class="vv-input" :value="row.describe || ''" placeholder="例如：雨点敲窗、轻微关门声…" @change="patch(row, { describe: ($event.target as HTMLInputElement).value.trim() })" />
            </div>
            <div class="vv-set-row">
              <div class="vv-set-text"><span>类型</span></div>
              <SheetSelect
                compact
                title="类型"
                :model-value="row.kind"
                :options="[
                  { value: 'sfx', label: '音效', hint: '响一下就完' },
                  { value: 'ambience', label: '氛围音', hint: '场景的底色，循环播' },
                ]"
                @update="(value) => patch(row, { kind: value as SoundKind })"
              />
            </div>
            <div v-if="row.kind === 'ambience'" class="vv-set-row">
              <div class="vv-set-text"><span>层</span><small>底子一直循环；点缀偶尔冒一下</small></div>
              <SheetSelect
                compact
                title="层"
                :model-value="row.layer"
                :options="[
                  { value: 'bed', label: '底子' },
                  { value: 'dot', label: '点缀' },
                ]"
                @update="(value) => patch(row, { layer: value as SoundLayer })"
              />
            </div>
            <div class="vv-set-row">
              <div class="vv-set-text"><span>轻重</span><small>模型写「轻 / 重」时优先挑这一档</small></div>
              <SheetSelect
                compact
                title="轻重"
                :model-value="row.strength"
                :options="[
                  { value: '', label: '不标' },
                  { value: '轻', label: '轻' },
                  { value: '重', label: '重' },
                ]"
                @update="(value) => patch(row, { strength: value as SoundStrength })"
              />
            </div>
            <p class="vv-hint vv-mono">
              {{ row.mime }} · {{ (row.size / 1024).toFixed(0) }} KB{{ row.seconds ? ` · ${row.seconds.toFixed(1)}s` : '' }}{{ row.source === 'eleven' ? ' · 现场生成' : '' }}
            </p>
          </div>
        </template>
      </div>
    </div>
  </div>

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
      title="批量改分组"
      placeholder="改分组…"
      :model-value="''"
      :options="batchGroupOptions"
      @update="(value) => batchPatchSounds({ group: value }, '分组')"
    />
    <SheetSelect
      compact
      title="批量改类型"
      placeholder="改类型…"
      :model-value="''"
      :options="[
        { value: 'sfx', label: '音效（响一下）' },
        { value: 'ambience', label: '氛围音（循环底色）' },
      ]"
      @update="(value) => batchPatchSounds({ kind: value as SoundKind }, '类型')"
    />
    <span class="vv-spacer" />
    <button type="button" class="vv-btn is-tiny is-danger" :disabled="!batch.count.value" @click="batchDeleteSounds">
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
