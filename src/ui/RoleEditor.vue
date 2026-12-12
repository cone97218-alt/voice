<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { getEngine, listEngines } from '@/engines';
import { audition } from '@/core/tts';
import { parseAliases, testLineFor, type RoleBinding, type RoleScope } from '@/core/settings';
import { translateText } from '@/core/translate';
import { addFavorite, listFavorites, saveFavorite, AGES, FIXED_TAGS, GENDERS, type FavoriteVoice } from '@/core/voices';
import { app, playBlob, toast } from '@/state/app';
import { hostDocument } from '@/core/env';
import { useSettings } from '@/state/useSettings';
import Icon from './Icon.vue';
import LangChips from './LangChips.vue';
import SheetSelect from './SheetSelect.vue';

/**
 * 角色设置：**弹窗**（比设置弹层更高、更宽一点），不是全屏页。
 *
 * 手感（用户 2026-12-12 的反馈）：整块糊上去太突兀，改成四周留白 + 缩放淡入；
 * 头部压到一条（名字输入 + 作用域下拉 + 关闭），说明小字并到名字下面一行，
 * 底部只留图标键（试听 / 删除 / 保存），不再有一排文字按钮。
 *
 * 字段顺序照 §6.6.2：名字 / 别名 / 台词语言 → 作用域（头部的下拉）→ 引擎 / 模型 → 声音 → 语速 / 音量
 * → 自定义试听台词（台词 + 情绪）→ 底部保存。**点保存才写进设置**。
 */

const props = defineProps<{ role: RoleBinding; creating: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'save', value: RoleBinding): void;
  (e: 'remove', id: string): void;
  /** 左右滑：-1 = 上一个人，1 = 下一个人（§6.6.2） */
  (e: 'sibling', direction: number): void;
}>();

const settings = useSettings();
const engines = computed(() => listEngines());

/**
 * Teleport 的目标：面板根节点 `.vv-root`。
 *
 * ⚠️ 必须从**宿主的 document** 里找：整个 Vue 应用是挂到宿主页面上的
 * （main.ts 把容器 append 到 hostDocument.body），iframe 自己的 document 里没有 `.vv-root`。
 * 用错 document 的后果是"点了没反应"——Teleport 找不到目标就整块不渲染（控制台只有一条 warning）。
 */
const modalLayer = (hostDocument.querySelector('.vv-root') as HTMLElement | null) || hostDocument.body;

/** 草稿：保存前所有改动都在这里 */
const draft = reactive<RoleBinding>({ ...props.role });

const busy = ref<'' | 'preview' | 'voices'>('');
const translating = ref(false);
const confirmRemove = ref(false);
const voiceOpen = ref(false);
const query = ref('');
const voices = ref<Array<{ id: string; name: string; info?: string }>>([]);
/** 音色库（IndexedDB 里收藏的音色） */
const libOpen = ref(false);
const favs = ref<FavoriteVoice[]>([]);
/** 刚收藏的那一条：**就在这个面板里改**，不用先关掉角色再去音色页（v0.3.0） */
const favEdit = ref<FavoriteVoice | null>(null);
/** 滑块锁定：锁上就拖不动，防误触 */
const locked = reactive<Record<string, boolean>>({});

const engine = computed(() => getEngine(draft.engine));
const models = computed(() => engine.value?.models || []);
const aliases = computed(() => parseAliases(draft.alias));

const SCOPE_OPTIONS = [
  { value: 'chat', label: '聊天', hint: '最窄：只在这一份聊天里出现' },
  { value: 'role', label: '角色', hint: '默认：属于这张角色卡，它的每份聊天都有' },
  { value: 'global', label: '全局', hint: '最广：任何聊天、任何人物都有' },
];

const scopeText = computed(() => ({ chat: '聊天', role: '角色', global: '全局' })[draft.scope]);

