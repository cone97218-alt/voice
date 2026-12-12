<script setup lang="ts">
import { ref } from 'vue';

/**
 * 台词语言：**胶囊一键选 + 允许手动输入**（准则 §6.11 / §6.6.2）。
 *
 * 胶囊是为了省事，不是限制：小众语种（yue / fr / 粤语拼音…）直接在下框里打。
 * 设置页的「默认语言」和角色编辑页的「台词语言」共用这一个组件。
 */

withDefaults(defineProps<{ modelValue: string; chips?: Array<[string, string]>; placeholder?: string }>(), {
  chips: () => [
    ['zh', '中文'],
    ['en', 'English'],
    ['ja', '日本語'],
    ['yue', '粤语'],
    ['ko', '한국어'],
  ],
  placeholder: '也可以直接打：zh / en / ja / yue / fr …',
});

const emit = defineEmits<{ (e: 'update', value: string): void }>();

const draft = ref('');

function commit(): void {
  const next = draft.value.trim();
  draft.value = '';
  if (next) emit('update', next);
}
</script>

<template>
  <div class="vv-chips">
    <button
      v-for="[code, label] in chips"
      :key="code"
      type="button"
      class="vv-chip"
      :class="{ 'is-on': modelValue === code }"
      @click="emit('update', code)"
    >
      {{ label }}
    </button>
  </div>
  <input class="vv-input" v-model="draft" :placeholder="placeholder" spellcheck="false" @change="commit" @keydown.enter.prevent="commit" />
</template>
