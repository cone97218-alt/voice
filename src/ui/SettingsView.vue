<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import Field from './Field.vue';
import Icon from './Icon.vue';
import LangChips from './LangChips.vue';
import SheetSelect from './SheetSelect.vue';
import { VERSION } from '@/core/build';
import { DEFAULT_SUBTITLE_WRAPPERS, defaultConnections, defaultSettings, getSettings, updateSettings, type GeneralSettings } from '@/core/settings';
import { useSettings } from '@/state/useSettings';
import { toast } from '@/state/app';
import { bootstrapEngines } from '@/engines';
import { compileFormat, parseDialogue, renderDialogue, dialogueProblems, builtinVoiceFormat, DEFAULT_FORMAT } from '@/core/protocol';
import { DEFAULT_RULES, RULE_TITLES, loadRules, rulesFor, saveRules, type RuleId } from '@/core/promptRules';
import { annotateRecent, cancelBatch, type BatchProgress } from '@/core/story';
import { listStApiProfiles, pushVoiceRouteToStApi, type StApiProfile } from '@/core/model';
import { downloadBackup, importAll, importIPhonie } from '@/core/backup';
import { downloadBlob } from '@/core/zip';
import { applyUpdate, checkUpdate, rememberCheck } from '@/core/update';

/**
 * 设置弹层：和具体引擎无关的全局项（WORK.md §6.11）。
 *
 * 版式（用户 2026-12-12 定）：
 * 1. **外观**（主题 + 下拉框同一行）；
 * 2. 之后全部是**折叠卡**：语言与试听台词 → 合成 → 缓存 → 样式 → 数据。
 * 全是低频设置，折起来之后一屏放得下，不用滚半天。
 *
 * 主题色 / 圆角 / 密度 / 自定义 CSS 输入框四样已删（v0.2.8）：换外观只剩「导入 css」一条路。
 */

const settings = useSettings();
const confirmReset = ref(false);
const newTestLang = ref('');
/** 正文配音：格式草稿 + 8 段规则（规则单独存，不进主设置） */
const formatDraft = ref(settings.value.general.dialogueFormat);
const rules = reactive<Record<RuleId, string>>(loadRules());
const ruleOpen = ref<RuleId | ''>('');

function syncDrafts(): void {
  formatDraft.value = settings.value.general.dialogueFormat;
  const fresh = loadRules();
  for (const key of Object.keys(DEFAULT_RULES) as RuleId[]) rules[key] = fresh[key];
}

watch(
  () => settings.value.general.dialogueFormat,
  (next) => {
    formatDraft.value = next;
  },
);
/**
 * 设置里只编辑「朗读规则」本身。
 * 「朗读风格」不在这里（它在提示词页那一段里，用户 v0.3.2 起要求设置页不出现）。
 */
const RULE_IDS = (Object.keys(RULE_TITLES) as RuleId[]).filter((id) => id !== 'style');

/** 批量标注的进度（跑完会自己 toast 总结，这里只是留一眼现场） */
const batch = reactive<BatchProgress>({ done: 0, total: 0, mesid: -1, ok: 0, skip: 0, fail: 0, running: false });

const batchText = computed(() => {
  if (batch.running) {
    return `正在标第 ${batch.mesid + 1} 楼 · 进度 ${batch.done}/${batch.total}（成功 ${batch.ok} · 跳过 ${batch.skip} · 失败 ${batch.fail}）`;
  }
  if (!batch.total) return '标完会写回楼层，点声波就能听；已经标过的楼会跳过，不重复花钱';
  return `上一批：${batch.total} 楼 · 成功 ${batch.ok} · 跳过 ${batch.skip} · 失败 ${batch.fail}`;
});

async function runBatch(count: number, force = false): Promise<void> {
  if (batch.running) return;
  Object.assign(batch, { done: 0, total: 0, mesid: -1, ok: 0, skip: 0, fail: 0, running: true });
  const progress = await annotateRecent(count, (next) => Object.assign(batch, next), force);
  Object.assign(batch, progress);
}

/* ── 全量备份 / 迁移（换设备用） ─────────────────────────────────────── */

const backupBusy = ref<'' | 'export' | 'import'>('');
const backupNote = ref('');