/** 试听念哪一句：勾了自定义就用自定义，否则按这个人的台词语言去设置里取。 */
const previewText = computed(() => {
  if (draft.useTestLine && draft.testLine.trim()) return draft.testLine.trim();
  return testLineFor(draft.language, settings.value.general.testLines) || '雨还没停。再坐一会儿吧。';
});

async function preview(): Promise<void> {
  if (!draft.voice.trim()) {
    toast('warning', '还没选音色，先选一个再试听');
    return;
  }
  busy.value = 'preview';
  try {
    const blob = await audition({
      engine: draft.engine,
      model: draft.model || undefined,
      voice: draft.voice,
      language: draft.language,
      speed: draft.speed,
      volume: draft.volume,
      text: previewText.value,
      emotion: draft.useTestLine ? draft.testEmotion : '',
    });
    await playBlob(blob, draft.id || 'preview');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    busy.value = '';
  }
}

async function loadVoices(): Promise<void> {
  const def = getEngine(draft.engine);
  if (!def?.voices) {
    toast('warning', '这家引擎没有音色列表，直接在框里填音色 ID');
    return;
  }
  busy.value = 'voices';
  try {
    const conn = settings.value.connections[draft.engine] || {};
    const key = conn.keys?.[Number(conn.current) || 0] || null;
    const list = await def.voices(conn, { key, keys: conn.keys || [] }, query.value || '');
    voices.value = list;
    voiceOpen.value = true;
    if (!list.length) toast('warning', '没有读到音色，检查密钥或中转');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    busy.value = '';
  }
}

/** 从音色库挑一个：只列这家引擎的；被别人独占绑定的不给用（§6.7.3） */
async function openLibrary(): Promise<void> {
  libOpen.value = !libOpen.value;
  if (!libOpen.value) return;
  const all = await listFavorites();
  favs.value = all.filter((row) => row.engine === draft.engine);
  if (!favs.value.length) toast('info', '音色库里还没有这家引擎的音色');
}

function availableInLibrary(row: FavoriteVoice): boolean {
  return !row.exclusiveTo || row.exclusiveTo === draft.name.trim();
}

function pickFromLibrary(row: FavoriteVoice): void {
  if (!availableInLibrary(row)) {
    toast('warning', `这个音色被「${row.exclusiveTo}」独占绑定了`);
    return;
  }
  draft.voice = row.voice;
  if (row.lang) draft.language = row.lang;
  libOpen.value = false;
}

