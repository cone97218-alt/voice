<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import {
  KIND_TEXT,
  LAYER_TEXT,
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
import { missingSoundNames, generateSfx, guessPrompt, sfxGenReason } from '@/core/sfxGen';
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

async function generateAll(): Promise<void> {
  const todo = [...missing.value];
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
    if (key && !group.name.toLowerCase().includes(key)) continue;
    const hits = group.rows.filter((row) => {
      if (groupFilter.value && row.group !== groupFilter.value) return false;
      if (kindFilter.value && row.kind !== kindFilter.value) return false;
      return true;
    });
    if (hits.length) out.push({ name: group.name, rows: hits });
  }
  return out;
});

const total = computed(() => rows.value.length);
const shownGroups = computed(() => filtered.value.slice(0, limit.value));

async function reload(): Promise<void> {
  rows.value = await listSounds();
  await refreshMissing();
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
      const { readZip } = await import('@/core/zipread');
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
  try {
    if (app.playing === id) stopAudio();
    if (ambienceOn.value && bedId.value === id) stopAmbience();
    await removeSound(id);
    await reload();
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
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

let dotAudio: HTMLAudioElement | null = null;
let dotUrl = '';

function stopDot(): void {
  if (dotAudio) {
    try {
      dotAudio.pause();
    } catch {
      /* ignore */
    }
    dotAudio = null;
  }
  if (dotUrl) {
    URL.revokeObjectURL(dotUrl);
    dotUrl = '';
  }
}

function stopAmbience(): void {
  ambienceOn.value = false;
  if (dotTimer) {
    clearTimeout(dotTimer);
    dotTimer = null;
  }
  stopDot();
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
    if (dots.length && ambienceOn.value) {
      const pick = dots[Math.floor(Math.random() * dots.length)];
      try {
        stopDot();
        const url = URL.createObjectURL(pick.blob);
        const audio = new Audio(url);
        dotUrl = url;
        dotAudio = audio;
        const cleanup = (): void => {
          if (dotAudio === audio) dotAudio = null;
          if (dotUrl === url) dotUrl = '';
          URL.revokeObjectURL(url);
        };
        audio.onended = cleanup;
        audio.onerror = cleanup;
        void audio.play().catch(cleanup);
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
        导入音频 / 压缩包
        <input type="file" accept="audio/*,.zip,application/zip,application/x-zip-compressed" multiple style="display: none" @change="onImport" />
      </label>
    </div>
    <p class="vv-hint">
      {{ total ? `${total} 个文件 · ${groups.length} 个音效名` : '还没有音效。导入 mp3 / wav / ogg 都行；同名多文件会随机播一个' }}
    </p>
    <p class="vv-hint">可以一次选多个文件，也可以直接丢 .zip 进来（压缩包里的子目录会当分组）。</p>
  </div>

  <div class="vv-card">
    <div class="vv-chips">
      <input v-model="query" class="vv-input" placeholder="搜索音效名" />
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

  <!-- 缺失音效：正文里标了、库里还没有 -->
  <div v-if="missing.length" class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">缺失音效</span>
      <span class="vv-badge">{{ missing.length }}</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-icon is-ghost" title="重新扫一遍聊天里的音效标记" @click="refreshMissing">
        <Icon name="refresh" :size="13" />
      </button>
      <button class="vv-btn is-tiny is-primary" :disabled="!!genBusy" title="按名字逐个现场生成（每个都会花 ElevenLabs 额度）" @click="generateAll">
        <Icon name="sparkles" :size="12" />
        全部生成
      </button>
    </div>
    <p class="vv-hint">正文里标了这些名字，但库里没有，点 ♪ 是没声音的。点右边的星号现场做一个，或者自己导入。</p>
    <div v-for="name in missing" :key="name" class="vv-role-row" style="cursor: default">
      <span class="vv-role-main">
        <span class="vv-role-name">♪ {{ name }}</span>
        <span class="vv-hint">{{ genBusy === name ? '生成中…' : '正文里用到，库里还没有' }}</span>
      </span>
      <button class="vv-btn is-icon is-ghost" title="按这个名字现场生成一个音效" :disabled="!!genBusy" @click="generateFor(name)">
        <Icon name="sparkles" :size="14" />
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
          {{ KIND_TEXT[row.kind] }}{{ row.kind === 'ambience' && row.layer ? ` · ${LAYER_TEXT[row.layer as 'bed' | 'dot']}` : '' }}{{ row.strength ? ` · ${row.strength}` : '' }}{{ row.group ? ` · ${row.group}` : '' }}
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
