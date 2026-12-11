<script setup lang="ts">
import { reactive, ref } from 'vue';
import { getEngine, listEngines } from '@/engines';
import { audition, synthesize, voiceStatus } from '@/core/tts';
import { currentCharacterName } from '@/core/env';
import { updateSettings } from '@/core/settings';
import { app, playBlob, stopAudio, toast } from '@/state/app';
import { useSettings } from '@/state/useSettings';

/**
 * 角色页：谁用哪把嗓子。
 *
 * 一条绑定 = { 角色名, 引擎, 模型, 音色, 语言, 音量 }。
 * 相册留声、正文配音、第三方脚本都靠 `synthesize({ role })` 找这里。
 */

const settings = useSettings();
const engines = listEngines();
const newName = ref('');
const picking = reactive<Record<string, boolean>>({});
const voices = reactive<Record<string, Array<{ id: string; name: string; info?: string }>>>({});
const query = reactive<Record<string, string>>({});
const busy = reactive<Record<string, string>>({});
const testText = ref('雨还没停。再坐一会儿吧。');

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
      text: testText.value,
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
    const result = await synthesize({ role: role.name, text: testText.value, emotion: '平静' });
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
  <div class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">角色音色绑定</span>
      <span class="vv-card-sub">{{ settings.roles.length }} 个</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny is-ghost" @click="fillCurrentCharacter">取当前角色名</button>
    </div>
    <div class="vv-row">
      <input v-model="newName" class="vv-input" placeholder="角色名（和正文里说话的名字一致）" @keydown.enter="addRole" />
      <button class="vv-btn is-primary" @click="addRole">添加</button>
    </div>
    <p class="vv-hint">试听台词：<input v-model="testText" class="vv-input" style="margin-top: 6px" /></p>
  </div>

  <div v-if="!settings.roles.length" class="vv-empty">
    还没有绑定任何角色。<br />先在上面加一个角色，再给它选音色。
  </div>

  <div v-for="role in settings.roles" :key="role.id" class="vv-card">
    <div class="vv-card-head">
      <span class="vv-card-title">{{ role.name }}</span>
      <span class="vv-card-sub">{{ role.voice || '未选音色' }}</span>
      <span class="vv-spacer" />
      <button class="vv-btn is-tiny" :disabled="busy[role.id] === 'preview'" @click="preview(role)">
        {{ busy[role.id] === 'preview' ? '生成中…' : '试听' }}
      </button>
      <button class="vv-btn is-tiny" :disabled="busy[role.id] === 'gen'" @click="generateOnce(role)">
        {{ busy[role.id] === 'gen' ? '生成中…' : '生成并缓存' }}
      </button>
      <button class="vv-btn is-tiny is-ghost is-danger" @click="removeRole(role.id)">删除</button>
    </div>

    <p v-if="statusOf(role.name)" class="vv-err">{{ statusOf(role.name) }}</p>

    <div class="vv-field">
      <label>引擎</label>
      <select class="vv-select" :value="role.engine" @change="patchRole(role.id, { engine: ($event.target as HTMLSelectElement).value, voice: '' })">
        <option v-for="def in engines" :key="def.id" :value="def.id">{{ def.name }}</option>
      </select>
    </div>

    <div class="vv-field">
      <label>模型</label>
      <select class="vv-select" :value="role.model" @change="patchRole(role.id, { model: ($event.target as HTMLSelectElement).value })">
        <option value="">跟随引擎设置</option>
        <option v-for="model in getEngine(role.engine)?.models || []" :key="model" :value="model">{{ model }}</option>
      </select>
    </div>

    <div class="vv-field">
      <label>音色</label>
      <div style="display: flex; gap: 8px">
        <input class="vv-input" :value="role.voice" placeholder="音色 ID" @change="patchRole(role.id, { voice: ($event.target as HTMLInputElement).value.trim() })" />
        <button class="vv-btn is-tiny" :disabled="busy[role.id] === 'voices'" @click="loadVoices(role.id, role.engine)">
          {{ busy[role.id] === 'voices' ? '读取中…' : '选音色' }}
        </button>
      </div>
    </div>

    <div v-if="picking[role.id]" class="vv-card" style="background: var(--vv-recessed)">
      <div class="vv-row">
        <input v-model="query[role.id]" class="vv-input" placeholder="搜索音色" @keydown.enter="loadVoices(role.id, role.engine)" />
        <button class="vv-btn is-tiny" @click="loadVoices(role.id, role.engine)">搜索</button>
        <button class="vv-btn is-tiny is-ghost" @click="picking[role.id] = false">收起</button>
      </div>
      <div v-for="voice in voices[role.id] || []" :key="voice.id" class="vv-row">
        <span class="vv-row-main vv-ellipsis" :title="voice.info || voice.name">
          <b style="font-size: 12.5px">{{ voice.name }}</b>
          <span class="vv-hint" v-if="voice.info"> · {{ voice.info }}</span>
        </span>
        <button class="vv-btn is-tiny" @click="pickVoice(role.id, voice.id)">用这个</button>
      </div>
      <p v-if="!(voices[role.id] || []).length" class="vv-hint">还没有读到音色。</p>
    </div>

    <div class="vv-field">
      <label>语言</label>
      <input class="vv-input" :value="role.language" placeholder="zh / ja / en，也可以写 yue（粤语）" @change="patchRole(role.id, { language: ($event.target as HTMLInputElement).value.trim() || 'zh' })" />
    </div>

    <div class="vv-field">
      <label>音量 {{ Math.round(role.volume * 100) }}%</label>
      <input type="range" min="0.2" max="2" step="0.05" :value="role.volume" @input="patchRole(role.id, { volume: Number(($event.target as HTMLInputElement).value) })" />
    </div>
  </div>

  <div v-if="app.playing" class="vv-row">
    <span class="vv-busy"><i class="vv-dot" />正在试听</span>
    <span class="vv-spacer" />
    <button class="vv-btn is-tiny is-ghost" @click="stopAudio">停止播放</button>
  </div>
</template>
