<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { getEngine, listEngines } from '@/engines';
import { audition } from '@/core/tts';
import { testLineFor, type RoleBinding, type RoleScope } from '@/core/settings';
import { playBlob, toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import Icon from './Icon.vue';
import LangChips from './LangChips.vue';
import SheetSelect from './SheetSelect.vue';

/**
 * 角色设置：**全屏编辑页**（不是卡片里摊开一堆字段）。
 *
 * 字段顺序照 WORK.md §6.6.2：
 * 名字 / 别名 / 台词语言 → 作用域 → 引擎 → 模型 → 声音 → 语速 / 音量 → 自定义试听台词 → 底部保存。
 *
 * 三条交互约定（用户 2026-12-12 定）：
 * - **点「保存」才写进设置**，中途改动只是草稿（试听用的是草稿值，能边改边听）；
 * - 试听放在音色旁边（顶部也留一个），不再有「生成并缓存一句」；
 * - 删掉 / 保存都简洁：底部右侧两个键，删除点两次确认。
 */

const props = defineProps<{ role: RoleBinding; creating: boolean }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'save', value: RoleBinding): void; (e: 'remove', id: string): void }>();

const settings = useSettings();
const engines = listEngines();

/** 草稿：保存前所有改动都在这里 */
const draft = reactive<RoleBinding>({ ...props.role });

const busy = ref<'' | 'preview' | 'voices'>('');
const confirmRemove = ref(false);
const voiceOpen = ref(false);
const query = ref('');
/** 试听情绪：只用于试听，不写进设置（各家的情绪写法见 §8.2 词表） */
const previewEmotion = ref('');
const voices = ref<Array<{ id: string; name: string; info?: string }>>([]);

const engine = computed(() => getEngine(draft.engine));
const models = computed(() => engine.value?.models || []);
const scopeText = computed(() => ({ chat: '聊天', role: '角色', global: '全局' })[draft.scope]);
const scopeHint = computed(
  () =>
    ({
      chat: '只在这一份聊天里出现；同名时优先于角色档和全局档。',
      role: '属于这张角色卡：它的每一份聊天都自动有，新建聊天不用重设。',
      global: '所有聊天、所有人物都有；同名时让位给角色档和聊天档。',
    })[draft.scope],
);

/** 试听念哪一句：勾了自定义就用自定义，否则按这个人的台词语言去设置里取。 */
const previewText = computed(() => {
  if (draft.useTestLine && draft.testLine.trim()) return draft.testLine.trim();
  return testLineFor(draft.language, settings.value.general.testLines) || '雨还没停。再坐一会儿吧。';
});

function setScope(scope: RoleScope): void {
  draft.scope = scope;
}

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
      emotion: previewEmotion.value.trim(),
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

function save(): void {
  if (!draft.name.trim()) {
    toast('warning', '先给它起个名字（要和正文里说话的那个人一致）');
    return;
  }
  emit('save', { ...draft, name: draft.name.trim(), alias: draft.alias.trim(), voice: draft.voice.trim() });
}

function askRemove(): void {
  if (!confirmRemove.value) {
    confirmRemove.value = true;
    return;
  }
  emit('remove', draft.id);
}
</script>

