<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { getEngine } from '@/engines';
import { saveFavorite, type FavoriteVoice } from '@/core/voices';
import { toast } from '@/state/app';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';

/**
 * 一个收藏音色的编辑卡（弹窗）。
 *
 * 为什么要单独一个组件：用户定的是"**收藏的那一刻就弹出编辑框**"，而不是先塞进库里再回头一个个改。
 * 所以音色页（全部音色里点收藏）和角色页（顺手收藏）都用这一张卡：
 * 名字 / 备注 / 分组 / 语种 / 标签 / 独占绑定 / 参考音频，一次填完再保存。
 *
 * 语种、分组、标签、独占都做成**下拉**（用户 2026-12-12：每次打字太烦）；
 * 允许新建分组 / 自定义语种 / 新标签，但那是"额外动作"，不是必经之路。
 */

const props = defineProps<{
  row: FavoriteVoice;
  /** 库里已有的分组 / 标签 / 语种，给下拉当选项 */
  groups: string[];
  tags: string[];
  langs: string[];
  /** 角色名列表（独占绑定用） */
  roleOptions: Array<{ value: string; label: string }>;
  /** 刚收藏进来的：标题上写"已收藏"，保存按钮叫"保存" */
  fresh?: boolean;
}>();

const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', row: FavoriteVoice): void; (e: 'remove', id: string): void }>();

const draft = reactive<FavoriteVoice>({ ...props.row, tags: [...(props.row.tags || [])] });
const newGroup = ref('');
const newLang = ref('');
const newTag = ref('');
const showNewGroup = ref(false);
const showNewLang = ref(false);
const confirmDelete = ref(false);
const saving = ref(false);

const engineName = computed(() => getEngine(props.row.engine)?.name || props.row.engine || '未知引擎');

const groupOptions = computed(() => [
  { value: '', label: '不分组' },
  ...props.groups.map((group) => ({ value: group, label: group })),
]);

const langOptions = computed(() => [
  { value: '', label: '不指定语种' },
  ...props.langs.map((lang) => ({ value: lang, label: lang })),
]);

const tagOptions = computed(() => [
  { value: '', label: props.tags.length ? '从已有标签里加' : '还没有标签' },
  ...props.tags.filter((tag) => !draft.tags.includes(tag)).map((tag) => ({ value: tag, label: tag })),
]);

function addExistingTag(tag: string): void {
  if (!tag || draft.tags.includes(tag)) return;
  draft.tags.push(tag);
}

function addNewTag(): void {
  const tag = newTag.value.trim();
  newTag.value = '';
  if (!tag) return;
  for (const piece of tag.split(/[、，,;；\s]+/).map((item) => item.trim()).filter(Boolean)) {
    if (!draft.tags.includes(piece)) draft.tags.push(piece);
  }
}

function dropTag(tag: string): void {
  draft.tags = draft.tags.filter((item) => item !== tag);
}

function commitGroup(): void {
  const group = newGroup.value.trim();
  newGroup.value = '';
  showNewGroup.value = false;
  if (group) draft.group = group;
}

function commitLang(): void {
  const lang = newLang.value.trim();
  newLang.value = '';
  showNewLang.value = false;
  if (lang) draft.lang = lang;
}

function attachRefAudio(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    toast('warning', '参考音频不要超过 10MB');
    return;
  }
  draft.refAudio = file;
  draft.refAudioName = file.name;
}

async function save(): Promise<void> {
  const name = draft.name.trim();
  if (!name) {
    toast('warning', '给它起个名字，不然一堆 ID 分不清');
    return;
  }
  saving.value = true;
  try {
    const next: FavoriteVoice = {
      ...draft,
      name,
      note: draft.note.trim(),
      group: String(draft.group || '').trim(),
      lang: String(draft.lang || '').trim(),
      tags: [...new Set(draft.tags.map((tag) => tag.trim()).filter(Boolean))],
      at: draft.at || Date.now(),
    };
    await saveFavorite(next);
    toast('success', props.fresh ? '已收藏，标签和分组也记下了' : '已保存');
    emit('saved', next);
    emit('close');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    saving.value = false;
  }
}

function remove(): void {
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    return;
  }
  emit('remove', draft.id);
}
</script>

