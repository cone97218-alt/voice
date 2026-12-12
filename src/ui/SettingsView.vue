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
 * 设置弹层：和具体引擎无关的全局项（WORK.md §6.11）。
 *
 * 2026-12-12 按用户要求瘦身：**主题色 / 圆角 / 密度 / 自定义 CSS 输入框四样删掉**。
 * 它们是"旋钮"，调不出更好看的界面，只调得出更坏的。换外观的路子只剩一条：
 * 导入一份样式文件（`.css`），它照样能覆盖任意 `.vv-*`。
 *
 * 版式照相册：小标题 + 一行一项（左说明、右控件）。默认语言是例外——用胶囊，
 * 但**允许手动输入**：胶囊是为了省事，不是限制，小众语种要能直接打进去。
 */

const settings = useSettings();
const confirmReset = ref(false);
const langDraft = ref('');
/** 试听台词折叠条：低频设置，默认收起 */
const testOpen = ref(false);
const newTestLang = ref('');

/** 常用语种：点一下就切过去。不在这里的直接在下面的框里打。 */
const LANGS: Array<[string, string]> = [
  ['zh', '中文'],
  ['en', 'English'],
  ['ja', '日本語'],
  ['yue', '粤语'],
  ['ko', '한국어'],
];

const GROUPS: Array<{ id: string; title: string; fields: import('@/engines/types').Field[] }> = [
  {
    id: 'look',
    title: '外观',
    fields: [
      { key: 'theme', label: '主题', type: 'select', value: 'system', options: [['system', '跟随酒馆'], ['light', '浅色'], ['dark', '深色']] },
    ],
  },
  {
    id: 'synth',
    title: '合成',
    // 默认语言是胶囊 + 手输，不走 Field，所以这里只剩数字和开关
    fields: [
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

function setLang(code: string): void {
  patch('defaultLanguage', code);
}

function commitLang(): void {
  const next = langDraft.value.trim();
  langDraft.value = '';
  if (!next) return;
  patch('defaultLanguage', next);
}

function setTestLine(code: string, text: string): void {
  patch('testLines', { ...settings.value.general.testLines, [code]: text });
}

function addTestLang(): void {
  const code = newTestLang.value.trim();
  newTestLang.value = '';
  if (!code) return;
  const table = settings.value.general.testLines;
  if (code in table) {
    toast('info', '这个语种已经有了');
    return;
  }
  setTestLine(code, '');
}

function removeTestLang(code: string): void {
  const table = { ...settings.value.general.testLines };
  delete table[code];
  patch('testLines', table);
}

function importCss(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (!file) return;
  void file
    .text()
    .then((text) => {
      if (!text.trim()) throw new Error('这个文件是空的');
      patch('customCss', text);
      toast('success', '样式已导入');
    })
    .catch((error) => toast('error', error instanceof Error ? error.message : String(error)));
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
  <!-- 外观 / 合成 / 缓存 -->
  <div v-for="group in GROUPS" :key="group.id" class="vv-card">
    <div class="vv-section" style="margin: 0 0 4px">
      <span>{{ group.title }}</span>
      <i />
    </div>

    <!-- 默认语言：胶囊一键选，也能自己打（不算限制） -->
    <div v-if="group.id === 'synth'" class="vv-set-row is-column">
      <div class="vv-set-text">
        <span>默认语言</span>
        <small>角色里单独设了就用角色的；小众语种直接打在下框里</small>
      </div>
      <div class="vv-chips">
        <button
          v-for="[code, label] in LANGS"
          :key="code"
          type="button"
          class="vv-chip"
          :class="{ 'is-on': settings.general.defaultLanguage === code }"
          @click="setLang(code)"
        >
          {{ label }}
        </button>
        <span class="vv-hint">当前 {{ settings.general.defaultLanguage }}</span>
      </div>
      <input
        class="vv-input"
        v-model="langDraft"
        placeholder="也可以直接打：zh / en / ja / yue / fr …"
        spellcheck="false"
        @change="commitLang"
        @keydown.enter.prevent="commitLang"
      />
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

  <!-- 试听台词：低频设置，折叠条，默认收起。按语种各备一句 -->
  <div class="vv-card">
    <button class="vv-group-head" type="button" :aria-expanded="testOpen" @click="testOpen = !testOpen">
      <Icon name="chevronDown" :size="13" class="vv-chevron" :class="{ 'is-closed': !testOpen }" />
      <span>试听台词</span>
      <i />
      <span class="vv-hint">{{ Object.keys(settings.general.testLines).length }} 个语种</span>
    </button>

    <div v-if="testOpen" class="vv-set-group">
      <p class="vv-hint">
        试听时按角色的「台词语言」取这一句：先找完全一致的（<code>en-US</code>），再找主语言（<code>en</code>），
        最后回落 <code>zh</code>。所以每个人说哪种语言，就念那句——不用每人再填一遍。
      </p>
      <div v-for="(text, code) in settings.general.testLines" :key="code" class="vv-set-row is-switch">
        <span class="vv-badge vv-mono" style="flex: none; min-width: 46px; justify-content: center">{{ code }}</span>
        <input
          class="vv-input"
          style="flex: 1 1 auto; min-width: 0"
          :value="text"
          :placeholder="`${code} 的试听台词`"
          @change="setTestLine(String(code), ($event.target as HTMLInputElement).value)"
        />
        <button class="vv-btn is-tiny is-icon is-ghost is-danger" title="删掉这个语种" @click="removeTestLang(String(code))">
          <Icon name="trash" :size="12" />
        </button>
      </div>
      <div class="vv-chips" style="padding-top: 8px">
        <input v-model="newTestLang" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="加一个语种：fr / ru / th …" @keydown.enter="addTestLang" />
        <button class="vv-btn is-tiny" @click="addTestLang">
          <Icon name="plus" :size="12" />
          加语种
        </button>
      </div>
      <p class="vv-hint">删掉出厂的三句（zh / en / ja）会恢复成默认台词；自己加的语种删了就没了。</p>
    </div>
  </div>

  <!-- 外观：导入样式文件（不提供在线编辑） -->
  <div class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">样式</span>
      <span class="vv-badge vv-mono">CSS</span>
    </div>
    <p class="vv-hint">
      导入一份 <code>.css</code>：它会加在所有样式之后，可以覆盖任意 <code>.vv-*</code> 类和
      <code>--vv-*</code> 变量。想改回原样就点「清除」。
    </p>
    <div class="vv-chips">
      <label class="vv-btn is-tiny">
        <Icon name="upload" :size="12" />
        导入样式文件
        <input type="file" accept=".css,text/css" style="display: none" @change="importCss" />
      </label>
      <button v-if="settings.general.customCss" class="vv-btn is-tiny is-ghost is-danger" @click="patch('customCss', '')">
        清除已导入的样式
      </button>
      <span v-if="settings.general.customCss" class="vv-hint">{{ settings.general.customCss.length }} 字符</span>
    </div>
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
