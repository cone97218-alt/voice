<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { app } from '@/state/app';
import { hostWindow } from '@/core/env';
import type { PickOption } from './pick';
import Icon from './Icon.vue';

/**
 * 自绘下拉（WORK.md §6.3）：**不用原生 `<select>`**。
 *
 * 原生 select 在手机上是系统样式，和面板完全断裂，所以这里自己做：
 * 行内一个触发按钮（左说明由外面的 `.vv-set-row` 负责），点开从**底部弹出选择卡**，
 * 一条一行，当前项打勾。点卡片外面 / Esc 关闭。
 *
 * 版式约束：卡片的 `position: fixed` 是相对 `.vv-panel` 的（面板有 backdrop-filter，
 * 是 fixed 的包含块），所以它天然盖住整个面板、也不会超出面板——桌面端就是"面板内的底部弹层"。
 *
 * Esc 的顺序：App.vue 的 Esc 负责关「弹层 → 切换卡 → 面板」，这里靠 `app.picker` 计数
 * 让 App 先让路，本组件再自己关（见 App.vue 的 onKey）。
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

  <Transition name="vv-fade">
    <div v-if="open" class="vv-pick-wrap" role="dialog" @click.self="close">
      <div class="vv-pick-card">
        <div class="vv-pick-head">
          <span>{{ title || '请选择' }}</span>
          <button class="vv-round" type="button" aria-label="关闭" @click="close">
            <Icon name="close" :size="14" />
          </button>
        </div>
        <div class="vv-pick-list">
          <button
            v-for="option in options"
            :key="option.value"
            type="button"
            class="vv-pick-item"
            :class="{ 'is-on': String(option.value) === String(modelValue), 'is-off': option.disabled }"
            :disabled="option.disabled"
            @click="pick(option)"
          >
            <span class="vv-pick-text">
              <strong>{{ option.label }}</strong>
              <small v-if="option.hint">{{ option.hint }}</small>
            </span>
            <span v-if="option.badge" class="vv-badge">{{ option.badge }}</span>
            <Icon v-if="String(option.value) === String(modelValue)" name="check" :size="14" />
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>
