<script setup lang="ts">
import Icon from './Icon.vue';
import { PAGES } from './pages';
import { app, rememberUi, type PageId } from '@/state/app';

/**
 * 页面切换卡：点顶栏小图标弹出的居中卡片（照相册的 ViewMenu 做）。
 * 每行 = 图标 + 页面名 + 一句副标题 + 「当前 / 建设中」标记。
 */

function go(page: PageId): void {
  app.page = page;
  app.menuOpen = false;
  rememberUi();
}
</script>

<template>
  <div class="vv-menu" role="dialog" aria-label="切换页面" @click.self="app.menuOpen = false">
    <nav class="vv-menu-card">
      <header class="vv-menu-head">
        <span>voice</span>
        <button class="vv-round" type="button" aria-label="关闭" @click="app.menuOpen = false">
          <Icon name="close" :size="14" />
        </button>
      </header>

      <button
        v-for="page in PAGES"
        :key="page.id"
        class="vv-menu-item"
        :class="{ 'is-on': app.page === page.id, 'is-soon': page.soon }"
        type="button"
        :disabled="!!page.soon"
        @click="go(page.id)"
      >
        <Icon :name="page.icon" :size="18" />
        <span class="vv-menu-text">
          <strong>{{ page.label }}</strong>
          <small>{{ page.hint }}</small>
        </span>
        <em v-if="page.soon">建设中</em>
        <em v-else-if="app.page === page.id">当前</em>
      </button>
    </nav>
  </div>
</template>