/** 顺手收藏当前这个音色（写进音色库） */
async function favoriteCurrent(): Promise<void> {
  const voice = draft.voice.trim();
  if (!voice) {
    toast('warning', '先填一个音色 ID 再收藏');
    return;
  }
  try {
    const row = await addFavorite({ engine: draft.engine, voice, name: draft.name || voice, lang: draft.language });
    // v0.3.0：收藏完**就地展开这张音色卡**（原来要先关角色、再去音色页，太绕）
    favEdit.value = { ...row };
    app.voiceEdit = row.id;
    toast('success', '已收藏：下面把性别 / 年龄 / 分组 / 标签补一下，改完自动存');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

/** 音色卡上的改动：立刻写进音色库（不跟着角色的「保存」走） */
async function saveFav(patch: Partial<FavoriteVoice>): Promise<void> {
  const row = favEdit.value;
  if (!row) return;
  Object.assign(row, patch);
  try {
    await saveFavorite({ ...row });
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  }
}

function toggleFavTag(tag: string): void {
  const row = favEdit.value;
  if (!row) return;
  void saveFav({ tags: row.tags.includes(tag) ? row.tags.filter((item) => item !== tag) : [...row.tags, tag] });
}

const FAV_GENDERS = [{ value: '', label: '不指定' }, ...GENDERS.map(([id, label]) => ({ value: id, label }))];
const FAV_AGES = [{ value: '', label: '不指定' }, ...AGES.map(([id, label]) => ({ value: id, label }))];

function save(): void {
  if (!draft.name.trim()) {
    toast('warning', '先给它起个名字（要和正文里说话的那个人一致）');
    return;
  }
  emit('save', {
    ...draft,
    name: draft.name.trim(),
    alias: draft.alias.trim(),
    voice: draft.voice.trim(),
    testLine: draft.testLine,
    testEmotion: draft.testEmotion.trim(),
  });
}

function askRemove(): void {
  if (!confirmRemove.value) {
    confirmRemove.value = true;
    return;
  }
  emit('remove', draft.id);
}

/* 左右滑动切上一个人 / 下一个人（草稿里改的东西不保存就滑走会丢，所以只在没改过的地方接管） */
let swipeX = 0;
let swipeY = 0;

function onTouchStart(event: TouchEvent): void {
  const touch = event.touches[0];
  if (!touch) return;
  swipeX = touch.clientX;
  swipeY = touch.clientY;
}

function onTouchEnd(event: TouchEvent): void {
  const touch = event.changedTouches[0];
  if (!touch) return;
  const dx = touch.clientX - swipeX;
  const dy = touch.clientY - swipeY;
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea, .vv-pick-field, .vv-pick-menu, .vv-range, .vv-picker')) return;
  emit('sibling', dx < 0 ? 1 : -1);
}

function setScope(scope: string): void {
  draft.scope = scope as RoleScope;
}

/**
 * 一键翻译：把现在这句台词翻成这个人的台词语言。
 * 用的是公共翻译接口（core/translate.ts），不走 AI 模型——就一句话，没必要。
 */
async function translateLine(): Promise<void> {
  const source = draft.testLine.trim() || previewText.value;
  if (!source) {
    toast('warning', '先写点文字再翻译');
    return;
  }
  translating.value = true;
  try {
    draft.testLine = await translateText(source, draft.language);
    draft.useTestLine = true;
    toast('success', `已翻成 ${draft.language || '默认语言'}`);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    translating.value = false;
  }
}
</script>

<template>
  <!--
    Teleport 到 .vv-root（面板外面）：角色设置要铺满整个圆角面板，
    但页面内容裹在 .vv-body-inner 里，而它有 `transform: translateY(0)`——
    transform 会把 position: fixed 的包含块从"整块面板"改成"这一层滚动内容"，
    于是 100% 高度只能拿到内容的高度，弹窗永远只有"很短的一小节"（用户两次反馈的就是这个）。
    挪到 .vv-root 下以后，包含块就是宿主视口，尺寸直接照面板那套写（见 main.css .is-plain）。
  -->
  <Teleport :to="modalLayer">
    <div class="vv-modal-wrap is-plain" @click.self="emit('close')" @touchstart.passive="onTouchStart" @touchend="onTouchEnd">
      <section class="vv-modal" role="dialog" :aria-label="`角色设置：${draft.name || '新角色'}`">
      <!-- 头：名字 + 作用域下拉 + 关闭，只有一条 -->
      <header class="vv-modal-head">
        <div class="vv-modal-title">
          <input :value="draft.name" placeholder="角色名" spellcheck="false" @input="draft.name = ($event.target as HTMLInputElement).value" />
          <span class="vv-modal-sub">
            {{ scopeText }}档 · 试听：{{ previewText }}
          </span>
        </div>
        <button class="vv-round" type="button" title="关闭" aria-label="关闭" @click="emit('close')">
          <Icon name="close" :size="15" />
        </button>
      </header>

      <div class="vv-modal-body">
        <!-- 作用域：一行下拉（v0.2.12 从头部挪进来，避免展开时把头部撑高） -->
        <div class="vv-set-row">
          <div class="vv-set-text">
            <span>作用域</span>
            <small>{{ SCOPE_OPTIONS.find((item) => item.value === draft.scope)?.hint }}</small>
          </div>
          <SheetSelect title="作用域" :model-value="draft.scope" :options="SCOPE_OPTIONS" @update="setScope" />
        </div>

        <!-- 名字 / 别名 / 台词语言 -->
        <div class="vv-set-row">
          <div class="vv-set-text">
            <span>别名</span>
            <small>可写多个，用「、」「，」或空格分开{{ aliases.length > 1 ? `（现在是 ${aliases.length} 个）` : '' }}</small>
          </div>
          <input
            class="vv-input"
            :value="draft.alias"
            placeholder="小柏、阿柏"
            @change="draft.alias = ($event.target as HTMLInputElement).value"
          />
        </div>

        <div class="vv-set-row is-column">
          <div class="vv-set-text"><span>台词语言</span><small>试听台词按这个语种自动挑</small></div>
          <LangChips :model-value="draft.language" @update="(value) => (draft.language = value)" />
        </div>

        <!-- 引擎 / 模型 -->
        <div class="vv-set-row">
          <div class="vv-set-text"><span>引擎</span></div>
          <SheetSelect
            title="选择引擎"
            :model-value="draft.engine"
            :options="engines.map((def) => ({ value: def.id, label: def.name }))"
            @update="(value) => ((draft.engine = value), (draft.model = ''), (draft.voice = ''))"
          />
        </div>
        <div class="vv-set-row">
          <div class="vv-set-text"><span>模型</span><small>留空跟随引擎页的设置</small></div>
          <SheetSelect
            title="选择模型"
            :model-value="draft.model"
            :options="[{ value: '', label: '跟随引擎设置' }, ...models.map((model) => ({ value: model, label: model }))]"
            @update="(value) => (draft.model = value)"
          />
        </div>

        <!-- 声音：手动建角色只要这几件事——填 / 搜、收藏、从库里挑 -->
        <div class="vv-set-row is-column">
          <div class="vv-set-text">
            <span>声音</span>
            <small>手填音色 ID 或从引擎里搜 · ＋ 收藏进库 · ◎ 从库里挑一个</small>
          </div>
          <div class="vv-chips">
            <input
              class="vv-input"
              style="flex: 1 1 auto; min-width: 0"
              :value="draft.voice"
              placeholder="音色 ID"
              @change="draft.voice = ($event.target as HTMLInputElement).value"
            />
            <button class="vv-btn is-icon" :disabled="busy === 'voices'" title="从引擎里搜音色" @click="loadVoices">
              <Icon :name="busy === 'voices' ? 'clock' : 'search'" :size="14" />
            </button>
            <button class="vv-btn is-icon" :disabled="busy === 'preview'" title="试听" @click="preview">
              <Icon :name="busy === 'preview' ? 'clock' : 'play'" :size="14" />
            </button>
            <button class="vv-btn is-icon is-ghost" title="从音色库挑" @click="openLibrary">
              <Icon name="disc" :size="14" />
            </button>
            <button class="vv-btn is-icon is-ghost" title="把这个音色收藏进音色库" @click="favoriteCurrent">
              <Icon name="plus" :size="14" />
            </button>
          </div>

          <!-- 刚收藏的音色卡：就在角色面板里改完（v0.3.0） -->
          <div v-if="favEdit" class="vv-fav-form">
            <div class="vv-fav-grid">
              <div class="vv-fav-field">
                <label>名字</label>
                <input
                  class="vv-input"
                  :value="favEdit.name"
                  placeholder="你认得出来的叫法"
                  @change="saveFav({ name: ($event.target as HTMLInputElement).value })"
                />
              </div>
              <div class="vv-fav-field">
                <label>分组（自己起名）</label>
                <input
                  class="vv-input"
                  :value="favEdit.group || ''"
                  placeholder="主角 / 旁白 / 反派…"
                  @change="saveFav({ group: ($event.target as HTMLInputElement).value })"
                />
              </div>
            </div>
            <div class="vv-fav-grid">
              <div class="vv-fav-field">
                <label>性别</label>
                <SheetSelect compact title="性别" :model-value="favEdit.gender || ''" :options="FAV_GENDERS" @update="saveFav({ gender: $event })" />
              </div>
              <div class="vv-fav-field">
                <label>年龄</label>
                <SheetSelect compact title="年龄" :model-value="favEdit.age || ''" :options="FAV_AGES" @update="saveFav({ age: $event })" />
              </div>
            </div>
            <div class="vv-fav-field">
              <label>标签（固定词表）</label>
              <div class="vv-chips">
                <button
                  v-for="tag in FIXED_TAGS"
                  :key="tag"
                  type="button"
                  class="vv-chip"
                  :class="{ 'is-on': favEdit.tags.includes(tag) }"
                  @click="toggleFavTag(tag)"
                >
                  {{ tag }}
                </button>
              </div>
            </div>
            <div class="vv-chips is-right">
              <span class="vv-spacer" />
              <button class="vv-btn is-tiny" @click="favEdit = null">收起</button>
            </div>
          </div>

          <!-- 音色库（IndexedDB 里收藏的） -->
          <div v-if="libOpen" class="vv-picker">
            <div v-if="favs.length" class="vv-list" style="max-height: 220px; overflow-y: auto">
              <div
                v-for="item in favs"
                :key="item.id"
                class="vv-list-row"
                :class="{ 'is-picked': draft.voice === item.voice }"
                role="button"
                tabindex="0"
                @click="pickFromLibrary(item)"
                @keydown.enter="pickFromLibrary(item)"
              >
                <span class="vv-row-main vv-ellipsis">
                  <b style="font-size: 12.5px; font-weight: 600">{{ item.name }}</b>
                  <span class="vv-hint"> · {{ item.lang || '未分语种' }}{{ item.exclusiveTo ? ` · 只给 ${item.exclusiveTo}` : '' }}</span>
                </span>
                <Icon v-if="draft.voice === item.voice" name="check" :size="13" style="color: var(--vv-accent); flex: none" />
              </div>
            </div>
            <p v-else class="vv-hint">这家引擎在音色库里还没有收藏。</p>
          </div>
          <div v-if="voiceOpen" class="vv-picker">
            <div class="vv-chips">
              <input v-model="query" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="搜索音色名或 ID" @keydown.enter="loadVoices" />
              <button class="vv-btn is-tiny is-ghost" @click="voiceOpen = false">收起</button>
            </div>
            <div v-if="voices.length" class="vv-list" style="max-height: 220px; overflow-y: auto">
              <div
                v-for="item in voices"
                :key="item.id"
                class="vv-list-row"
                :class="{ 'is-picked': draft.voice === item.id }"
                role="button"
                tabindex="0"
                @click="((draft.voice = item.id), (voiceOpen = false))"
                @keydown.enter="((draft.voice = item.id), (voiceOpen = false))"
              >
                <span class="vv-row-main vv-ellipsis" :title="item.info || item.name">
                  <b style="font-size: 12.5px; font-weight: 600">{{ item.name }}</b>
                  <span v-if="item.info" class="vv-hint"> · {{ item.info }}</span>
                </span>
                <Icon v-if="draft.voice === item.id" name="check" :size="13" style="color: var(--vv-accent); flex: none" />
              </div>
            </div>
            <p v-else class="vv-hint">还没有读到音色。</p>
          </div>
        </div>

        <!-- 语速 / 音量：滑块旁边一个小锁，锁上就拖不动 -->
        <div class="vv-set-row">
          <div class="vv-set-text"><span>语速</span><small>1 = 原始；只在这家引擎支持时生效</small></div>
          <div class="vv-range">
            <input
              type="range"
              min="0.5"
              max="2"
              step="0.05"
              :value="draft.speed"
              :disabled="locked.speed === true"
              @input="draft.speed = Number(($event.target as HTMLInputElement).value)"
            />
            <span>{{ draft.speed.toFixed(2) }}</span>
            <button
              type="button"
              class="vv-lock"
              :class="{ 'is-locked': locked.speed }"
              :title="locked.speed ? '解锁语速' : '锁住语速，防误触'"
              :aria-pressed="locked.speed === true"
              @click="locked.speed = !locked.speed"
            >
              <Icon :name="locked.speed ? 'lock' : 'unlock'" :size="13" />
            </button>
          </div>
        </div>
        <div class="vv-set-row">
          <div class="vv-set-text"><span>音量</span><small>只影响这一个人</small></div>
          <div class="vv-range">
            <input
              type="range"
              min="0.2"
              max="2"
              step="0.05"
              :value="draft.volume"
              :disabled="locked.volume === true"
              @input="draft.volume = Number(($event.target as HTMLInputElement).value)"
            />
            <span>{{ Math.round(draft.volume * 100) }}%</span>
            <button
              type="button"
              class="vv-lock"
              :class="{ 'is-locked': locked.volume }"
              :title="locked.volume ? '解锁音量' : '锁住音量，防误触'"
              :aria-pressed="locked.volume === true"
              @click="locked.volume = !locked.volume"
            >
              <Icon :name="locked.volume ? 'lock' : 'unlock'" :size="13" />
            </button>
          </div>
        </div>

        <!-- 自定义试听台词：台词 + 情绪，都跟着这条记录保存 -->
        <div class="vv-set-row is-switch">
          <div class="vv-set-text">
            <span>自定义试听台词</span>
            <small>不勾就用设置里「按语种」的那一句</small>
          </div>
          <button
            type="button"
            class="vv-switch"
            :class="{ 'is-on': draft.useTestLine }"
            :aria-pressed="draft.useTestLine"
            @click="draft.useTestLine = !draft.useTestLine"
          >
            <span />
          </button>
        </div>
        <template v-if="draft.useTestLine">
          <div class="vv-set-row is-column">
            <div class="vv-set-text"><span>这句台词</span><small>只用于试听，不影响正文配音</small></div>
            <textarea
              class="vv-textarea"
              rows="2"
              :value="draft.testLine"
              placeholder="雨还没停。再坐一会儿吧。"
              @input="draft.testLine = ($event.target as HTMLTextAreaElement).value"
            />
            <div class="vv-chips is-right">
              <button class="vv-btn is-tiny" :disabled="translating" title="翻成这个人的台词语言（用公共翻译接口，不烧 token）" @click="translateLine">
                <Icon :name="translating ? 'clock' : 'refresh'" :size="12" />
                {{ translating ? '翻译中' : '译成台词语言' }}
              </button>
            </div>
          </div>
          <div class="vv-set-row">
            <div class="vv-set-text"><span>情绪</span><small>各家写法不同，见引擎页；留空 = 不指定</small></div>
            <input
              class="vv-input"
              :value="draft.testEmotion"
              placeholder="平静 / 温柔 …"
              @change="draft.testEmotion = ($event.target as HTMLInputElement).value"
            />
          </div>
        </template>
      </div>

      <!-- 底部：只有图标键 -->
      <footer class="vv-modal-foot">
        <button class="vv-btn is-icon is-ghost is-danger" :title="confirmRemove ? '再点一次确认删除' : '删除这个人'" @click="askRemove">
          <Icon name="trash" :size="15" />
        </button>
        <span class="vv-spacer" />
        <button class="vv-btn is-icon is-ghost" :disabled="busy === 'preview'" title="试听" @click="preview">
          <Icon :name="busy === 'preview' ? 'clock' : 'play'" :size="15" />
        </button>
        <button class="vv-btn is-icon is-primary" title="保存" @click="save">
          <Icon name="check" :size="15" />
        </button>
      </footer>
      </section>
    </div>
  </Teleport>
</template>
