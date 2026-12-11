<script setup lang="ts">
import Icon from './Icon.vue';

/**
 * 还没做好的页面占位（音色 / 音效）。
 * 切换卡里的「建设中」行点不进来，但外部接口可能带着 page 直接打开，
 * 所以这里给一个说得过去的占位，别白屏。
 */

defineProps<{ icon: string; label: string }>();
</script>

<template>
  <div class="vv-empty">
    <span class="vv-empty-icon"><Icon :name="icon" :size="22" /></span>
    <h3>{{ label }} 页还在建设中</h3>
    <p>正在按设计准则重做。先回去看看别的页。</p>
  </div>
</template>