async function doExportAll(): Promise<void> {
  if (backupBusy.value) return;
  backupBusy.value = 'export';
  backupNote.value = '正在打包（音频多的时候要等一会儿）…';
  try {
    const counts = await downloadBackup();
    backupNote.value = `打包好了：${counts.audio} 条音频 · ${counts.sounds} 个音效 · ${counts.voices} 个音色收藏。传到新设备再「导入全量备份」。`;
    toast('success', '备份已开始下载');
  } catch (error) {
    backupNote.value = '';
    toast('error', `导出失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    backupBusy.value = '';
  }
}

async function doImportAll(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (backupBusy.value) return;
  backupBusy.value = 'import';
  backupNote.value = '正在导入…';
  try {
    const result = await importAll(file, { merge: true });
    backupNote.value = `导入完成（备份来自 v${result.version}）：${result.audio} 条音频 · ${result.sounds} 个音效 · ${result.voices} 个音色。已经是同一份的会跳过。`;
    toast('success', '全量备份导入完成');
    bootstrapEngines();
    syncDrafts();
  } catch (error) {
    backupNote.value = '';
    toast('error', `导入失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    backupBusy.value = '';
  }
}

/** 从小手机的 .json 备份搬：角色 / 音色 / 音效 / 能对上的设置 */
async function doImportPhone(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (backupBusy.value) return;
  backupBusy.value = 'import';
  backupNote.value = '正在从小手机备份里搬…';
  try {
    const result = await importIPhonie(file);
    backupNote.value = result.note;
    toast('success', '小手机备份导入完成');
    bootstrapEngines();
    syncDrafts();
  } catch (error) {
    backupNote.value = '';
    toast('error', `导入失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    backupBusy.value = '';
  }
}

/* ── 热更新 ─────────────────────────────────────────────────────────── */

const updateBusy = ref<'' | 'check' | 'apply'>('');
const updateNote = ref('');

const checkTimeText = computed(() => {
  const at = Number(settings.value.general.lastUpdateCheck) || 0;
  if (!at) return '';
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
});

async function doCheckUpdate(): Promise<void> {
  if (updateBusy.value) return;
  updateBusy.value = 'check';
  updateNote.value = '正在连 GitHub…';
  try {
    const info = await checkUpdate();
    rememberCheck();
    updateNote.value = info.newer
      ? `GitHub 上是最新的 v${info.latest}，比现在这份新。点「现在更新」直接换。`
      : `已经是最新的 v${info.latest}。`;
  } catch (error) {
    updateNote.value = '';
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    updateBusy.value = '';
  }
}

async function doApplyUpdate(): Promise<void> {
  if (updateBusy.value) return;
  updateBusy.value = 'apply';
  updateNote.value = '正在下载并替换…（替换后这一页会重新挂载）';
  try {
    const info = await applyUpdate();
    rememberCheck();
    updateNote.value = info.newer ? `已更新到 v${info.latest}。如果界面没变，刷新一下酒馆页面。` : '已经是最新的，不用更新。';
    if (info.newer) toast('success', `已热更新到 v${info.latest}`);
  } catch (error) {
    updateNote.value = '';
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    updateBusy.value = '';
  }
}

/** 折叠状态：只有「外观」是常开的 */
const open = reactive<Record<string, boolean>>({});

function isOpen(id: string): boolean {
  return open[id] === true;
}

function toggle(id: string): void {
  open[id] = !isOpen(id);
  if (id === 'annotate' && open[id]) refreshStApiProfiles();
}

/* ── ST-API（API 管理）自定义渠道勾选 ─────────────────────────────────── */

const stApiProfiles = ref<StApiProfile[]>(listStApiProfiles());

function refreshStApiProfiles(silent = true): void {
  stApiProfiles.value = listStApiProfiles();
  if (!silent) {
    toast('info', stApiProfiles.value.length ? `已刷新：读到 ${stApiProfiles.value.length} 个 API 渠道` : '未读到 ST-API 渠道，请先在 API 管理中添加');
  }
}

const selectedStApiProfile = computed<StApiProfile | null>(
  () =>
    stApiProfiles.value.find((p) => p.id === settings.value.general.storyApiProfileId) ||
    stApiProfiles.value[0] ||
    null,
);

const stApiProfileOptions = computed(() =>
  stApiProfiles.value.map((p) => {
    let host = p.url;
    try {
      host = new URL(p.url).host;
    } catch {
      /* ignore */
    }
    const hintParts = [host || '未填地址'];
    if (p.model) hintParts.push(p.model);
    if (!p.key) hintParts.push('无明文密钥');
    return { value: p.id, label: p.name, hint: hintParts.join(' · ') };
  }),
);

const stApiModelOptions = computed(() => {
  const p = selectedStApiProfile.value;
  if (!p) return [];
  const seen = new Set<string>();
  const out: Array<{ value: string; label: string; hint?: string }> = [];
  const add = (m: string, hint?: string) => {
    const id = String(m || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(hint ? { value: id, label: id, hint } : { value: id, label: id });
  };
  if (p.model) add(p.model, '渠道默认');
  for (const m of p.favModels) add(m, '星标');
  for (const m of p.models) add(m);
  return out;
});

function onSelectStApiProfile(id: string): void {
  const picked = stApiProfiles.value.find((p) => p.id === id);
  const nextModel = picked ? (picked.model || picked.favModels[0] || picked.models[0] || '') : '';
  updateSettings({
    general: {
      ...settings.value.general,
      storyApiProfileId: id,
      storyApiModel: nextModel,
    },
  });
  pushVoiceRouteToStApi(id, nextModel);
}

type Section = {
  id: string;
  title: string;
  /** 默认收起 */
  fold: boolean;
  /** 卡头右侧的一句摘要 */
  summary?: () => string;
  fields?: import('@/engines/types').Field[];
  /** 特殊内容的卡片 */
  slot?: 'lang' | 'style' | 'data' | 'wave' | 'annotate' | 'playback' | 'format';
};

const SUB_POS_LABEL: Record<string, string> = { top: '顶居中', 'top-left': '左上方', bottom: '底部' };

const SECTIONS: Section[] = [
  {
    id: 'look',
    title: '',
    fold: false,
    fields: [
      { key: 'theme', label: '外观', type: 'select', value: 'system', options: [['system', '跟随酒馆'], ['light', '浅色'], ['dark', '深色']] },
    ],
  },
  {
    id: 'wave',
    title: '声波小窗',
    fold: true,
    slot: 'wave',
    summary: () =>
      `${settings.value.general.storyVoice ? '声波开' : '声波关'} · ${settings.value.general.subtitleBar ? `小窗${SUB_POS_LABEL[settings.value.general.subtitlePos] || '顶居中'}` : '小窗关'}`,
  },
  {
    id: 'annotate',
    title: '标注与 API',
    fold: true,
    slot: 'annotate',
    summary: () => {
      const p = selectedStApiProfile.value;
      const model = settings.value.general.storyApiModel || p?.model || '';
      return p ? `${p.name}${model ? ` · ${model}` : ''}` : '未选 API 渠道';
    },
  },
  {
    id: 'playback',
    title: '播放与菜单',
    fold: true,
    slot: 'playback',
    summary: () => `音效 ${Math.round(settings.value.general.sfxVolume * 100)}% · 氛围 ${Math.round(settings.value.general.ambienceVolume * 100)}%`,
  },
  {
    id: 'format',
    title: '格式与规则',
    fold: true,
    slot: 'format',
    summary: () => `${settings.value.general.shortTags ? '短标签' : '标准标签'} · ${RULE_IDS.length} 条规则`,
  },
  {
    id: 'lang',
    title: '语言与试听台词',
    fold: true,
    slot: 'lang',
    summary: () => `默认 ${settings.value.general.defaultLanguage} · ${Object.keys(settings.value.general.testLines).length} 个语种`,
  },
  {
    id: 'synth',
    title: '合成',
    fold: true,
    summary: () => `并发 ${settings.value.general.concurrency} · 超时 ${Math.round(settings.value.general.timeoutMs / 1000)}s`,
    fields: [
      { key: 'concurrency', label: '每家引擎并发数', type: 'number', value: 2, min: 1, max: 8, step: 1, help: '同时发几个请求；老报 429 就调小' },
      { key: 'timeoutMs', label: '超时 · 毫秒', type: 'number', value: 60000, min: 5000, max: 180000, step: 1000 },
      { key: 'proxyFallback', label: '直连失败时走酒馆转发', type: 'boolean', value: true, help: '网页直连被跨域拦住时用；App 版酒馆没有这个功能' },
    ],
  },
  {
    id: 'cache',
    title: '缓存',
    fold: true,
    summary: () =>
      settings.value.general.cacheEnabled ? `上限 ${settings.value.general.cacheLimitMB} MB` : '已关闭',
    fields: [
      { key: 'cacheEnabled', label: '缓存生成的声音', type: 'boolean', value: true, help: '同一句话、同一组参数不再重复计费' },
      { key: 'cacheLimitMB', label: '缓存上限 · MB', type: 'number', value: 200, min: 0, max: 4096, step: 10, help: '超出后从最久没听的开始删；0 等于关闭' },
    ],
  },
  {
    id: 'style',
    title: '样式',
    fold: true,
    slot: 'style',
    summary: () => (settings.value.general.customCss ? `已导入 ${settings.value.general.customCss.length} 字符` : '默认外观'),
  },
  { id: 'data', title: '数据', fold: true, slot: 'data' },
];

/* ── 正文配音：格式校验 + 试解析 + 规则编辑 ───────────────────────── */

const formatCheck = computed(() => compileFormat(formatDraft.value));

/** 真正生效的格式（跟着「短标签」开关在 <tts> / <i-tts> 之间切） */
const effectiveFormat = computed(() => {
  const draft = String(formatDraft.value || '').trim();
  return builtinVoiceFormat(draft, settings.value.general.shortTags === true) || DEFAULT_FORMAT;
});

const demoSource = computed(() => {
  const format = effectiveFormat.value;
  return format
    .split('{译文}')
    .join('The rain has not stopped.')
    .split('{角色}')
    .join('郁森')
    .split('{情绪}')
    .join('平静')
    .split('{文本}')
    .join('雨还没停。再坐一会儿吧。');
});

const demoLines = computed(() => parseDialogue(demoSource.value, effectiveFormat.value));
const demoProblems = computed(() => dialogueProblems(demoSource.value, demoLines.value).map((problem) => problem.reason));
const demoHtml = computed(() => renderDialogue(demoLines.value));

const rulesPreview = computed(() =>
  rulesFor([{ name: '郁森', engine: 'fish', model: 's2.1-pro' }], { rules: rules as Record<RuleId, string> }),
);

function saveFormat(): void {
  const check = compileFormat(formatDraft.value);
  if (!check.ok) {
    toast('warning', check.error);
    return;
  }
  patch('dialogueFormat', check.format);
  toast('success', '台词格式已保存');
}

function commitRules(): void {
  saveRules(rules);
  toast('success', '朗读规则已保存');
}

function resetRules(): void {
  for (const key of Object.keys(DEFAULT_RULES) as RuleId[]) rules[key] = DEFAULT_RULES[key];
  saveRules(rules);
  toast('info', '规则已恢复出厂');
}

function patch(key: keyof GeneralSettings, value: unknown): void {
  updateSettings({ general: { ...settings.value.general, [key]: value } });
}

function setLang(code: string): void {
  patch('defaultLanguage', code);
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
  downloadBlob(new Blob([JSON.stringify(getSettings(), null, 2)], { type: 'application/json' }), 'voice-settings.json');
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
      syncDrafts();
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
  syncDrafts();
  toast('success', '已恢复默认设置');
}
</script>

<template>
  <div v-for="section in SECTIONS" :key="section.id" class="vv-card">
    <div
      v-if="section.title"
      class="vv-card-head"
      :class="{ 'is-clickable': section.fold }"
      :role="section.fold ? 'button' : undefined"
      :tabindex="section.fold ? 0 : undefined"
      @click="section.fold && toggle(section.id)"
      @keydown.enter="section.fold && toggle(section.id)"
    >
      <span class="vv-card-title">{{ section.title }}</span>
      <span class="vv-spacer" />
      <span v-if="section.summary" class="vv-hint">{{ section.summary() }}</span>
      <Icon
        v-if="section.fold"
        name="chevronDown"
        :size="14"
        class="vv-chevron"
        :class="{ 'is-closed': !isOpen(section.id) }"
      />
    </div>

    <!-- 普通字段卡 -->
    <div v-if="section.fields && (!section.fold || isOpen(section.id))" class="vv-set-group">
      <Field
        v-for="field in section.fields"
        :key="field.key"
        :field="field"
        :model-value="settings.general[field.key as keyof GeneralSettings]"
        @update="(value) => patch(field.key as keyof GeneralSettings, value)"
      />
    </div>

    <!-- 语言与试听台词 -->
    <div v-if="section.slot === 'lang' && isOpen(section.id)" class="vv-set-group">
      <div class="vv-set-row is-column">
        <div class="vv-set-text">
          <span>默认语言</span>
          <small>角色里单独设了就用角色的；小众语种直接打在下框里</small>
        </div>
        <LangChips :model-value="settings.general.defaultLanguage" @update="setLang" />
      </div>

      <div class="vv-section" style="margin: 10px 0 4px">
        <span>试听台词（按语种各一句）</span>
        <i />
      </div>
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
      <div class="vv-chips is-right" style="padding-top: 8px">
        <input v-model="newTestLang" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="加一个语种：fr / ru / th …" @keydown.enter="addTestLang" />
        <button class="vv-btn is-tiny" @click="addTestLang">
          <Icon name="plus" :size="12" />
          加语种
        </button>
      </div>
      <p class="vv-hint">删掉出厂的三句（zh / en / ja）会恢复成默认台词；自己加的语种删了就没了。</p>
    </div>

    <!-- 样式：只导入 css，不提供在线编辑 -->
    <div v-if="section.slot === 'style' && isOpen(section.id)" class="vv-set-group">
      <p class="vv-hint">
        导入一份 <code>.css</code>：它会加在所有样式之后，可以覆盖任意 <code>.vv-*</code> 类和
        <code>--vv-*</code> 变量。想改回原样就点「清除」。
      </p>
      <div class="vv-chips is-right">
        <label class="vv-btn is-tiny">
          <Icon name="upload" :size="12" />
          导入样式文件
          <input type="file" accept=".css,text/css" style="display: none" @change="importCss" />
        </label>
        <button v-if="settings.general.customCss" class="vv-btn is-tiny is-ghost is-danger" @click="patch('customCss', '')">
          清除
        </button>
      </div>
    </div>

    <!-- 1. 声波小窗 -->
    <div v-if="section.slot === 'wave' && isOpen(section.id)" class="vv-set-group">
      <div class="vv-set-row is-switch">
        <div class="vv-set-text">
          <span>在正文里挂声波按钮</span>
          <small>打开后聊天里的台词会变成可点的声波；提示词在切换卡的「提示词」页里改</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.storyVoice }"
          :aria-pressed="settings.general.storyVoice"
          @click="patch('storyVoice', !settings.general.storyVoice)"
        >
          <span />
        </button>
      </div>

      <div class="vv-set-row is-switch is-child">
        <div class="vv-set-text">
          <span>声波律动动画</span>
          <small>关掉后声波柱子不动（省电；手机上滑动更顺）</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.waveMotion }"
          :aria-pressed="settings.general.waveMotion"
          @click="patch('waveMotion', !settings.general.waveMotion)"
        >
          <span />
        </button>
      </div>

      <div class="vv-set-row is-child">
        <div class="vv-set-text">
          <span>声波大小</span>
          <small>{{ Math.round(settings.general.waveScale * 100) }}%（默认 65%，贴近小手机补丁比例）</small>
        </div>
        <div class="vv-range">
          <input
            type="range"
            min="0.45"
            max="1.2"
            step="0.05"
            :value="settings.general.waveScale"
            @input="patch('waveScale', Number(($event.target as HTMLInputElement).value))"
          />
          <span>{{ Math.round(settings.general.waveScale * 100) }}%</span>
        </div>
      </div>

      <div v-if="settings.general.waveMotion" class="vv-set-row is-child">
        <div class="vv-set-text">
          <span>声波变化幅度</span>
          <small>{{ Math.round(settings.general.waveAmplitude * 100) }}%（播放 / 生成时柱子的起伏幅度）</small>
        </div>
        <div class="vv-range">
          <input
            type="range"
            min="0.2"
            max="1.5"
            step="0.1"
            :value="settings.general.waveAmplitude"
            @input="patch('waveAmplitude', Number(($event.target as HTMLInputElement).value))"
          />
          <span>{{ Math.round(settings.general.waveAmplitude * 100) }}%</span>
        </div>
      </div>

      <div class="vv-set-row is-switch is-child">
        <div class="vv-set-text">
          <span>声波颜色跟随酒馆主题</span>
          <small>开启时跟随酒馆 SmartTheme 的引号色 / 正文色 / 下划线色；关掉后用下方自定义色</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.waveThemeColor }"
          :aria-pressed="settings.general.waveThemeColor"
          @click="patch('waveThemeColor', !settings.general.waveThemeColor)"
        >
          <span />
        </button>
      </div>

      <div v-if="!settings.general.waveThemeColor" class="vv-set-row is-child">
        <div class="vv-set-text">
          <span>自定义声波颜色</span>
          <small>柱子、已生成圆点、听过横线统一使用这个颜色</small>
        </div>
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
          <button
            v-for="c in ['#58a6ff', '#ff9d7a', '#e8e8e8', '#e6b450', '#f07198', '#6ad4a4']"
            :key="c"
            type="button"
            :title="c"
            :style="{
              width: '20px',
              height: '20px',
              borderRadius: '50%',
              background: c,
              border: settings.general.waveColor.toLowerCase() === c ? '2px solid #fff' : '1px solid rgba(255,255,255,0.25)',
              cursor: 'pointer',
              padding: 0,
            }"
            @click="patch('waveColor', c)"
          />
          <input
            class="vv-color"
            type="color"
            :value="settings.general.waveColor"
            @input="patch('waveColor', ($event.target as HTMLInputElement).value)"
            @change="patch('waveColor', ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>

      <div class="vv-set-row is-switch">
        <div class="vv-set-text">
          <span>台词播放小窗</span>
          <small>播台词时浮现极窄灵动胶囊条，双语台词自动读原文、显示中文译文，播完自动收起</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.subtitleBar }"
          :aria-pressed="settings.general.subtitleBar"
          @click="patch('subtitleBar', !settings.general.subtitleBar)"
        >
          <span />
        </button>
      </div>

      <div v-if="settings.general.subtitleBar" class="vv-set-row is-inline is-child">
        <div class="vv-set-text">
          <span>小窗停靠位置</span>
          <small>极窄单行不挡正文，可按习惯停在顶部或左上方</small>
        </div>
        <SheetSelect
          title="台词小窗位置"
          :model-value="settings.general.subtitlePos"
          :options="[
            { value: 'top', label: '顶部居中', hint: '默认；紧贴顶部安全区，像灵动岛一样' },
            { value: 'top-left', label: '左上方', hint: '靠左上角停靠，避开顶部中间按钮' },
            { value: 'bottom', label: '底部输入框上方', hint: '贴近视线下方，像电影字幕条' },
          ]"
          @update="(value) => patch('subtitlePos', value)"
        />
      </div>

      <div v-if="settings.general.subtitleBar" class="vv-set-row is-column is-child">
        <div class="vv-set-text">
          <span>台词 / 译文包裹符号</span>
          <small>小窗提取中文译文时识别的符号对（空格或逗号分隔，写「左…右」；自动支持 *『…』* 等组合嵌套）</small>
        </div>
        <input
          class="vv-input vv-mono"
          :value="settings.general.subtitleWrappers"
          :placeholder="DEFAULT_SUBTITLE_WRAPPERS"
          @change="patch('subtitleWrappers', ($event.target as HTMLInputElement).value.trim() || DEFAULT_SUBTITLE_WRAPPERS)"
        />
        <div class="vv-chips is-right">
          <button
            v-if="settings.general.subtitleWrappers !== DEFAULT_SUBTITLE_WRAPPERS"
            type="button"
            class="vv-btn is-tiny is-ghost"
            @click="patch('subtitleWrappers', DEFAULT_SUBTITLE_WRAPPERS)"
          >
            恢复默认符号
          </button>
        </div>
      </div>
    </div>

    <!-- 2. 标注与 API -->
    <div v-if="section.slot === 'annotate' && isOpen(section.id)" class="vv-set-group">
      <div class="vv-set-row is-inline">
        <div class="vv-set-text">
          <span>ST-API 渠道</span>
          <small v-if="stApiProfiles.length">仅读取 ST-API（API 管理）已保存的渠道</small>
          <small v-else style="color: var(--vv-danger)">未读到渠道：请确认已启用 ST-API 并添加渠道，再点右侧刷新</small>
        </div>
        <div style="display: flex; align-items: center; gap: 6px; min-width: 0">
          <SheetSelect
            v-if="stApiProfiles.length"
            title="勾选 ST-API 渠道"
            placeholder="点击选择渠道…"
            :model-value="selectedStApiProfile?.id || ''"
            :options="stApiProfileOptions"
            @update="onSelectStApiProfile"
          />
          <button
            type="button"
            class="vv-btn is-tiny is-icon"
            title="重新读取 ST-API 渠道列表"
            @click="refreshStApiProfiles(false)"
          >
            <Icon name="refresh" :size="12" />
          </button>
        </div>
      </div>

      <div v-if="selectedStApiProfile" class="vv-set-row is-column is-child">
        <div class="vv-set-text">
          <span>使用模型</span>
          <small>可从该渠道模型列表勾选，或直接手动输入模型名（切换后立即生效，留空用渠道默认）</small>
        </div>
        <div style="display: flex; align-items: center; gap: 6px; width: 100%; flex-wrap: wrap">
          <SheetSelect
            v-if="stApiModelOptions.length"
            title="选择模型"
            placeholder="从列表勾选…"
            :model-value="settings.general.storyApiModel"
            :options="stApiModelOptions"
            @update="(value) => { patch('storyApiModel', value); pushVoiceRouteToStApi(selectedStApiProfile?.id || '', value); }"
          />
          <input
            class="vv-input"
            style="flex: 1 1 160px; min-width: 0"
            :value="settings.general.storyApiModel"
            :placeholder="selectedStApiProfile.model || '例如 gpt-4o-mini / gemini-2.5-flash'"
            @input="patch('storyApiModel', ($event.target as HTMLInputElement).value.trim())"
            @change="(e) => { const v = (e.target as HTMLInputElement).value.trim(); patch('storyApiModel', v); pushVoiceRouteToStApi(selectedStApiProfile?.id || '', v); }"
          />
        </div>
      </div>

      <div class="vv-set-row is-switch">
        <div class="vv-set-text">
          <span>自动标注</span>
          <small>正文出来之后自动标注台词与音效；关掉就是手动标注</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.storyAuto }"
          :aria-pressed="settings.general.storyAuto"
          @click="patch('storyAuto', !settings.general.storyAuto)"
        >
          <span />
        </button>
      </div>

      <div class="vv-set-row is-switch">
        <div class="vv-set-text">
          <span>自动生成配音</span>
          <small>标注台词完成后立刻自动生成配音（手动标注与自动标注均生效）；关掉就等你点声波</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.storyAutoTts }"
          :aria-pressed="settings.general.storyAutoTts"
          @click="patch('storyAutoTts', !settings.general.storyAutoTts)"
        >
          <span />
        </button>
      </div>

      <div class="vv-set-row is-switch">
        <div class="vv-set-text">
          <span>自动挑音色</span>
          <small>标注完成后，让 AI 按角色从音色库里挑一个音色；没挑到会留「待配」标记</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.autoVoice }"
          :aria-pressed="settings.general.autoVoice"
          @click="patch('autoVoice', !settings.general.autoVoice)"
        >
          <span />
        </button>
      </div>

      <div class="vv-set-row is-column">
        <div class="vv-set-text">
          <span>批量标注</span>
          <small>一次标完几楼；已经标过的跳过，不重复花钱</small>
        </div>
        <div class="vv-chips is-right">
          <button class="vv-btn is-tiny" :disabled="batch.running" @click="runBatch(3)">最近 3 楼</button>
          <button class="vv-btn is-tiny" :disabled="batch.running" @click="runBatch(10)">最近 10 楼</button>
          <button class="vv-btn is-tiny" :disabled="batch.running" @click="runBatch(0)">整篇</button>
          <button
            class="vv-btn is-tiny is-ghost"
            :disabled="batch.running"
            title="先摘掉旧标记再重新标一遍（会重新花模型调用）"
            @click="runBatch(0, true)"
          >
            整篇重标
          </button>
          <button v-if="batch.running" class="vv-btn is-tiny is-ghost is-danger" @click="cancelBatch()">停</button>
        </div>
        <p class="vv-hint">{{ batchText }}</p>
      </div>

      <div class="vv-set-row is-column">
        <div class="vv-set-text">
          <span>额外剥离</span>
          <small>一行一条：&lt;details&gt; 表示整段删掉同名成对标签；/正则/gi 按正则删。发给标注模型与正文聊天模型前都会剥离（楼层原文仍完整保留）。</small>
        </div>
        <textarea
          class="vv-textarea"
          rows="4"
          spellcheck="false"
          :value="settings.general.stripExtra"
          placeholder="&lt;details&gt;"
          @change="patch('stripExtra', ($event.target as HTMLTextAreaElement).value)"
        />
      </div>
    </div>

    <!-- 3. 播放与菜单 -->
    <div v-if="section.slot === 'playback' && isOpen(section.id)" class="vv-set-group">
      <div class="vv-set-row is-switch">
        <div class="vv-set-text">
          <span>整楼播放时把正文也念出来（旁白）</span>
          <small>台词之间的叙述按段落念；默认关。打开后点楼层的「整楼播放」会连旁白一起念</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.storyNarration }"
          :aria-pressed="settings.general.storyNarration"
          @click="patch('storyNarration', !settings.general.storyNarration)"
        >
          <span />
        </button>
      </div>

      <div v-if="settings.general.storyNarration" class="vv-set-row is-inline is-child">
        <div class="vv-set-text"><span>旁白用谁</span><small>系统朗读免费、不占额度；用角色就走「旁白」这个人的绑定</small></div>
        <SheetSelect
          title="旁白的声音"
          :model-value="settings.general.narrationMode"
          :options="[
            { value: 'system', label: '浏览器自带朗读', hint: '免费；手机上的声音取决于系统' },
            { value: 'role', label: '名叫「旁白」的角色', hint: '去配音页建一个叫「旁白」的人并绑音色' },
          ]"
          @update="(value) => patch('narrationMode', value)"
        />
      </div>

      <div class="vv-set-row">
        <div class="vv-set-text"><span>音效音量</span><small>{{ Math.round(settings.general.sfxVolume * 100) }}%</small></div>
        <div class="vv-range">
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            :value="settings.general.sfxVolume"
            @input="patch('sfxVolume', Number(($event.target as HTMLInputElement).value))"
          />
        </div>
      </div>

      <div class="vv-set-row">
        <div class="vv-set-text"><span>氛围音音量</span><small>{{ Math.round(settings.general.ambienceVolume * 100) }}%</small></div>
        <div class="vv-range">
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            :value="settings.general.ambienceVolume"
            @input="patch('ambienceVolume', Number(($event.target as HTMLInputElement).value))"
          />
        </div>
      </div>

      <div class="vv-set-row is-stack">
        <div class="vv-set-text">
          <span>楼层按钮（CC 菜单）显示项</span>
          <small>勾选的动作才会出现在楼层 CC 悬浮菜单里，不勾选则隐藏</small>
        </div>
        <div class="vv-chips" style="margin-top: 6px">
          <button
            v-for="opt in [
              ['annotateBoth', '标注台词和音效'],
              ['annotateVoice', '标注台词'],
              ['annotateSound', '标注音效'],
              ['annotatePlay', '标注并生成配音'],
              ['play', '整楼播放'],
              ['stopAmbience', '暂停氛围音'],
            ] as const"
            :key="opt[0]"
            type="button"
            class="vv-btn is-tiny"
            :class="{ 'is-ghost': !settings.general.floorMenuItems[opt[0]] }"
            @click="patch('floorMenuItems', { ...settings.general.floorMenuItems, [opt[0]]: !settings.general.floorMenuItems[opt[0]] })"
          >
            <Icon :name="settings.general.floorMenuItems[opt[0]] ? 'check' : 'plus'" :size="11" />
            {{ opt[1] }}
          </button>
        </div>
      </div>
    </div>

    <!-- 4. 格式与规则 -->
    <div v-if="section.slot === 'format' && isOpen(section.id)" class="vv-set-group">
      <p class="vv-hint">
        正文里的台词照这个格式写，才能被认出来变成声波按钮。四个字段
        <code>{译文}</code> <code>{角色}</code> <code>{情绪}</code> <code>{文本}</code> 各出现一次，中间要有固定文字。
        标签里面两种写法都认：三段 <code>角色|情绪|原文</code>，四段 <code>角色|情绪|译文|原文</code>。
      </p>
      <div class="vv-set-row is-column">
        <div class="vv-set-text">
          <span>台词格式</span>
          <small :style="{ color: formatCheck.ok ? '' : 'var(--vv-danger)' }">
            {{ formatCheck.ok ? '格式合法' : (formatCheck as any).error }}
          </small>
        </div>
        <textarea class="vv-textarea" rows="3" spellcheck="false" v-model="formatDraft" />
        <div class="vv-chips is-right">
          <button class="vv-btn is-tiny" @click="formatDraft = settings.general.dialogueFormat">还原</button>
          <button class="vv-btn is-tiny is-primary" @click="saveFormat">保存格式</button>
        </div>
      </div>

      <div class="vv-set-row is-switch">
        <div class="vv-set-text">
          <span>新输出用短标签 &lt;i-tts&gt;</span>
          <small>和出图、手机消息的短标签统一，别的插件排除成对标签时不会漏；两种写法永远都能读</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.shortTags }"
          :aria-pressed="settings.general.shortTags"
          @click="patch('shortTags', !settings.general.shortTags)"
        >
          <span />
        </button>
      </div>

      <div class="vv-section" style="margin: 10px 0 4px">
        <span>试解析</span>
        <i />
      </div>
      <p class="vv-hint vv-mono" style="word-break: break-all">{{ demoSource }}</p>
      <p class="vv-hint">
        解析出 <b>{{ demoLines.length }}</b> 句
        <span v-if="demoProblems.length"> · {{ demoProblems.join('；') }}</span>
        <span v-else-if="demoLines.length === 1"> · 第 1 句：{{ demoLines[0].role }} / {{ demoLines[0].emotion }} / {{ demoLines[0].text }}</span>
      </p>
      <div class="vv-demo" v-html="demoHtml"></div>

      <div class="vv-section" style="margin: 10px 0 4px">
        <span>朗读规则</span>
        <i />
      </div>
      <p class="vv-hint">只发在场的角色；未登记的角色只写规则不写名字。点开一段就能改。风格段落在「提示词」页里改。</p>
      <div v-for="id in RULE_IDS" :key="id">
        <button class="vv-group-head" type="button" @click="ruleOpen = ruleOpen === id ? '' : id">
          <Icon name="chevronDown" :size="13" class="vv-chevron" :class="{ 'is-closed': ruleOpen !== id }" />
          <span>{{ RULE_TITLES[id] }}</span>
          <i />
          <span class="vv-hint">{{ (rules[id] || '').length }} 字</span>
        </button>
        <textarea v-if="ruleOpen === id" class="vv-textarea" rows="6" v-model="rules[id]" spellcheck="false" />
      </div>
      <div class="vv-chips is-right" style="padding-top: 8px">
        <button class="vv-btn is-tiny is-ghost" @click="resetRules">恢复出厂规则</button>
        <button class="vv-btn is-tiny is-primary" @click="commitRules">保存规则</button>
      </div>

      <div class="vv-section" style="margin: 10px 0 4px">
        <span>拼出来的提示词（示例）</span>
        <i />
      </div>
      <pre class="vv-json">{{ rulesPreview }}</pre>
    </div>
    <!-- 数据 -->
    <div v-if="section.slot === 'data' && isOpen(section.id)" class="vv-set-group">
      <p class="vv-hint">
        密钥存在浏览器本地（跟随酒馆账号），音频缓存、音效库和用量记录在 IndexedDB 里，都不会上传。
        <span class="vv-mono">v{{ VERSION }}</span>
      </p>

      <div class="vv-section" style="margin: 10px 0 4px">
        <span>换设备 / 迁移</span>
        <i />
      </div>
      <p class="vv-hint">
        换手机、或者从旧设备搬过来，用这一个 <code>.zip</code> 全带走：密钥、角色绑定、引擎参数、提示词块、朗读规则、
        音色收藏、音效库、已经生成过的音频。旧设备上导出，新设备上导入就行。
      </p>
      <div class="vv-chips is-right">
        <button class="vv-btn is-tiny is-primary" :disabled="backupBusy !== ''" @click="doExportAll">
          <Icon name="download" :size="12" />
          {{ backupBusy === 'export' ? '打包中…' : '导出全量备份' }}
        </button>
        <label class="vv-btn is-tiny">
          <Icon name="upload" :size="12" />
          导入全量备份
          <input type="file" accept=".zip,application/zip" style="display: none" @change="doImportAll" />
        </label>
        <label class="vv-btn is-tiny">
          <Icon name="upload" :size="12" />
          导入小手机备份
          <input type="file" accept=".json,application/json" style="display: none" @change="doImportPhone" />
        </label>
      </div>
      <p v-if="backupNote" class="vv-hint">{{ backupNote }}</p>

      <div class="vv-section" style="margin: 10px 0 4px">
        <span>设置文件</span>
        <i />
      </div>
      <div class="vv-chips is-right">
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

      <div class="vv-section" style="margin: 12px 0 4px">
        <span>热更新</span>
        <i />
      </div>
      <p class="vv-hint">
        当前 <b>v{{ VERSION }}</b>
        <span v-if="settings.general.lastUpdateCheck"> · 上次检查 {{ checkTimeText }}</span>
      </p>
      <div class="vv-set-row is-switch">
        <div class="vv-set-text">
          <span>启动时自动检查更新</span>
          <small>只提示，不自动替换；有新版本时你去点「现在更新」</small>
        </div>
        <button
          type="button"
          class="vv-switch"
          :class="{ 'is-on': settings.general.autoUpdate }"
          :aria-pressed="settings.general.autoUpdate"
          @click="patch('autoUpdate', !settings.general.autoUpdate)"
        >
          <span />
        </button>
      </div>
      <div class="vv-chips is-right">
        <button class="vv-btn is-tiny" :disabled="updateBusy !== ''" @click="doCheckUpdate">
          <Icon name="refresh" :size="12" />
          {{ updateBusy === 'check' ? '检查中…' : '检查更新' }}
        </button>
        <button class="vv-btn is-tiny is-primary" :disabled="updateBusy !== '' " @click="doApplyUpdate">
          <Icon name="sparkles" :size="12" />
          {{ updateBusy === 'apply' ? '更新中…' : '现在更新' }}
        </button>
      </div>
      <p v-if="updateNote" class="vv-hint">{{ updateNote }}</p>
    </div>
  </div>
</template>
