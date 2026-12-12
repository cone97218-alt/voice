<script setup lang="ts">
import { reactive, ref } from 'vue';
import { getEngine, listEngines } from '@/engines';
import { audition, synthesize, voiceStatus } from '@/core/tts';
import { currentCharacterName } from '@/core/env';
import { testLineFor, updateSettings } from '@/core/settings';
import { app, playBlob, stopAudio, toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';
import SheetSelect from './SheetSelect.vue';
import Icon from './Icon.vue';

/**
 * 角色页：谁用哪把嗓子。
 *
 * 一条绑定 = { 角色名, 引擎, 模型, 音色, 语言, 音量 }。
 * 相册留声、正文配音、第三方脚本都靠 `synthesize({ role })` 找这里。
 *
 * 版式：一个角色一张卡，头像取名字第一个字；状态用徽标说，不写长句。
 */

const settings = useSettings();
const engines = listEngines();
const newName = ref('');
const picking = reactive<Record<string, boolean>>({});
const voices = reactive<Record<string, Array<{ id: string; name: string; info?: string }>>>({});
const query = reactive<Record<string, string>>({});
const busy = reactive<Record<string, string>>({});
/** 角色卡默认折叠（准则 §6.6.1：人会越来越多） */
const opened = reactive<Record<string, boolean>>({});

function isOpen(id: string): boolean {
  return opened[id] === true;
}

function toggleRole(id: string): void {
  opened[id] = !isOpen(id);
}

function addRole(): void {
  const name = newName.value.trim();
  if (!name) return;
  if (settings.value.roles.some((role) => role.name === name)) {
    toast('warning', '已经有同名角色了');
    return;
  }
  updateSettings({
    roles: [
      ...settings.value.roles,
      { id: `role_${Date.now().toString(36)}`, name, engine: 'fish', model: '', voice: '', language: settings.value.general.defaultLanguage, volume: 1 },
    ],
  });
  newName.value = '';
}

function patchRole(id: string, patch: Record<string, unknown>): void {
  updateSettings({
    roles: settings.value.roles.map((role) => (role.id === id ? { ...role, ...patch } : role)),
  });
}

function removeRole(id: string): void {
  updateSettings({ roles: settings.value.roles.filter((role) => role.id !== id) });
}

function statusOf(name: string): string {
  const status = voiceStatus(name);
  return status.ready ? '' : status.missing;
}

function initialOf(name: string): string {
  return String(name || '?').trim().slice(0, 1).toUpperCase();
}

async function loadVoices(id: string, engineId: string): Promise<void> {
  const def = getEngine(engineId);
  if (!def?.voices) {
    toast('warning', '这家引擎没有音色列表，直接在「音色」里填 ID');
    return;
  }
  busy[id] = 'voices';
  try {
    const conn = settings.value.connections[engineId] || {};
    const key = conn.keys?.[Number(conn.current) || 0] || null;
    const list = await def.voices(conn, { key, keys: conn.keys || [] }, query[id] || '');
    voices[id] = list;
    picking[id] = true;
    if (!list.length) toast('warning', '没有读到音色，检查密钥或中转');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    busy[id] = '';
  }
}

async function preview(role: { id: string; name: string; engine: string; model: string; voice: string; language: string }): Promise<void> {
  busy[role.id] = 'preview';
  try {
    const blob = await audition({
      engine: role.engine,
      model: role.model || undefined,
      voice: role.voice,
      language: role.language,
      // 试听台词跟着这个人的「台词语言」走（设置 → 试听台词里按语种各备一句）
      text: testLineFor(role.language, settings.value.general.testLines),
      emotion: '平静',
    });
    await playBlob(blob, role.id);
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    busy[role.id] = '';
  }
}

async function generateOnce(role: { id: string; name: string; engine: string; model: string; voice: string; language: string }): Promise<void> {
  busy[role.id] = 'gen';
  try {
    const result = await synthesize({
      role: role.name,
      text: testLineFor(role.language, settings.value.general.testLines),
      emotion: '平静',
    });
    await playBlob(result.blob, role.id);
    toast('info', result.fromCache ? '来自缓存' : '已生成并缓存');
  } catch (error) {
    toast('error', error instanceof Error ? error.message : String(error));
  } finally {
    busy[role.id] = '';
  }
}

function pickVoice(id: string, voiceId: string): void {
  patchRole(id, { voice: voiceId });
  picking[id] = false;
}

function fillCurrentCharacter(): void {
  const name = currentCharacterName();
  if (!name) {
    toast('warning', '酒馆里没有打开的角色');
    return;
  }
  newName.value = name;
}
</script>

<template>
  <!-- 添加与试听 -->
  <div class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">角色音色</span>
      <span class="vv-badge">{{ settings.roles.length }} 个</span>
      <span class="vv-spacer" />
      <span class="vv-hint">点角色卡展开</span>
    </div>

    <div class="vv-set-row">
      <div class="vv-set-text">
        <span>加角色</span>
        <small>名字要和正文里说话的那一个完全一致</small>
      </div>
      <div class="vv-chips" style="flex: 0 1 320px">
        <input v-model="newName" class="vv-input" style="flex: 1 1 auto; min-width: 0" placeholder="角色名" @keydown.enter="addRole" />
        <button class="vv-btn is-tiny is-primary" @click="addRole">
          <Icon name="plus" :size="12" />
          添加
        </button>
        <button class="vv-btn is-tiny is-ghost" title="把酒馆当前角色名填进来" @click="fillCurrentCharacter">
          <Icon name="user" :size="12" />
          当前
        </button>
      </div>
    </div>
    <p class="vv-hint" style="padding-top: 6px">
      试听台词不在这一页了：设置 → 「试听台词」，按语种各备一句，试听会自动挑这个人的语言。
    </p>
  </div>

  <!-- 空状态 -->
  <div v-if="!settings.roles.length" class="vv-empty">
    <span class="vv-empty-icon"><Icon name="users" :size="22" /></span>
    <h3>还没有绑定任何角色</h3>
    <p>在上面加一个角色，再给它选音色。相册留声、正文配音都靠这里的绑定找人。</p>
  </div>

  <!-- 角色卡：默认折叠，点卡头展开 -->
  <div v-for="role in settings.roles" :key="role.id" class="vv-card">
    <div class="vv-card-head is-clickable" role="button" tabindex="0" @click="toggleRole(role.id)" @keydown.enter="toggleRole(role.id)">
      <span class="vv-avatar">{{ initialOf(role.name) }}</span>
      <div class="vv-card-title-wrap">
        <span class="vv-card-title">{{ role.name }}</span>
        <span class="vv-hint vv-mono vv-ellipsis" style="max-width: 220px">{{ role.voice || '还没有选音色' }}</span>
      </div>
      <span class="vv-spacer" />
      <span v-if="!statusOf(role.name)" class="vv-badge is-ok">
        <Icon name="check" :size="10" />
        可以出声
      </span>
      <span v-else class="vv-badge is-warn">缺东西</span>
      <button class="vv-btn is-tiny is-icon" :disabled="busy[role.id] === 'preview'" title="试听（念设置里这个语种那一句）" @click.stop="preview(role)">
        <Icon :name="busy[role.id] === 'preview' ? 'clock' : 'play'" :size="12" />
      </button>
      <Icon name="chevronDown" :size="14" class="vv-chevron" :class="{ 'is-closed': !isOpen(role.id) }" />
    </div>

    <p v-if="statusOf(role.name)" class="vv-err">{{ statusOf(role.name) }}</p>

    <div v-if="isOpen(role.id)">
      <div class="vv-set-row">
        <div class="vv-set-text"><span>引擎</span></div>
        <SheetSelect
          compact
          title="选择引擎"
          :model-value="role.engine"
          :options="engines.map((def) => ({ value: def.id, label: def.name }))"
          @update="(value) => patchRole(role.id, { engine: value, voice: '' })"
        />
      </div>

    <div class="vv-set-row">
      <div class="vv-set-text"><span>模型</span><small>留空就跟随引擎页的设置</small></div>
      <SheetSelect
        compact
        title="选择模型"
        :model-value="role.model"
        :options="[
          { value: '', label: '跟随引擎设置' },
          ...(getEngine(role.engine)?.models || []).map((model) => ({ value: model, label: model })),
        ]"
        @update="(value) => patchRole(role.id, { model: value })"
      />
    </div>

    <div class="vv-set-row">
      <div class="vv-set-text">
        <span>音色</span>
        <small>可以直接填 ID，也可以点「选音色」从引擎里挑</small>
      </div>
      <div class="vv-chips vv-set-control">
        <input
          class="vv-input"
          style="flex: 1 1 auto; min-width: 0"
          :value="role.voice"
          placeholder="音色 ID"
          @change="patchRole(role.id, { voice: ($event.target as HTMLInputElement).value.trim() })"
        />
        <button class="vv-btn is-tiny" :disabled="busy[role.id] === 'voices'" @click="loadVoices(role.id, role.engine)">
          {{ busy[role.id] === 'voices' ? '读取中' : '选音色' }}
        </button>
      </div>
    </div>

    <!-- 音色选择面板 -->
    <div v-if="picking[role.id]" class="vv-picker">
      <div class="vv-chips">
        <input
          v-model="query[role.id]"
          class="vv-input"
          style="flex: 1 1 auto; min-width: 0"
          placeholder="搜索音色名或 ID"
          @keydown.enter="loadVoices(role.id, role.engine)"
        />
        <button class="vv-btn is-tiny" @click="loadVoices(role.id, role.engine)">
          <Icon name="search" :size="12" />
          搜索
        </button>
        <button class="vv-btn is-tiny is-ghost" @click="picking[role.id] = false">收起</button>
      </div>
      <div v-if="(voices[role.id] || []).length" class="vv-list" style="max-height: 240px; overflow-y: auto">
        <div
          v-for="voice in voices[role.id]"
          :key="voice.id"
          class="vv-list-row"
          :class="{ 'is-picked': role.voice === voice.id }"
          role="button"
          tabindex="0"
          @click="pickVoice(role.id, voice.id)"
          @keydown.enter="pickVoice(role.id, voice.id)"
        >
          <span class="vv-row-main vv-ellipsis" :title="voice.info || voice.name">
            <b style="font-size: 12.5px; font-weight: 600">{{ voice.name }}</b>
            <span v-if="voice.info" class="vv-hint"> · {{ voice.info }}</span>
          </span>
          <Icon v-if="role.voice === voice.id" name="check" :size="13" style="color: var(--vv-accent); flex: none" />
        </div>
      </div>
      <p v-else class="vv-hint">还没有读到音色。</p>
    </div>

    <div class="vv-set-row">
      <div class="vv-set-text">
        <span>台词语言</span>
        <small>zh / ja / en / yue，也可以手打任意语言</small>
      </div>
      <input
        class="vv-input"
        :value="role.language"
        placeholder="zh"
        @change="patchRole(role.id, { language: ($event.target as HTMLInputElement).value.trim() || 'zh' })"
      />
    </div>

    <div class="vv-set-row">
      <div class="vv-set-text"><span>音量</span><small>只影响这一个角色</small></div>
      <div class="vv-range">
        <input
          type="range"
          min="0.2"
          max="2"
          step="0.05"
          :value="role.volume"
          @input="patchRole(role.id, { volume: Number(($event.target as HTMLInputElement).value) })"
        />
        <span>{{ Math.round(role.volume * 100) }}%</span>
      </div>
    </div>

      <!-- 展开后底部：生成一句 / 删除 -->
      <div class="vv-chips" style="padding-top: 10px">
        <button class="vv-btn is-tiny" :disabled="busy[role.id] === 'gen'" @click="generateOnce(role)">
          <Icon :name="busy[role.id] === 'gen' ? 'clock' : 'sparkles'" :size="12" />
          生成并缓存一句
        </button>
        <span class="vv-spacer" />
        <button class="vv-btn is-tiny is-ghost is-danger" @click="removeRole(role.id)">
          <Icon name="trash" :size="12" />
          删除这个角色
        </button>
      </div>
    </div>
  </div>

  <div v-if="app.playing" class="vv-card is-playing">
    <div class="vv-card-head">
      <span class="vv-busy"><i class="vv-dot" />正在播放</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost" @click="stopAudio">
        <Icon name="stop" :size="11" />
        停止
      </button>
    </div>
  </div>
</template>
