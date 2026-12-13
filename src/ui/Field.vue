<script setup lang="ts">
import { computed } from 'vue';
import type { Field } from '@/engines/types';
import SheetSelect from './SheetSelect.vue';
import type { PickOption } from './pick';

/**
 * 通用字段：**引擎卡片和设置页里的每一格都是它渲染的**。
 *
 * 所以加一家新引擎不需要写任何界面代码 —— 在 EngineDef.groups 里声明字段就行。
 * 版式照相册的设置面板：左边是「名称 + 一句说明」，右边是控件，中间一条细分隔线。
 * 想支持新的控件类型（比如文件、颜色），在这里加一个分支即可，所有引擎同时受益。
 */

const props = defineProps<{ field: Field; modelValue: unknown }>();
const emit = defineEmits<{ (e: 'update', value: unknown): void }>();

const value = computed(() => props.modelValue ?? props.field.value ?? '');

/** 多行文本占满一行（标签在上面），其它控件在右侧。 */
const isColumn = computed(() => ['textarea', 'lines'].includes(props.field.type));

function onInput(event: Event): void {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const field = props.field;
  if (field.type === 'number' || field.type === 'range') {
    const raw = target.value.trim();
    emit('update', raw === '' ? '' : Number(raw));
    return;
  }
  if (field.type === 'boolean') {
    emit('update', (target as HTMLInputElement).checked);
    return;
  }
  emit('update', target.value);
}

function onSelect(value: string): void {
  const numeric = props.field.type === 'select' && props.field.options?.every(([v]) => /^-?\d+(\.\d+)?$/.test(String(v)));
  emit('update', numeric ? Number(value) : value);
}

/** 下拉一律走自绘的选择卡（准则 §6.3：不用原生 select）。 */
const pickOptions = computed<PickOption[]>(() =>
  (props.field.options || []).map(([value, label]) => ({ value: String(value), label })),
);
</script>

<template>
  <div class="vv-set-row" :class="{ 'is-column': isColumn, 'is-switch': field.type === 'boolean', 'is-inline': field.type === 'select' }">
    <div class="vv-set-text">
      <span>{{ field.label }}</span>
      <small v-if="field.help">{{ field.help }}</small>
    </div>

    <SheetSelect
      v-if="field.type === 'select'"
      compact
      :title="field.label"
      :model-value="String(value)"
      :options="pickOptions"
      @update="onSelect"
    />

    <button
      v-else-if="field.type === 'boolean'"
      type="button"
      class="vv-switch"
      :class="{ 'is-on': value === true }"
      :aria-pressed="value === true"
      :aria-label="field.label"
      @click="emit('update', value !== true)"
    >
      <span />
    </button>

    <textarea
      v-else-if="field.type === 'textarea' || field.type === 'lines'"
      class="vv-textarea"
      :value="String(value)"
      :placeholder="field.placeholder || field.help"
      :rows="field.type === 'lines' ? 3 : 4"
      @input="onInput"
    />

    <input
      v-else-if="field.type === 'color'"
      class="vv-color"
      type="color"
      :value="/^#[0-9a-f]{6}$/i.test(String(value)) ? String(value) : '#ff9d7a'"
      @input="onInput"
    />

    <div v-else-if="field.type === 'range'" class="vv-range">
      <input type="range" :min="field.min" :max="field.max" :step="field.step" :value="Number(value)" @input="onInput" />
      <span>{{ value }}</span>
    </div>

    <input
      v-else
      class="vv-input"
      :type="field.type === 'number' ? 'number' : field.type === 'password' ? 'password' : 'text'"
      :value="String(value)"
      :min="field.min"
      :max="field.max"
      :step="field.step"
      :placeholder="field.placeholder || ''"
      @input="onInput"
    />
  </div>
</template>
