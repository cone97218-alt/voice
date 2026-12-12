<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { getSettings } from '@/core/settings';
import { DEFAULT_BLOCKS, loadBlocks, planPrompts, previewPrompts, pushPrompts, renderBlock, saveBlocks, type PromptBlock } from '@/core/prompts';
import { RULE_TITLES, loadRules, type RuleId } from '@/core/promptRules';
import { toast } from '@/state/app';
import Icon from './Icon.vue';
import SheetSelect from './SheetSelect.vue';

/**
 * 提示词页（WORK.md §7-D10 / §9.9）：**提示词预设单独一页**，从切换卡进来。
 *
 * 一块提示词 = 标题 + 正文 + 开关 + 注入位置（聊天中 / 系统提示前）+ 深度 + 角色。
 * 正文里可以用 `{{朗读规则}}`（会自动填成 8 段规则里选中的那几段）和 `{{台词格式}}`。
 * 「推送到酒馆」= 调 `setExtensionPrompt`，把启用的块真正塞进提示词。
 */

const blocks = reactive<PromptBlock[]>(loadBlocks());
const rules = loadRules();
const openId = ref('');
const preview = ref(false);
const confirmReset = ref(false);

const enabledCount = computed(() => blocks.filter((block) => block.enabled).length);
const planned = computed(() => planPrompts(blocks));
const previewText = computed(() => previewPrompts(blocks));

const positionOptions = [
  { value: 'before_prompt', label: '系统提示前', hint: '最稳，建议放这里' },
  { value: 'in_chat', label: '聊天中', hint: '插到最近几条聊天里，深度往下数' },
];

const roleOptions = [
  { value: 'system', label: '系统' },
  { value: 'user', label: '用户' },
  { value: 'assistant', label: '角色' },
];

const RULE_IDS = Object.keys(RULE_TITLES) as RuleId[];

function toggleBlock(id: string): void {
  openId.value = openId.value === id ? '' : id;
}

function addBlock(): void {
  blocks.push({
    id: `p_${Date.now().toString(36)}`,
    title: '新提示词块',
    text: '',
    enabled: true,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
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
}

function push(): void {
  save();
  const count = pushPrompts([...blocks]);
  if (count < 0) toast('warning', '这个酒馆不支持注入提示词（只能在这里编辑）');
  else toast('success', `已推送 ${count} 块到酒馆提示词`);
}

/** 插入一段规则文本到光标位置（简单做法：追加到正文末尾） */
function insertRule(block: PromptBlock, id: RuleId): void {
  block.text = `${block.text}\n\n${rules[id] || ''}`.trim();
  save();
}
</script>

<template>
  <div class="vv-card is-bar">
    <div class="vv-bar">
      <span class="vv-bar-title">提示词</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost" title="看一眼最终会发出去的样子" @click="preview = !preview">
        <Icon name="info" :size="12" />
        预览
      </button>
      <button class="vv-btn is-tiny is-primary" title="推送到酒馆提示词" @click="push">
        <Icon name="upload" :size="12" />
        推送
      </button>
    </div>
    <p class="vv-hint">
      {{ blocks.length }} 块 · {{ enabledCount }} 块启用 · 台词格式 <code>{{ getSettings().general.dialogueFormat }}</code>
    </p>
  </div>

  <div v-if="preview" class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">最终提示词</span>
      <span class="vv-badge">{{ planned.length }} 条</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-icon is-ghost" title="收起" @click="preview = false">
        <Icon name="close" :size="12" />
      </button>
    </div>
    <pre class="vv-json">{{ previewText }}</pre>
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
      <span class="vv-badge vv-mono">{{ block.position === 'in_chat' ? `聊天中 ${block.depth}` : '提示前' }}</span>
      <span class="vv-spacer" />
      <span class="vv-hint">{{ block.text.length }} 字</span>
      <Icon name="chevronDown" :size="14" class="vv-chevron" :class="{ 'is-closed': openId !== block.id }" />
    </div>

    <div v-if="openId === block.id" class="vv-set-group">
      <div class="vv-set-row">
        <div class="vv-set-text"><span>标题</span></div>
        <input class="vv-input" :value="block.title" @change="((block.title = ($event.target as HTMLInputElement).value), save())" />
      </div>
      <div class="vv-set-row is-inline">
        <div class="vv-set-text"><span>注入位置</span></div>
        <SheetSelect
          title="注入位置"
          :model-value="block.position"
          :options="positionOptions"
          @update="((block.position = $event as PromptBlock['position']), save())"
        />
      </div>
      <div v-if="block.position === 'in_chat'" class="vv-set-row">
        <div class="vv-set-text"><span>深度</span><small>0 = 最近一条</small></div>
        <input
          class="vv-input"
          type="number"
          min="0"
          :value="block.depth"
          @change="((block.depth = Number(($event.target as HTMLInputElement).value) || 0), save())"
        />
      </div>
      <div class="vv-set-row is-inline">
        <div class="vv-set-text"><span>角色</span></div>
        <SheetSelect title="角色" :model-value="block.role" :options="roleOptions" @update="((block.role = $event as PromptBlock['role']), save())" />
      </div>

      <div class="vv-set-row is-column">
        <div class="vv-set-text">
          <span>正文</span>
          <small>可以用 <code v-text="'{{朗读规则}}'"></code> 和 <code v-text="'{{台词格式}}'"></code></small>
        </div>
        <textarea class="vv-textarea" rows="8" spellcheck="false" :value="block.text" @input="block.text = ($event.target as HTMLTextAreaElement).value" @change="save" />
        <div class="vv-chips">
          <SheetSelect compact title="插入一段朗读规则" :model-value="''" placeholder="插入规则…" :options="RULE_IDS.map((id) => ({ value: id, label: RULE_TITLES[id] }))" @update="(id) => insertRule(block, id as RuleId)" />
        </div>
      </div>

      <div class="vv-json" style="max-height: 160px">{{ renderBlock(block, rules) }}</div>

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
