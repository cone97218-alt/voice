<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { app } from '@/state/app';
import { hostWindow } from '@/core/env';
import type { PickOption } from './pick';
import Icon from './Icon.vue';

/**
 * 自绘下拉（WORK.md §6.3）：**不用原生 `<select>`**。
 *
 * v0.2.12 改过一次定位方式：之前用 `position: fixed` 弹"底部选择卡"，
 * 结果在选择卡嵌进设置弹层时，fixed 的包含块是弹层那一层整屏遮罩，
 * 卡片会被算到屏幕底部甚至跑到面板外面（用户截图：选择卡飘在界面最上方）。
 * 现在改成**就地展开**：点开后在触发按钮正下方展开一列，撑开所在的行，
 * 永远跟着自己的容器走，在设置弹层、角色弹窗、引擎页里都不会错位。
 */

const props = withDefaults(
  defineProps<{
    modelValue: string;
    options: PickOption[];
    title?: string;
    placeholder?: string;
    disabled?: boolean;
    /** 触发按钮用紧凑版（一行里并排放的时候用） */
    compact?: boolean;
  }>(),
  { title: '', placeholder: '请选择', disabled: false, compact: false },
);

const emit = defineEmits<{ (e: 'update', value: string): void }>();

const open = ref(false);
const current = computed(() => props.options.find((item) => String(item.value) === String(props.modelValue)));
const label = computed(() => current.value?.label || props.placeholder);

function close(): void {
  open.value = false;
}

function toggle(): void {
  if (props.disabled) return;
  open.value = !open.value;
}

function pick(option: PickOption): void {
  if (option.disabled) return;
  close();
  if (String(option.value) !== String(props.modelValue)) emit('update', String(option.value));
}

function onKey(event: KeyboardEvent): void {
  if (!open.value) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}

// 开着的选择器数给 App 的 Esc 用：有人开着，就先别关面板
watch(open, (value) => {
  app.picker = Math.max(0, app.picker + (value ? 1 : -1));
  if (value) hostWindow.addEventListener('keydown', onKey, true);
  else hostWindow.removeEventListener('keydown', onKey, true);
});

onBeforeUnmount(() => {
  if (open.value) {
    open.value = false;
    app.picker = Math.max(0, app.picker - 1);
  }
  hostWindow.removeEventListener('keydown', onKey, true);
});
</script>

<template>
  <div class="vv-pick-field" :class="{ 'is-open': open }">
    <button
      type="button"
      class="vv-pick"
      :class="{ 'is-compact': compact, 'is-open': open, 'is-disabled': disabled }"
      :disabled="disabled"
      :aria-expanded="open"
      :aria-label="title || placeholder"
      @click="toggle"
    >
      <span class="vv-pick-label">{{ label }}</span>
      <Icon name="chevronDown" :size="13" class="vv-pick-arrow" :class="{ 'is-open': open }" />
    </button>

    <!-- 就地展开：跟着自己的行走，不玩 fixed -->
    <div v-if="open" class="vv-pick-menu" role="listbox">
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        role="option"
        class="vv-pick-item"
        :class="{ 'is-on': String(option.value) === String(modelValue), 'is-off': option.disabled }"
        :aria-selected="String(option.value) === String(modelValue)"
        :disabled="option.disabled"
        @click="pick(option)"
      >
        <span class="vv-pick-text">
          <strong>{{ option.label }}</strong>
          <small v-if="option.hint">{{ option.hint }}</small>
        </span>
        <span v-if="option.badge" class="vv-badge">{{ option.badge }}</span>
        <Icon v-if="String(option.value) === String(modelValue)" name="check" :size="13" />
      </button>
    </div>
  </div>
</template>