<template>
  <div class="vv-full">
    <header class="vv-full-head">
      <button class="vv-round" type="button" title="返回" aria-label="返回" @click="emit('close')">
        <Icon name="chevronRight" :size="16" style="transform: rotate(180deg)" />
      </button>
      <div class="vv-full-title">
        <strong>{{ draft.name || (creating ? '新角色' : '角色') }}</strong>
        <small>{{ scopeText }}档 · {{ draft.language }}</small>
      </div>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-primary" :disabled="busy === 'preview'" @click="preview">
        <Icon :name="busy === 'preview' ? 'clock' : 'play'" :size="12" />
        {{ busy === 'preview' ? '试听中' : '试听' }}
      </button>
    </header>

    <div class="vv-full-body">
      <!-- 1. 名字 / 别名 -->
      <div class="vv-set-row">
        <div class="vv-set-text"><span>名字</span><small>和正文里说话的那个人完全一致</small></div>
        <input
          class="vv-input"
          :value="draft.name"
          placeholder="角色名"
          @change="draft.name = ($event.target as HTMLInputElement).value"
        />
      </div>

      <div class="vv-set-row">
        <div class="vv-set-text"><span>别名</span><small>正文里用昵称/简称指代这个人时填</small></div>
        <input
          class="vv-input"
          :value="draft.alias"
          placeholder="可留空"
          @change="draft.alias = ($event.target as HTMLInputElement).value"
        />
      </div>

      <!-- 台词语言：胶囊 + 手输 -->
      <div class="vv-set-row is-column">
        <div class="vv-set-text"><span>台词语言</span><small>试听台词按这个语种自动挑</small></div>
        <LangChips :model-value="draft.language" @update="(value) => (draft.language = value)" />
      </div>

      <!-- 2. 作用域 -->
      <div class="vv-set-row is-column">
        <div class="vv-set-text"><span>作用域</span><small>{{ scopeHint }}</small></div>
        <div class="vv-chips">
          <button type="button" class="vv-chip" :class="{ 'is-on': draft.scope === 'chat' }" @click="setScope('chat')">
            聊天 · 最窄
          </button>
          <button type="button" class="vv-chip" :class="{ 'is-on': draft.scope === 'role' }" @click="setScope('role')">
            角色 · 默认
          </button>
          <button type="button" class="vv-chip" :class="{ 'is-on': draft.scope === 'global' }" @click="setScope('global')">
            全局 · 最广
          </button>
        </div>
        <p v-if="draft.scope !== 'global'" class="vv-hint">
          {{ draft.scope === 'chat' ? `归属聊天：${draft.chatId || '（还没绑定，保存时取当前聊天）'}` : `归属角色卡：${draft.cardId || '（还没绑定，保存时取当前角色卡）'}` }}
        </p>
      </div>

      <!-- 3. 引擎 / 模型 -->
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

      <!-- 4. 声音：手填 + 从引擎搜 + 旁边就能试听 -->
      <div class="vv-set-row is-column">
        <div class="vv-set-text"><span>声音</span><small>可以手填音色 ID，也可以从引擎里搜</small></div>
        <div class="vv-chips">
          <input
            class="vv-input"
            style="flex: 1 1 auto; min-width: 0"
            :value="draft.voice"
            placeholder="音色 ID"
            @change="draft.voice = ($event.target as HTMLInputElement).value"
          />
          <button class="vv-btn is-tiny" :disabled="busy === 'voices'" @click="loadVoices">
            <Icon name="search" :size="12" />
            {{ busy === 'voices' ? '读取中' : '选音色' }}
          </button>
          <button class="vv-btn is-tiny is-ghost" :disabled="busy === 'preview'" @click="preview">
            <Icon name="play" :size="12" />
            试听
          </button>
        </div>
        <div v-if="voiceOpen" class="vv-picker">
          <div class="vv-chips">
            <input v-model="query" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="搜索音色名或 ID" @keydown.enter="loadVoices" />
            <button class="vv-btn is-tiny" @click="loadVoices"><Icon name="search" :size="12" />搜索</button>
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

      <!-- 5. 语速 / 音量 -->
      <div class="vv-set-row">
        <div class="vv-set-text"><span>语速</span><small>1 = 原始；只在这家引擎支持时生效</small></div>
        <div class="vv-range">
          <input type="range" min="0.5" max="2" step="0.05" :value="draft.speed" @input="draft.speed = Number(($event.target as HTMLInputElement).value)" />
          <span>{{ draft.speed.toFixed(2) }}</span>
        </div>
      </div>
      <div class="vv-set-row">
        <div class="vv-set-text"><span>音量</span><small>只影响这一个人</small></div>
        <div class="vv-range">
          <input type="range" min="0.2" max="2" step="0.05" :value="draft.volume" @input="draft.volume = Number(($event.target as HTMLInputElement).value)" />
          <span>{{ Math.round(draft.volume * 100) }}%</span>
        </div>
      </div>

      <!-- 6. 自定义试听台词 -->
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
      <div v-if="draft.useTestLine" class="vv-set-row is-column">
        <div class="vv-set-text"><span>这句台词</span><small>只用于试听，不影响正文配音</small></div>
        <textarea class="vv-textarea" rows="2" :value="draft.testLine" @input="draft.testLine = ($event.target as HTMLTextAreaElement).value" />
      </div>

      <p class="vv-hint" style="padding-top: 10px">
        试听会念：{{ previewText }}
      </p>

      <!-- 试听情绪：只影响试听，不写进设置 -->
      <div class="vv-set-row">
        <div class="vv-set-text">
          <span>试听情绪</span>
          <small>只用于试听；每家的写法见引擎页说明，留空 = 不指定</small>
        </div>
        <input class="vv-input" :value="previewEmotion" placeholder="平静 / 温柔 …" @change="previewEmotion = ($event.target as HTMLInputElement).value" />
      </div>
    </div>

    <footer class="vv-full-foot">
      <button class="vv-btn is-tiny is-ghost is-danger" @click="askRemove">
        <Icon name="trash" :size="12" />
        {{ confirmRemove ? '再点一次确认删除' : '删除' }}
      </button>
      <span class="vv-spacer" />
      <button class="vv-btn is-primary" @click="save">保存</button>
    </footer>
  </div>
</template>