<template>
  <div class="vv-modal-wrap" @click.self="emit('close')">
    <section class="vv-fav-editor" role="dialog" aria-label="编辑音色">
      <header class="vv-modal-head">
        <span class="vv-card-title">{{ fresh ? '已收藏 · 完善一下' : '编辑音色' }}</span>
        <span class="vv-badge">{{ engineName }}</span>
        <span class="vv-spacer" />
        <button class="vv-btn is-icon is-ghost" title="关闭" @click="emit('close')">
          <Icon name="close" :size="14" />
        </button>
      </header>

      <div class="vv-fav-body">
        <div class="vv-set-row">
          <div class="vv-set-text"><span>名字</span><small>你自己认得出的叫法</small></div>
          <input v-model="draft.name" class="vv-input" placeholder="柏宝 · 温柔女声" />
        </div>

        <div class="vv-set-row">
          <div class="vv-set-text"><span>备注</span><small>这个声音什么感觉</small></div>
          <input v-model="draft.note" class="vv-input" placeholder="偏低沉、适合旁白" />
        </div>

        <div class="vv-set-row">
          <div class="vv-set-text"><span>分组</span><small>自己分的组，筛选时用</small></div>
          <div class="vv-chips" style="flex: 1 1 auto; flex-wrap: nowrap">
            <SheetSelect compact title="分组" :model-value="draft.group || ''" :options="groupOptions" @update="draft.group = $event" />
            <button class="vv-btn is-tiny is-ghost" title="新建一个分组" @click="showNewGroup = !showNewGroup">
              <Icon name="plus" :size="12" />
            </button>
          </div>
        </div>
        <div v-if="showNewGroup" class="vv-chips is-right">
          <input v-model="newGroup" class="vv-input" placeholder="新分组名，例如：主角 / 旁白" @keydown.enter="commitGroup" />
          <button class="vv-btn is-tiny is-primary" @click="commitGroup">加</button>
        </div>

        <div class="vv-set-row">
          <div class="vv-set-text"><span>语种</span><small>只说哪种语言</small></div>
          <div class="vv-chips" style="flex: 1 1 auto; flex-wrap: nowrap">
            <SheetSelect compact title="语种" :model-value="draft.lang || ''" :options="langOptions" @update="draft.lang = $event" />
            <button class="vv-btn is-tiny is-ghost" title="填一个其它语种代码" @click="showNewLang = !showNewLang">
              <Icon name="plus" :size="12" />
            </button>
          </div>
        </div>
        <div v-if="showNewLang" class="vv-chips is-right">
          <input v-model="newLang" class="vv-input" placeholder="zh / en / ja / yue …" @keydown.enter="commitLang" />
          <button class="vv-btn is-tiny is-primary" @click="commitLang">加</button>
        </div>

        <div class="vv-set-row is-column">
          <div class="vv-set-text"><span>标签</span><small>用下拉直接加；没有就从下面新建</small></div>
          <div v-if="draft.tags.length" class="vv-chips">
            <span v-for="tag in draft.tags" :key="tag" class="vv-chip">
              {{ tag }}
              <span class="vv-chip-x" title="去掉这个标签" @click="dropTag(tag)"><Icon name="close" :size="10" /></span>
            </span>
          </div>
          <div class="vv-chips" style="padding-top: 6px">
            <SheetSelect compact title="加已有标签" :model-value="''" :options="tagOptions" @update="addExistingTag" />
            <input v-model="newTag" class="vv-input" placeholder="新标签，回车加上" @keydown.enter="addNewTag" />
            <button class="vv-btn is-tiny" @click="addNewTag">加</button>
          </div>
        </div>

        <div class="vv-set-row is-inline">
          <div class="vv-set-text"><span>独占绑定</span><small>绑了只给这个人用，不进随机库</small></div>
          <SheetSelect compact title="独占绑定" :model-value="draft.exclusiveTo" :options="roleOptions" @update="draft.exclusiveTo = $event" />
        </div>

        <div class="vv-set-row">
          <div class="vv-set-text"><span>参考音频</span><small>存着备用</small></div>
          <div class="vv-chips is-right">
            <span v-if="draft.refAudioName" class="vv-hint vv-ellipsis" style="max-width: 130px">{{ draft.refAudioName }}</span>
            <label class="vv-btn is-tiny">
              <Icon name="upload" :size="12" />
              {{ draft.refAudio ? '换一个' : '上传' }}
              <input type="file" accept="audio/*" style="display: none" @change="attachRefAudio" />
            </label>
            <button v-if="draft.refAudio" class="vv-btn is-tiny is-ghost" title="去掉参考音频" @click="((draft.refAudio = undefined), (draft.refAudioName = undefined))">
              <Icon name="close" :size="12" />
            </button>
          </div>
        </div>

        <p class="vv-hint vv-mono" style="word-break: break-all">{{ draft.engine }} · {{ draft.voice }}</p>
      </div>

      <footer class="vv-fav-foot">
        <button class="vv-btn is-tiny is-ghost is-danger" @click="remove">
          <Icon name="trash" :size="12" />
          {{ confirmDelete ? '再点一次：删掉' : '从音色库删除' }}
        </button>
        <span class="vv-spacer" />
        <button class="vv-btn is-tiny is-ghost" @click="emit('close')">取消</button>
        <button class="vv-btn is-tiny is-primary" :disabled="saving" @click="save">
          <Icon name="check" :size="12" />
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </footer>
    </section>
  </div>
</template>
