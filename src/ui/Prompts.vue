<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  DEFAULT_BLOCKS,
  DEFAULT_PICK_PROMPT,
  loadBlocks,
  loadPickPrompt,
  previewAnnotation,
  saveBlocks,
  savePickPrompt,
  type PromptBlock,
  type PromptVars,
} from '@/core/prompts';
import { RULE_TITLES, loadRules, type RuleId } from '@/core/promptRules';
import { toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import { hostDocument } from '@/core/env';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';

/**
 * 提示词页（WORK.md §7-D10）。
 *
 * **v0.3.0 改了用途**（用户 2026-12-12 定案）：不再往酒馆聊天提示词里注入任何东西
 * （"随正文输出"作废，"角色前 / 世界书前"那两块也删了）。这里编辑的是**标注提示词**：
 * 用户点「标注台词」时，它作为 system、楼里正文作为 user，发给文字模型（柏宝绘 generateText），
 * 模型回的"带标记的同一楼正文"再插回楼层成为声波。
 *
 * 所以「预览」必须显示**真正发出去的样子**：变量（台词格式 / 朗读规则 / 朗读风格 /
 * 音效清单 / 角色表）全部替换成真实内容，而不是模板原文。
 */

const settings = useSettings();
const activeTab = ref<'annotate' | 'pick'>('annotate');
const pickPrompt = ref(loadPickPrompt());
const pickPreview = ref(false);
const pickPreviewUser = ref('');
const pickFavCount = ref(0);
const loadingPickPreview = ref(false);
const blocks = reactive<PromptBlock[]>(loadBlocks());
const openId = ref('');

function commitPick(): void {
  savePickPrompt(pickPrompt.value);
  toast('success', '挑音色提示词已保存');
}

function resetPick(): void {
  pickPrompt.value = DEFAULT_PICK_PROMPT;
  savePickPrompt(DEFAULT_PICK_PROMPT);
  toast('info', '已恢复出厂挑音色提示词');
}

async function refreshPickPreview(): Promise<void> {
  loadingPickPreview.value = true;
  try {
    const [{ formatPickBrief }, { listFavorites, genderLabel, ageLabel }] = await Promise.all([
      import('@/core/model'),
      import('@/core/voices'),
    ]);
    const favs = await listFavorites();
    pickFavCount.value = favs.length;
    const pool = favs.slice(0, 60);
    const candidates = pool.length
      ? pool.map((v) => ({
          label: [`[${v.engine}]`, v.name || v.voice, v.lang, genderLabel(v.gender), ageLabel(v.age), v.tags.join('、'), v.note]
            .filter(Boolean)
            .join(' · '),
        }))
      : [{ label: '（你的收藏音色库目前是空的，先去「音色」页收藏几个音色，自动挑才会把它们列在这里）' }];
    const sampleRoles = [
      {
        name: '郁森',
        profile: '说话人：郁森\n说过的话：「雨还没停。」\n正文里提到过他：夜色很深。“雨还没停。”郁森轻声说。\n台词语言：zh',
      },
      {
        name: '林晚',
        profile: '说话人：林晚\n说过的话：「我马上到。」\n正文里提到过他：电话那头传来林晚的声音：“我马上到。”\n台词语言：zh',
      },
    ];
    pickPreviewUser.value = formatPickBrief(sampleRoles, candidates);
  } catch (error) {
    pickPreviewUser.value = error instanceof Error ? error.message : String(error);
  } finally {
    loadingPickPreview.value = false;
  }
}

function togglePickPreview(): void {
  pickPreview.value = !pickPreview.value;
  if (pickPreview.value) void refreshPickPreview();
}
const preview = ref(false);
const previewSystem = ref('');
const previewUser = ref('');
const confirmReset = ref(false);
const loadingPreview = ref(false);

const enabledCount = computed(() => blocks.filter((block) => block.enabled).length);
const RULE_IDS = Object.keys(RULE_TITLES) as RuleId[];

/** 预览用的一小段样文：让用户看到 system 里的在场角色和 user 里的正文都真的发出去了 */
const PREVIEW_STORY = '夜色很深。\n“雨还没停。”郁森轻声说。\n电话那头传来林晚的声音：“我马上到。”';

const VARIABLES: Array<[string, string]> = [
  ['台词格式', '当前设置里的台词格式（<tts> 或 <i-tts> 那套）'],
  ['朗读规则', '按在场角色的引擎自动拼好的情绪 / 声音标签写法'],
  ['音效清单', '音效库里已有的名字（带备注和分组），模型只能从这里挑'],
  ['角色表', '在场角色 → 引擎 / 模型 / 台词语言'],
];

function toggleBlock(id: string): void {
  openId.value = openId.value === id ? '' : id;
}

function addBlock(): void {
  blocks.push({
    id: `p_${Date.now().toString(36)}`,
    title: '新提示词块',
    text: '',
    enabled: true,
  });
  save();
}

function removeBlock(id: string): void {
  const index = blocks.findIndex((block) => block.id === id);
  if (index >= 0) blocks.splice(index, 1);
  save();
}

function moveBlock(id: string, direction: number): void {
  const index = blocks.findIndex((block) => block.id === id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= blocks.length) return;
  const [item] = blocks.splice(index, 1);
  blocks.splice(next, 0, item);
  save();
}

function save(): void {
  saveBlocks([...blocks]);
}

function commit(): void {
  save();
  toast('success', '提示词已保存');
  if (preview.value) void refreshPreview();
}

function reset(): void {
  if (!confirmReset.value) {
    confirmReset.value = true;
    return;
  }
  confirmReset.value = false;
  blocks.splice(0, blocks.length, ...DEFAULT_BLOCKS.map((block) => ({ ...block })));
  save();
  toast('info', '已恢复出厂提示词');
  if (preview.value) void refreshPreview();
}

/** 插入一段规则文本到正文末尾（每次现读最新保存的朗读规则） */
function insertRule(block: PromptBlock, id: RuleId): void {
  const latest = loadRules();
  block.text = `${block.text}\n\n${latest[id] || ''}`.trim();
  save();
}

/** 预览：变量换成真实内容（音效清单要读库，所以是异步的） */
async function refreshPreview(): Promise<void> {
  loadingPreview.value = true;
  try {
    const { promptVars } = await import('@/core/prompts');
    const vars: PromptVars = await promptVars(PREVIEW_STORY);
    const out = previewAnnotation([...blocks], vars, PREVIEW_STORY);
    previewSystem.value = out.system;
    previewUser.value = out.user;
  } catch (error) {
    previewSystem.value = error instanceof Error ? error.message : String(error);
    previewUser.value = '';
  } finally {
    loadingPreview.value = false;
  }
}

function togglePreview(): void {
  preview.value = !preview.value;
  if (preview.value) void refreshPreview();
}

/** 复制最终提示词：剪贴板 API 在 iframe 里常被拒，退回宿主页面的 execCommand */
async function copyPreview(): Promise<void> {
  const text = previewSystem.value;
  try {
    await navigator.clipboard.writeText(text);
    toast('success', '已复制');
    return;
  } catch {
    /* 掉到下面的兜底 */
  }
  try {
    const area = hostDocument.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;left:-9999px;top:0;';
    hostDocument.body.appendChild(area);
    area.select();
    const ok = hostDocument.execCommand('copy');
    area.remove();
    toast(ok ? 'success' : 'warning', ok ? '已复制' : '复制失败，可以长按选中下面的文字自己复制');
  } catch {
    toast('warning', '复制失败，可以长按选中下面的文字自己复制');
  }
}
</script>

<template>
  <div class="vv-card is-bar">
    <div class="vv-bar">
      <span class="vv-bar-title">提示词</span>
      <span class="vv-spacer" />
      <template v-if="activeTab === 'annotate'">
        <button class="vv-btn is-tiny is-ghost" title="看一眼真正发给文字模型的样子（变量已替换）" @click="togglePreview">
          <Icon name="info" :size="12" />
          预览
        </button>
        <button class="vv-btn is-tiny is-primary" title="保存到本机" @click="commit">
          <Icon name="check" :size="12" />
          保存
        </button>
      </template>
      <template v-else>
        <button class="vv-btn is-tiny is-ghost" title="看一眼发给文字模型的真实内容（含角色简介和你的收藏音色列表）" @click="togglePickPreview">
          <Icon name="info" :size="12" />
          预览
        </button>
        <button class="vv-btn is-tiny is-primary" title="保存到本机" @click="commitPick">
          <Icon name="check" :size="12" />
          保存
        </button>
      </template>
    </div>
    <div class="vv-chips" style="padding-top: 6px">
      <button class="vv-btn is-tiny" :class="{ 'is-primary': activeTab === 'annotate' }" @click="activeTab = 'annotate'">
        标注（台词 + 音效）
      </button>
      <button class="vv-btn is-tiny" :class="{ 'is-primary': activeTab === 'pick' }" @click="activeTab = 'pick'">
        自动挑音色
      </button>
    </div>
    <template v-if="activeTab === 'annotate'">
      <p class="vv-hint">
        {{ blocks.length }} 块 · {{ enabledCount }} 块启用 · 同一套提示词按模式自动裁剪槽位（只标台词不发音效块，只标音效不发台词块）
      </p>
      <p class="vv-hint">
        台词格式 <code>{{ settings.general.dialogueFormat }}</code> · 把 <code v-text="'{{正文}}'"></code> 写在任意一块里，前面的进 system、后面的接正文末尾。
      </p>
    </template>
    <p v-else class="vv-hint">
      开启「设置 → 正文配音 → 自动挑音色」时，标注完同一楼里所有缺音色的新角色，会合并成<strong>一次请求</strong>发给文字模型，从你的收藏音色库里一起挑好。
    </p>
  </div>

  <div v-if="activeTab === 'pick' && pickPreview" class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">自动挑音色发出去的样子</span>
      <span v-if="loadingPickPreview" class="vv-badge">读取收藏音色…</span>
      <span v-else class="vv-badge">收藏 {{ pickFavCount }} 个</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-icon is-ghost" title="收起" @click="pickPreview = false">
        <Icon name="close" :size="12" />
      </button>
    </div>
    <p class="vv-hint">
      实际触发时，会把本楼所有缺音色角色的简介（台词 + 正文线索 + 语言）和你「音色」页的收藏音色（最多 60 个）拼成一次 user 消息发出去。
    </p>
    <p class="vv-hint vv-mono" style="padding-top: 6px">── system（挑音色规则） ──</p>
    <pre class="vv-json" style="max-height: 140px">{{ pickPrompt }}</pre>
    <p class="vv-hint vv-mono" style="padding-top: 6px">── user（示例角色简介 + 你的收藏音色候选列表） ──</p>
    <pre class="vv-json" style="max-height: 220px">{{ pickPreviewUser }}</pre>
  </div>

  <div v-if="activeTab === 'pick'" class="vv-card">
    <div class="vv-set-row is-column">
      <div class="vv-set-text">
        <span>挑音色规则（system）</span>
        <small>模型收到「角色简介 + 收藏音色候选列表」后，按这里的要求逐行输出「角色名｜编号｜一句话理由」（或「角色名｜无」）。点右上角「预览」可看真实发送的完整内容。</small>
      </div>
      <textarea v-model="pickPrompt" class="vv-textarea" rows="8" spellcheck="false" />
    </div>
    <div class="vv-chips is-right" style="padding-top: 8px">
      <button class="vv-btn is-tiny is-ghost is-danger" @click="resetPick">恢复出厂</button>
      <button class="vv-btn is-tiny is-primary" @click="commitPick">保存</button>
    </div>
  </div>

  <template v-if="activeTab === 'annotate'">

  <div v-if="preview" class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">真正发出去的样子</span>
      <span v-if="loadingPreview" class="vv-badge">读取音效库…</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost" title="复制 system 那段" @click="copyPreview">
        <Icon name="copy" :size="12" />
        复制
      </button>
      <button class="vv-btn is-tiny is-icon is-ghost" title="收起" @click="preview = false">
        <Icon name="close" :size="12" />
      </button>
    </div>
    <p class="vv-hint">
      变量已经替换：<code v-text="'{{朗读规则}}'"></code> / <code v-text="'{{台词格式}}'"></code> /
      <code v-text="'{{音效清单}}'"></code> 都是真实内容（v0.3.0 修好了中文占位符替换不掉的老问题）。
    </p>
    <p class="vv-hint vv-mono" style="padding-top: 6px">── system ──</p>
    <pre class="vv-json">{{ previewSystem }}</pre>
    <p class="vv-hint vv-mono" style="padding-top: 6px">── user ──</p>
    <pre class="vv-json" style="max-height: 80px">{{ previewUser }}</pre>
  </div>

  <div class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">能用哪些变量</span>
    </div>
    <p v-for="[name, hint] in VARIABLES" :key="name" class="vv-hint">
      <code v-text="`{{${name}}}`"></code> — {{ hint }}
    </p>
  </div>

  <div v-for="(block, index) in blocks" :key="block.id" class="vv-card">
    <div class="vv-card-head is-clickable" role="button" tabindex="0" @click="toggleBlock(block.id)" @keydown.enter="toggleBlock(block.id)">
      <button
        type="button"
        class="vv-switch"
        :class="{ 'is-on': block.enabled }"
        :aria-pressed="block.enabled"
        :aria-label="block.title"
        @click.stop="((block.enabled = !block.enabled), save())"
      >
        <span />
      </button>
      <span class="vv-card-title">{{ block.title }}</span>
      <span class="vv-spacer" />
      <span class="vv-hint">{{ block.text.length }} 字</span>
      <Icon name="chevronDown" :size="14" class="vv-chevron" :class="{ 'is-closed': openId !== block.id }" />
    </div>

    <div v-if="openId === block.id" class="vv-set-group">
      <div class="vv-set-row">
        <div class="vv-set-text"><span>标题</span></div>
        <input class="vv-input" :value="block.title" @change="((block.title = ($event.target as HTMLInputElement).value), save())" />
      </div>

      <div class="vv-set-row is-column">
        <div class="vv-set-text">
          <span>正文</span>
          <small>可以用 <code v-text="'{{朗读规则}}'"></code> <code v-text="'{{台词格式}}'"></code> <code v-text="'{{音效清单}}'"></code> 这些变量</small>
        </div>
        <textarea class="vv-textarea" rows="9" spellcheck="false" :value="block.text" @input="block.text = ($event.target as HTMLTextAreaElement).value" @change="save" />
        <div class="vv-chips">
          <SheetSelect
            compact
            title="插入一段朗读规则"
            :model-value="''"
            placeholder="插入规则…"
            :options="RULE_IDS.map((id) => ({ value: id, label: RULE_TITLES[id] }))"
            @update="(id) => insertRule(block, id as RuleId)"
          />
        </div>
      </div>

      <div class="vv-chips is-right">
        <button class="vv-btn is-tiny is-icon is-ghost" :disabled="index === 0" title="上移" @click="moveBlock(block.id, -1)">
          <Icon name="chevronDown" :size="12" style="transform: rotate(180deg)" />
        </button>
        <button class="vv-btn is-tiny is-icon is-ghost" :disabled="index === blocks.length - 1" title="下移" @click="moveBlock(block.id, 1)">
          <Icon name="chevronDown" :size="12" />
        </button>
        <button class="vv-btn is-tiny is-ghost is-danger" @click="removeBlock(block.id)">
          <Icon name="trash" :size="12" />
          删除这块
        </button>
      </div>
    </div>
  </div>

  <div class="vv-card">
    <div class="vv-chips">
      <button class="vv-btn is-tiny is-primary" @click="addBlock">
        <Icon name="plus" :size="12" />
        加一块
      </button>
      <button class="vv-btn is-tiny" @click="commit">保存</button>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost is-danger" @click="reset">
        {{ confirmReset ? '再点一次确认恢复' : '恢复出厂' }}
      </button>
    </div>
  </div>
  </template>
</template>
