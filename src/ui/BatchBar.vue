<script setup lang="ts">
import { hostDocument } from '@/core/env';
import Icon from './Icon.vue';

defineProps<{
  active: boolean;
  count: number;
  total: number;
  allSelected: boolean;
  rangeMode: boolean;
}>();

const emit = defineEmits<{
  (e: 'selectAll'): void;
  (e: 'invert'): void;
  (e: 'toggleRange'): void;
  (e: 'exit'): void;
}>();

const modalLayer = (hostDocument.querySelector('.vv-root') as HTMLElement | null) || hostDocument.body;
</script>

<template>
  <div v-if="active" class="vv-batch-spacer" aria-hidden="true" />
  <Teleport :to="modalLayer">
    <div v-if="active" class="vv-batch-bar" role="toolbar" aria-label="批量操作栏" @pointerdown.stop @click.stop>
      <div class="vv-batch-top">
        <span class="vv-batch-count">
          <b>{{ count }}</b>
          <span>/ {{ total }}</span>
          <em v-if="rangeMode" class="vv-batch-tip">点两端连选</em>
        </span>
        <span class="vv-spacer" />
        <button type="button" class="vv-batch-pill" :class="{ 'is-on': allSelected }" @click="emit('selectAll')">
          {{ allSelected ? '取消全选' : '全选' }}
        </button>
        <button type="button" class="vv-batch-pill" :disabled="!total" @click="emit('invert')">反选</button>
        <button
          type="button"
          class="vv-batch-pill"
          :class="{ 'is-on': rangeMode }"
          title="开启后点起点再点终点，一键勾选中间全部条目（桌面也支持 Shift+点击）"
          @click="emit('toggleRange')"
        >
          连选
        </button>
        <button type="button" class="vv-batch-pill is-done" @click="emit('exit')">
          <Icon name="close" :size="12" />
          完成
        </button>
      </div>
      <div class="vv-batch-actions">
        <slot />
      </div>
    </div>
  </Teleport>
</template>
