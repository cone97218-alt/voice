<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import {
  KIND_TEXT,
  LAYER_TEXT,
  STRENGTH_TEXT,
  groupSounds,
  listSounds,
  nameFromFile,
  newSoundId,
  pickVersion,
  removeSound,
  saveSound,
  type SoundKind,
  type SoundLayer,
  type SoundRow,
  type SoundStrength,
} from '@/core/sounds';
import { app, playBlob, stopAudio, toast } from '@/state/app';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';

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
/* 氛围音播放：底子循环 + 点缀随机（§6.9 G3） */
const bedId = ref('');
const ambienceOn = ref(false);
let bedAudio: HTMLAudioElement | null = null;
let bedUrl = '';
let dotTimer: ReturnType<typeof setTimeout> | null = null;
const busy = reactive<Record<string, string>>({});
/** 分页：一次 40 个音效名，点「显示更多」再加（§6.14） */
const limit = ref(40);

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
  return groups.value.filter((group) => {
    const hits = group.rows.filter((row) => {
      if (groupFilter.value && row.group !== groupFilter.value) return false;
      if (kindFilter.value && row.kind !== kindFilter.value) return false;
      return true;
    });
    if (!hits.length) return false;
    if (!key) return { name: group.name, rows: hits } as { name: string; rows: SoundRow[] };
    return group.name.toLowerCase().includes(key) ? ({ name: group.name, rows: hits } as { name: string; rows: SoundRow[] }) : false;
  }) as Array<{ name: string; rows: SoundRow[] }>;
});

const total = computed(() => rows.value.length);
const shownGroups = computed(() => filtered.value.slice(0, limit.value));

async function reload(): Promise<void> {
  rows.value = await listSounds();
}

