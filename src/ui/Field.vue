<script setup lang="ts">
import { computed } from 'vue';
import type { Field } from '@/engines/types';

/**
 * 通用字段：**引擎卡片里的每一格都是它渲染的**。
 *
 * 所以加一家新引擎不需要写任何界面代码 —— 在 EngineDef.groups 里声明字段就行。
 * 想支持新的控件类型（比如文件、颜色），在这里加一个分支即可，所有引擎同时受益。
 */

const props = defineProps<{ field: Field; modelValue: unknown }>();
const emit = defineEmits<{ (e: 'update', value: unknown): void }>();

const value = computed(() => props.modelValue ?? props.field.value ?? '');

function onInput(event: Event): void {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const field = props.field;
  if (field.type === 'number') {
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

function onSelect(event: Event): void {
  const raw = (event.target as HTMLSelectElement).value;
  const numeric = props.field.type === 'select' && props.field.options?.every(([v]) => /^-?\d+(\.\d+)?$/.test(String(v)));
  emit('update', numeric ? Number(raw) : raw);
}
</script>

<template>
  <div class="vv-field">
    <label :title="field.label">{{ field.label }}</label>

    <select
      v-if="field.type === 'select'"
      class="vv-select"
      :value="String(value)"
      @change="onSelect"
    >
      <option v-for="[v, text] in field.options || []" :key="String(v)" :value="String(v)">{{ text }}</option>
    </select>

    <button
      v-else-if="field.type === 'boolean'"
      type="button"
      class="vv-switch"
      :class="{ 'is-on': value === true }"
      :aria-pressed="value === true"
      :aria-label="field.label"
      @click="emit('update', value !== true)"
    />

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
      <span class="vv-hint">{{ value }}</span>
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
