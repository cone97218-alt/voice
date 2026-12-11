<script setup lang="ts">
import { ref } from 'vue';
import Field from './Field.vue';
import Icon from './Icon.vue';
import { BUILD, VERSION } from '@/core/build';
import { defaultConnections, defaultSettings, getSettings, updateSettings, type GeneralSettings } from '@/core/settings';
import { useSettings } from '@/state/useSettings';
import { toast } from '@/state/app';
import { bootstrapEngines } from '@/engines';

/**
 * 设置页：和具体引擎无关的全局项。
 *
 * 和引擎页一样是声明式的：下面的 GROUPS 就是这页的全部内容，加一项 = 加一行声明。
 * 自定义样式（customCss）也在这里：它被原样注入到面板根节点之下，能覆盖所有 `.vv-*` 样式。
 *
 * 版式照相册的设置面板：小标题 + 一行一项（左说明、右控件）。
 */

const settings = useSettings();
const confirmReset = ref(false);

const GROUPS: Array<{ id: string; title: string; fields: import('@/engines/types').Field[] }> = [
  {
    id: 'look',
    title: '外观',
    fields: [
      { key: 'theme', label: '主题', type: 'select', value: 'system', options: [['system', '跟随酒馆'], ['light', '浅色'], ['dark', '深色']] },
      { key: 'accent', label: '主题色', type: 'color', value: '#ff9d7a', help: '按钮、开关、进度条都跟着它走' },
      { key: 'radius', label: '圆角', type: 'range', value: 26, min: 0, max: 40, step: 1 },
      { key: 'density', label: '密度', type: 'select', value: 'comfy', options: [['comfy', '舒适'], ['compact', '紧凑']] },
    ],
  },
  {
    id: 'synth',
    title: '合成',
    fields: [
      { key: 'defaultLanguage', label: '默认语言', type: 'text', value: 'zh', help: 'zh / en / ja / yue …；角色里单独设了就用角色的' },
      { key: 'concurrency', label: '每家引擎并发数', type: 'number', value: 2, min: 1, max: 8, step: 1, help: '同时发几个请求；老报 429 就调小' },
      { key: 'timeoutMs', label: '超时 · 毫秒', type: 'number', value: 60000, min: 5000, max: 180000, step: 1000 },
      { key: 'proxyFallback', label: '直连失败时走酒馆转发', type: 'boolean', value: true, help: '网页直连被跨域拦住时用；App 版酒馆没有这个功能' },
    ],
  },
  {
    id: 'cache',
    title: '缓存',
    fields: [
      { key: 'cacheEnabled', label: '缓存生成的声音', type: 'boolean', value: true, help: '同一句话、同一组参数不再重复计费' },
      { key: 'cacheLimitMB', label: '缓存上限 · MB', type: 'number', value: 200, min: 0, max: 4096, step: 10, help: '超出后从最久没听的开始删；0 等于关闭' },
    ],
  },
];

function patch(key: keyof GeneralSettings, value: unknown): void {
  updateSettings({ general: { ...settings.value.general, [key]: value } });
}

function exportSettings(): void {
  const blob = new Blob([JSON.stringify(getSettings(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'voice-settings.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('success', '设置已导出（里面有密钥，别随手发给别人）');
}

function importSettings(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (!file) return;
  void file
    .text()
    .then((text) => {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || !parsed.general) throw new Error('这不是 voice 的设置文件');
      updateSettings(parsed);
      toast('success', '设置已导入');
    })
    .catch((error) => toast('error', error instanceof Error ? error.message : String(error)));
}

function resetAll(): void {
  if (!confirmReset.value) {
    confirmReset.value = true;
    return;
  }
  confirmReset.value = false;
  bootstrapEngines();
  const base = defaultSettings();
  updateSettings({ general: { ...base.general }, roles: [], connections: defaultConnections() });
  toast('success', '已恢复默认设置');
}
</script>

<template>
  <!-- 三组全局设置 -->
  <div v-for="group in GROUPS" :key="group.id" class="vv-card">
    <div class="vv-section" style="margin: 0 0 4px">
      <span>{{ group.title }}</span>
      <i />
    </div>
    <div class="vv-set-group">
      <Field
        v-for="field in group.fields"
        :key="field.key"
        :field="field"
        :model-value="settings.general[field.key as keyof GeneralSettings]"
        @update="(value) => patch(field.key as keyof GeneralSettings, value)"
      />
    </div>
  </div>

  <!-- 自定义样式 -->
  <div class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">自定义样式</span>
      <span class="vv-badge vv-mono">CSS</span>
    </div>
    <p class="vv-hint">
      写在这里的样式会原样加在面板根节点 <code>.vv-root</code> 之下，可以覆盖所有 <code>.vv-*</code> 类。
      常用旋钮：<code>--vv-accent</code>（主题色）、<code>--vv-radius-panel</code>、<code>--vv-panel-bg</code>、<code>--vv-font</code>。
    </p>
    <textarea
      class="vv-textarea"
      rows="8"
      spellcheck="false"
      placeholder="例如：&#10;.vv-root { --vv-font: 'LXGW WenKai', serif; }&#10;.vv-panel { backdrop-filter: none; background: #101014; }"
      :value="settings.general.customCss"
      @change="patch('customCss', ($event.target as HTMLTextAreaElement).value)"
    />
  </div>

  <!-- 数据 -->
  <div class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">数据</span>
      <span class="vv-badge vv-mono">v{{ VERSION }} · {{ BUILD.slice(0, 8) }}</span>
    </div>
    <p class="vv-hint">密钥存在浏览器本地（跟随酒馆账号），音频缓存和用量记录在 IndexedDB 里，都不会上传。</p>
    <div class="vv-chips">
      <button class="vv-btn is-tiny" @click="exportSettings">
        <Icon name="download" :size="12" />
        导出设置
      </button>
      <label class="vv-btn is-tiny">
        <Icon name="upload" :size="12" />
        导入设置
        <input type="file" accept="application/json,.json" style="display: none" @change="importSettings" />
      </label>
      <button class="vv-btn is-tiny is-ghost is-danger" @click="resetAll">
        {{ confirmReset ? '再点一次确认恢复默认' : '恢复默认' }}
      </button>
    </div>
  </div>
</template>