async function onImport(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files || [])];
  input.value = '';
  if (!files.length) return;
  let count = 0;
  for (const file of files) {
    try {
      const row: SoundRow = {
        id: newSoundId(),
        name: nameFromFile(file.name) || '未命名',
        group: '',
        kind: 'sfx',
        layer: 'bed',
        strength: 'light',
        mime: file.type || 'audio/mpeg',
        size: file.size,
        at: Date.now(),
        blob: file,
      };
      await saveSound(row);
      count++;
    } catch (error) {
      toast('error', `${file.name} 导入失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await reload();
  if (count) toast('success', `导入了 ${count} 个音频`);
}

async function play(row: SoundRow): Promise<void> {
  if (app.playing === row.id) {
    stopAudio();
    return;
  }
  busy[row.id] = 'play';
  try {
    await playBlob(row.blob, row.id);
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
  if (app.playing === id) stopAudio();
  await removeSound(id);
  await reload();
}

/** 底子（bed）：一直循环；点缀（dot）：每隔 8–25 秒随机挑一个放一下。 */
const bedOptions = computed(() => {
  const beds = rows.value.filter((row) => row.kind === 'ambience' && row.layer === 'bed');
  const seen = new Set<string>();
  const out: Array<{ value: string; label: string }> = [];
  for (const row of beds) {
    if (seen.has(row.name)) continue;
    seen.add(row.name);
    out.push({ value: row.id, label: row.name });
  }
  return out;
});

function stopAmbience(): void {
  ambienceOn.value = false;
  if (dotTimer) {
    clearTimeout(dotTimer);
    dotTimer = null;
  }
  if (bedAudio) {
    try {
      bedAudio.pause();
    } catch {
      /* ignore */
    }
    bedAudio = null;
  }
  if (bedUrl) {
    URL.revokeObjectURL(bedUrl);
    bedUrl = '';
  }
}

function scheduleDot(): void {
  if (dotTimer) clearTimeout(dotTimer);
  if (!ambienceOn.value) return;
  const delay = 8000 + Math.random() * 17000;
  dotTimer = setTimeout(() => {
    const dots = rows.value.filter((row) => row.kind === 'ambience' && row.layer === 'dot');
    if (dots.length) {
      const pick = dots[Math.floor(Math.random() * dots.length)];
      try {
        const url = URL.createObjectURL(pick.blob);
        const audio = new Audio(url);
        audio.onended = () => URL.revokeObjectURL(url);
        void audio.play();
      } catch {
        /* 放不出来就算了，别打断底子 */
      }
    }
    scheduleDot();
  }, delay);
}

async function startAmbience(): Promise<void> {
  const bed = rows.value.find((row) => row.id === bedId.value) || rows.value.find((row) => row.kind === 'ambience' && row.layer === 'bed');
  if (!bed) {
    toast('warning', '先把一个音效设成「氛围音 · 底子」');
    return;
  }
  bedId.value = bed.id;
  stopAmbience();
  bedUrl = URL.createObjectURL(bed.blob);
  bedAudio = new Audio(bedUrl);
  bedAudio.loop = true;
  ambienceOn.value = true;
  try {
    await bedAudio.play();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
    stopAmbience();
    return;
  }
  scheduleDot();
  toast('info', `氛围音开始：${bed.name}`);
}

onMounted(reload);
onBeforeUnmount(stopAmbience);
</script>

<template>
  <div class="vv-card is-bar">
    <div class="vv-bar">
      <span class="vv-bar-title">音效</span>
      <span class="vv-spacer" />
      <label class="vv-btn is-tiny is-primary">
        <Icon name="upload" :size="12" />
        导入音频
        <input type="file" accept="audio/*" multiple style="display: none" @change="onImport" />
      </label>
    </div>
    <p class="vv-hint">
      {{ total ? `${total} 个文件 · ${groups.length} 个音效名` : '还没有音效。导入 mp3 / wav / ogg 都行；同名多文件会随机播一个' }}
    </p>
  </div>

  <div class="vv-card">
    <div class="vv-chips">
      <input v-model="query" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="搜索音效名" />
      <SheetSelect compact title="按分组筛选" :model-value="groupFilter" :options="groupOptions" @update="groupFilter = $event" />
      <SheetSelect compact title="按类型筛选" :model-value="kindFilter" :options="kindOptions" @update="kindFilter = $event" />
    </div>
  </div>

  <!-- 氛围音：底子循环 + 点缀随机 -->
  <div class="vv-card">
    <div class="vv-set-row">
      <div class="vv-set-text"><span>氛围音</span><small>底子一直循环；点缀每隔 8–25 秒随机冒一下</small></div>
      <SheetSelect compact title="选一个底子" :model-value="bedId" :options="bedOptions" @update="bedId = $event" />
    </div>
    <div class="vv-chips is-right" style="padding-top: 8px">
      <button class="vv-btn is-tiny" :class="{ 'is-ghost': ambienceOn }" @click="ambienceOn ? stopAmbience() : startAmbience()">
        <Icon :name="ambienceOn ? 'stop' : 'play'" :size="12" />
        {{ ambienceOn ? '停止氛围音' : '开始氛围音' }}
      </button>
    </div>
  </div>

  <div v-if="!filtered.length" class="vv-empty">
    <span class="vv-empty-icon"><Icon name="volume" :size="22" /></span>
    <h3>{{ total ? '没有符合条件的音效' : '音效库还是空的' }}</h3>
    <p>{{ total ? '换个关键词或把筛选切回全部。' : '点右上角「导入音频」选几个文件，它们会存在本地数据库里。' }}</p>
  </div>

  <div v-for="group in shownGroups" :key="group.name" class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">{{ group.name }}</span>
      <span class="vv-badge">{{ group.rows.length }} 版</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-icon is-ghost" title="随机播一个版本" @click="playRandom(group.name)">
        <Icon name="play" :size="13" />
      </button>
    </div>

    <div v-for="row in group.rows" :key="row.id" class="vv-role-row" style="cursor: default">
      <button class="vv-play" :class="{ 'is-on': app.playing === row.id }" :title="app.playing === row.id ? '停止' : '播放'" @click="play(row)">
        <Icon :name="app.playing === row.id ? 'stop' : 'play'" :size="12" />
      </button>
      <span class="vv-role-main">
        <span class="vv-role-name">{{ row.name }}</span>
        <span class="vv-hint">
          {{ KIND_TEXT[row.kind] }}{{ row.kind === 'ambience' ? ` · ${LAYER_TEXT[row.layer]}` : '' }} · {{ STRENGTH_TEXT[row.strength] }}{{ row.group ? ` · ${row.group}` : '' }}
        </span>
      </span>
      <button class="vv-btn is-icon is-ghost" :title="editing === row.id ? '收起' : '编辑'" @click="editing = editing === row.id ? '' : row.id">
        <Icon name="sliders" :size="14" />
      </button>
      <button class="vv-btn is-icon is-ghost is-danger" title="删除这个文件" @click="drop(row.id)">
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
          <div class="vv-set-text"><span>轻重</span></div>
          <SheetSelect
            compact
            title="轻重"
            :model-value="row.strength"
            :options="[
              { value: 'light', label: '轻' },
              { value: 'heavy', label: '重' },
            ]"
            @update="(value) => patch(row, { strength: value as SoundStrength })"
          />
        </div>
        <p class="vv-hint vv-mono">{{ row.mime }} · {{ (row.size / 1024).toFixed(0) }} KB</p>
      </div>
    </template>
  </div>

  <div v-if="filtered.length > shownGroups.length" class="vv-card">
    <div class="vv-chips is-right">
      <button class="vv-btn is-tiny" @click="limit += 40">显示更多（还有 {{ filtered.length - shownGroups.length }} 个）</button>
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
