import { BUILD, VERSION } from './build';
import { getSettings, updateSettings, type Settings } from './settings';
import { compileFormat } from './protocol';
import { peekKey } from './tts';
import { idbAll, idbClear, idbPut, STORE_AUDIO, STORE_SOUNDS, STORE_VOICES } from './idb';
import { hostStorage } from './env';
import { loadBlocks, loadPickPrompt, saveBlocks, savePickPrompt, type PromptBlock } from './prompts';
import { loadRules, saveRules, type RuleId } from './promptRules';
import type { CacheRow } from './cache';
import type { FavoriteVoice } from './voices';
import type { SoundRow } from './sounds';
import { downloadBlob, makeZip, readZip, type ZipEntry } from './zip';

/**
 * 全量备份 / 迁移（WORK.md §6.12 的「数据」）。
 *
 * 一个 `.zip` 里装下**所有**本地数据，换设备（比如从旧 iPhone 换过来）只要导出 → 导入：
 * ```
 * voice-backup.json    设置 / 角色 / 提示词块 / 朗读规则（纯 JSON）
 * audio/index.json     音频缓存索引（key / at / meta / favorite / 文件名）
 * audio/<key>.bin      音频字节
 * sounds/index.json    音效索引（名字 / 分类 / 轻重 / 来源 / 时长 / 文件名）
 * sounds/<id>.<ext>    音效字节
 * voices.json          音色收藏（音色库表）
 * ```
 * 只用 store 模式（不压缩）：iPhone Safari 上省内存，读回来也不需要解压库。
 */

const KIND = 'st-voice-backup';
const MANIFEST = 'voice-backup.json';

interface Manifest {
  kind: string;
  version: string;
  build: string;
  at: number;
  settings: Settings;
  prompts: PromptBlock[];
  pickPrompt?: string;
  ignoredMissingSounds?: string[];
  rules: Record<string, string>;
  counts: { audio: number; sounds: number; voices: number };
}

const encoder = new TextEncoder();

function json(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function extOf(mime: string): string {
  if (/wav/i.test(mime)) return 'wav';
  if (/ogg|opus/i.test(mime)) return 'ogg';
  if (/aac|mp4|m4a/i.test(mime)) return 'm4a';
  if (/flac/i.test(mime)) return 'flac';
  return 'mp3';
}

/** 打包全部数据 → 一个 zip 的 Blob */
export async function exportAll(): Promise<{ blob: Blob; counts: Manifest['counts'] }> {
  const audio = await idbAll<CacheRow>(STORE_AUDIO).catch(() => [] as CacheRow[]);
  const sounds = await idbAll<SoundRow>(STORE_SOUNDS).catch(() => [] as SoundRow[]);
  const voices = await idbAll<FavoriteVoice>(STORE_VOICES).catch(() => [] as FavoriteVoice[]);

  const entries: ZipEntry[] = [];
  const audioIndex: Array<Record<string, unknown>> = [];
  for (const row of audio) {
    if (!row?.blob || !row.key) continue;
    const file = `audio/${row.key}.bin`;
    entries.push({ name: file, data: new Uint8Array(await row.blob.arrayBuffer()) });
    audioIndex.push({ key: row.key, at: row.at || Date.now(), meta: row.meta || {}, favorite: row.favorite === true, mime: row.blob.type || 'audio/mpeg', file });
  }

  const soundsIndex: Array<Record<string, unknown>> = [];
  const voicesWithAudio: FavoriteVoice[] = [];
  for (const row of sounds) {
    if (!row?.id) continue;
    const { blob: _blob, ...rest } = row;
    void _blob;
    if (row.blob && row.blob.size > 0) {
      const file = `sounds/${row.id}.${extOf(row.blob.type || row.mime || '')}`;
      entries.push({ name: file, data: new Uint8Array(await row.blob.arrayBuffer()) });
      soundsIndex.push({ ...rest, mime: row.blob.type || row.mime || 'audio/mpeg', file });
    } else if (row.remoteFile) {
      soundsIndex.push({ ...rest, mime: row.mime || 'audio/mpeg', file: '' });
    }
  }
  for (const voice of voices) {
    if (voice.refAudio) {
      const file = `voices/${voice.id}.ref`;
      entries.push({ name: file, data: new Uint8Array(await voice.refAudio.arrayBuffer()) });
      const { refAudio: _ref, ...rest } = voice;
      void _ref;
      voicesWithAudio.push({
        ...rest,
        refAudioName: rest.refAudioName || `${voice.id}.ref`,
        refAudioMime: voice.refAudio.type || 'audio/mpeg',
      } as FavoriteVoice);
      entries.push({ name: `voices/${voice.id}.name`, data: encoder.encode(`${rest.refAudioName || ''}`) });
    } else {
      voicesWithAudio.push(voice);
    }
  }

  let ignoredMissingSounds: string[] = [];
  try {
    const raw = hostStorage().getItem('st-voice:sfx-ignored:v1');
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) ignoredMissingSounds = parsed.map(String).filter(Boolean);
  } catch {
    /* ignore */
  }

  const manifest: Manifest = {
    kind: KIND,
    version: VERSION,
    build: BUILD,
    at: Date.now(),
    settings: getSettings(),
    prompts: loadBlocks(),
    pickPrompt: loadPickPrompt(),
    ignoredMissingSounds,
    rules: loadRules() as unknown as Record<string, string>,
    counts: { audio: audioIndex.length, sounds: soundsIndex.length, voices: voices.length },
  };

  entries.push({ name: MANIFEST, data: json(manifest) });
  entries.push({ name: 'audio/index.json', data: json(audioIndex) });
  entries.push({ name: 'sounds/index.json', data: json(soundsIndex) });
  entries.push({ name: 'voices.json', data: json(voicesWithAudio) });

  return { blob: makeZip(entries), counts: manifest.counts };
}

/** 导出并触发下载 */
export async function downloadBackup(): Promise<Manifest['counts']> {
  const { blob, counts } = await exportAll();
  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlob(blob, `voice-backup-${stamp}.zip`);
  return counts;
}

export interface ImportResult {
  audio: number;
  sounds: number;
  voices: number;
  version: string;
}

/**
 * 读回一个备份包并写进本地。`merge = true` 时只补缺的，不覆盖同名/同 key 的现有数据。
 * 音频缓存会按 key 去重；音效按 id 去重；音色按 id 去重。
 */
export async function importAll(file: Blob, options: { merge?: boolean } = {}): Promise<ImportResult> {
  const files = await readZip(file);
  const manifestBytes = files.get(MANIFEST);
  if (!manifestBytes) throw new Error('这不是 voice 的备份包（缺少 voice-backup.json）');
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as Manifest;
  if (manifest.kind !== KIND) throw new Error('备份包的标记不对，可能不是 voice 导出的');

  if (manifest.settings) {
    // 密钥 / 角色 / 引擎参数都在里面：直接整份写回（normalize 会补缺字段）
    updateSettings(manifest.settings);
  }
  if (Array.isArray(manifest.prompts) && manifest.prompts.length) saveBlocks(manifest.prompts);
  if (typeof manifest.pickPrompt === 'string' && manifest.pickPrompt.trim()) savePickPrompt(manifest.pickPrompt);
  if (Array.isArray(manifest.ignoredMissingSounds)) {
    try {
      hostStorage().setItem('st-voice:sfx-ignored:v1', JSON.stringify(manifest.ignoredMissingSounds));
    } catch {
      /* ignore */
    }
  }
  if (manifest.rules && typeof manifest.rules === 'object') saveRules(manifest.rules as unknown as Record<RuleId, string>);

  let audio = 0;
  const audioIndex = files.get('audio/index.json');
  if (audioIndex) {
    const rows = JSON.parse(new TextDecoder().decode(audioIndex)) as Array<Record<string, any>>;
    const existing = options.merge ? new Set((await idbAll<CacheRow>(STORE_AUDIO).catch(() => [])).map((row) => row.key)) : null;
    for (const row of rows) {
      const key = String(row.key || '');
      const bytes = files.get(String(row.file || ''));
      if (!key || !bytes) continue;
      if (existing?.has(key)) continue;
      await idbPut<CacheRow>(STORE_AUDIO, {
        key,
        blob: new Blob([bytes as unknown as BlobPart], { type: String(row.mime || 'audio/mpeg') }),
        meta: row.meta || { engine: '', model: '', voice: '', text: '' },
        at: Number(row.at) || Date.now(),
        size: bytes.length,
        favorite: row.favorite === true,
      });
      audio++;
    }
  }

  let sounds = 0;
  const soundsIndex = files.get('sounds/index.json');
  if (soundsIndex) {
    const rows = JSON.parse(new TextDecoder().decode(soundsIndex)) as Array<Record<string, any>>;
    const existing = options.merge ? new Set((await idbAll<SoundRow>(STORE_SOUNDS).catch(() => [])).map((row) => row.id)) : null;
    for (const row of rows) {
      const id = String(row.id || '');
      const bytes = row.file ? files.get(String(row.file)) : undefined;
      if (!id || (!bytes && !row.remoteFile)) continue;
      if (existing?.has(id)) continue;
      const { file: _file, ...rest } = row;
      void _file;
      await idbPut<SoundRow>(STORE_SOUNDS, {
        ...(rest as unknown as SoundRow),
        ...(bytes
          ? {
              blob: new Blob([bytes as unknown as BlobPart], { type: String(row.mime || 'audio/mpeg') }),
              size: bytes.length,
            }
          : {}),
      });
      sounds++;
    }
  }

  let voices = 0;
  const voicesBytes = files.get('voices.json');
  if (voicesBytes) {
    const rows = JSON.parse(new TextDecoder().decode(voicesBytes)) as Array<Record<string, any>>;
    const existing = options.merge ? new Set((await idbAll<FavoriteVoice>(STORE_VOICES).catch(() => [])).map((row) => row.id)) : null;
    for (const row of rows) {
      const id = String(row.id || '');
      if (!id) continue;
      if (existing?.has(id)) continue;
      const ref = row.refAudioName ? files.get(`voices/${id}.ref`) : undefined;
      const refMime = String(row.refAudioMime || 'audio/mpeg');
      const { refAudioMime: _mime, ...cleanRow } = row;
      void _mime;
      await idbPut<FavoriteVoice>(STORE_VOICES, {
        ...(cleanRow as unknown as FavoriteVoice),
        ...(ref ? { refAudio: new Blob([ref as unknown as BlobPart], { type: refMime }) } : {}),
      });
      voices++;
    }
  }

  return { audio, sounds, voices, version: String(manifest.version || '') };
}

/** 把本地数据全清掉（音频缓存 / 音效库 / 音色库；设置不动） */
export async function wipeLocal(): Promise<void> {
  await idbClear(STORE_AUDIO).catch(() => undefined);
  await idbClear(STORE_SOUNDS).catch(() => undefined);
  await idbClear(STORE_VOICES).catch(() => undefined);
}

/* ── 从小手机（ST-iPhonie）的备份搬过来 ───────────────────────────────
   小手机导出的是一份 `.json`：`{app:'ST-iPhonie', kind:'backup', data:{settings, sounds, favorites, keys, …}}`，
   二进制写成 `{"$blob":{type,data:<base64>}}`。字段名和我们的不完全一样，
   这里做一张**宽容映射表**：两边的键都认，遇到认不出的就跳过并在结果里报数。 */

interface IPhoneBackup {
  app?: string;
  kind?: string;
  version?: string;
  data?: Record<string, any>;
}

export interface IPhoneImportResult {
  roles: number;
  sounds: number;
  voices: number;
  /** 收藏的语音（搬成我们的音频缓存） */
  audio: number;
  keys: number;
  settings: boolean;
  note: string;
}

const createId = (): string => Math.random().toString(36).slice(2, 10);

/** 把 `{"$blob":{type,data}}` 还原成 Blob（其它东西原样返回） */
function reviveBlobs(value: any): any {
  if (Array.isArray(value)) return value.map(reviveBlobs);
  if (!value || typeof value !== 'object') return value;
  if (value.$blob && typeof value.$blob === 'object' && typeof value.$blob.data === 'string') {
    try {
      const binary = atob(value.$blob.data);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
      return new Blob([bytes as unknown as BlobPart], { type: String(value.$blob.type || 'audio/mpeg') });
    } catch {
      return null;
    }
  }
  const out: Record<string, any> = {};
  for (const [key, item] of Object.entries(value)) out[key] = reviveBlobs(item);
  return out;
}

/** 小手机的引擎 id → 我们的引擎 id */
function mapEngine(raw: unknown): string {
  const id = String(raw || '').trim();
  if (['fish', 'minimax', 'elevenlabs', 'mimo', 'doubao'].includes(id)) return id;
  if (id === 'mini') return 'minimax';
  if (id === 'eleven') return 'elevenlabs';
  return id.startsWith('ch_') || id.startsWith('custom') ? '' : 'fish';
}

function pickBlob(row: any): Blob | null {
  for (const key of ['blob', 'audio', 'file', 'data']) {
    const value = row?.[key];
    if (value instanceof Blob) return value;
  }
  return null;
}

/**
 * 导入小手机导出的 `.json` 备份：角色（routes）、音色（favorites）、音效（sounds）、
 * 以及能对上的设置项（短标签、默认语言、音量、正文配音开关）。
 * 密钥如果在备份里是加密的（`{sealed:…}`）就跳过，让用户重新填。
 */
export async function importIPhonie(file: Blob): Promise<IPhoneImportResult> {
  const text = await file.text();
  let parsed: IPhoneBackup;
  try {
    parsed = JSON.parse(text) as IPhoneBackup;
  } catch {
    throw new Error('这个文件不是 JSON：小手机的备份应该是 .json');
  }
  if (String(parsed?.app || '') !== 'ST-iPhonie' || parsed?.kind !== 'backup') {
    throw new Error('这不是小手机（ST-iPhonie）的备份文件');
  }
  const data = (parsed.data || {}) as Record<string, any>;
  const settings = (data.settings || {}) as Record<string, any>;
  const result: IPhoneImportResult = { roles: 0, sounds: 0, voices: 0, audio: 0, keys: 0, settings: false, note: '' };

  // 1) 设置（只搬能对上的）
  const general = (settings.general || {}) as Record<string, any>;
  const soundSettings = (settings.sounds || {}) as Record<string, any>;
  const currentGeneral = { ...getSettings().general };
  const patch: Record<string, unknown> = { ...currentGeneral };
  if (typeof general.shortTags === 'boolean') patch.shortTags = general.shortTags;
  if (typeof general.defaultLanguage === 'string' && general.defaultLanguage) patch.defaultLanguage = general.defaultLanguage;
  if (typeof general.voiceEnabled === 'boolean') patch.storyVoice = general.voiceEnabled;
  if (typeof general.stripVoice === 'boolean') patch.stripVoice = general.stripVoice;
  if (typeof general.voiceExample === 'boolean') patch.voiceExample = general.voiceExample;
  if (typeof general.cacheEnabled === 'boolean') patch.cacheEnabled = general.cacheEnabled;
  const rawSfxVol = soundSettings.sfxVolume ?? general.sfxVolume;
  const rawAmbVol = soundSettings.ambienceVolume ?? general.ambienceVolume;
  if (rawSfxVol !== undefined && Number.isFinite(Number(rawSfxVol))) patch.sfxVolume = Math.min(1, Math.max(0, Number(rawSfxVol)));
  if (rawAmbVol !== undefined && Number.isFinite(Number(rawAmbVol))) patch.ambienceVolume = Math.min(1, Math.max(0, Number(rawAmbVol)));
  const preset = Array.isArray(settings.presets) ? settings.presets.find((item: any) => item?.format) : null;
  if (preset?.format) {
    const check = compileFormat(String(preset.format));
    if (check.ok) patch.dialogueFormat = check.format;
  }
  updateSettings({ general: patch as any });
  result.settings = true;

  // 2) 角色（routes）→ 我们的角色绑定
  const routes = Array.isArray(settings.routes) ? settings.routes : [];
  if (routes.length) {
    const rows = [...getSettings().roles];
    for (const route of routes) {
      const name = String(route?.name || '').trim();
      if (!name) continue;
      const engine = mapEngine(route?.engine);
      if (!engine) continue;
      if (rows.some((row) => row.name === name && row.scope === 'global')) continue;
      const rawAliases = route?.aliases ?? route?.alias;
      const bindingSpeed = route?.bindings?.[route?.engine]?.speed ?? route?.speed;
      rows.push({
        id: `role_ip_${Math.random().toString(36).slice(2, 8)}`,
        name,
        alias: Array.isArray(rawAliases) ? rawAliases.join('、') : String(rawAliases || ''),
        scope: 'global',
        cardId: '',
        chatId: '',
        engine,
        model: String(route?.model || ''),
        voice: String(route?.voice || ''),
        language: String(route?.language || currentGeneral.defaultLanguage || 'zh'),
        volume: Number(route?.volume) > 0 ? Math.min(2, Number(route.volume)) : 1,
        speed: Number(bindingSpeed) > 0 ? Math.min(2, Number(bindingSpeed)) : 1,
        testLine: String(route?.testLine || ''),
        testEmotion: '',
        useTestLine: false,
      });
      result.roles += 1;
    }
    updateSettings({ roles: rows });
  }

  // 3) 收藏的语音（小手机的 favorites 是**音频**，不是音色池）→ 我们的音频缓存
  //    每行带 role/text/engine/model/voice，用 peekKey() 按**我们**的规则重算 key，
  //    对得上就能直接播、不再花钱；对不上也留在音频页里能播。
  const favorites = Array.isArray(data.favorites) ? data.favorites : [];
  for (const raw of favorites) {
    const row = reviveBlobs(raw) as Record<string, any>;
    const blob = pickBlob(row);
    const engine = mapEngine(row?.engine);
    const text = String(row?.text || '').trim();
    if (!blob || !engine || !text) continue;
    const voice = String(row?.voice || '').trim();
    const model = String(row?.model || '');
    let key = '';
    try {
      key =
        (await peekKey({
          engine,
          model,
          voice,
          text,
          emotion: '',
          language: String(general.defaultLanguage || 'zh'),
        })) || '';
    } catch {
      key = '';
    }
    if (!key) key = `ip_${String(row?.id || createId())}`;
    await idbPut<CacheRow>(STORE_AUDIO, {
      key,
      blob,
      meta: {
        engine,
        model,
        voice,
        text,
        emotion: '',
        legacyKey: String(row?.requestKey || row?.id || ''),
      },
      at: Number(row?.createdAt) || Date.now(),
      size: blob.size,
      favorite: true,
    });
    result.audio += 1;
  }

  // 4) 参考音频（settings 部分的 references store）→ 我们的音色收藏（带参考音频）
  const references = Array.isArray(data.references) ? data.references : [];
  for (const raw of references) {
    const row = reviveBlobs(raw) as Record<string, any>;
    const blob = pickBlob(row);
    const id = String(row?.id || '').trim();
    if (!blob || !id) continue;
    await idbPut<FavoriteVoice>(STORE_VOICES, {
      id: `ref_${id}`,
      engine: 'fish',
      voice: id,
      source: 'reference',
      name: String(row?.name || id),
      note: String(row?.text || row?.note || '参考音频'),
      tags: [],
      lang: '',
      exclusiveTo: '',
      refAudioName: String(row?.name || `${id}.wav`),
      refAudio: blob,
      at: Date.now(),
    });
    result.voices += 1;
  }

  // 5) 音效（sounds）→ 我们的音效库
  const sounds = Array.isArray(data.sounds) ? data.sounds : [];
  for (const raw of sounds) {
    const row = reviveBlobs(raw) as Record<string, any>;
    const blob = pickBlob(row);
    const name = String(row?.name || '').trim();
    if (!name || !blob) continue;
    const type = String(row?.type || row?.kind || 'sfx');
    const kind = /ambience/.test(type) ? 'ambience' : 'sfx';
    const rawLayer = String(row?.layer || '');
    const layer = kind === 'ambience' ? (rawLayer === 'dot' || /dot/.test(type) ? 'dot' : 'bed') : '';
    const strength = /重/.test(String(row?.strength || '')) ? '重' : /轻/.test(String(row?.strength || '')) ? '轻' : '';
    await idbPut<SoundRow>(STORE_SOUNDS, {
      id: `snd_ip_${Math.random().toString(36).slice(2, 10)}`,
      name,
      group: String(row?.group || ''),
      kind,
      layer,
      strength,
      mime: blob.type || 'audio/mpeg',
      size: blob.size,
      seconds: Number(row?.seconds) || 0,
      source: /eleven/i.test(String(row?.source || '')) ? 'eleven' : '',
      describe: String(row?.describe || ''),
      at: Number(row?.at) || Date.now(),
      blob,
    });
    result.sounds += 1;
  }

  // 5) 密钥（小手机可以加密导出；加密的就跳过）
  const keys = data.keys;
  if (Array.isArray(keys) && keys.length) {
    const connections: Record<string, any> = { ...getSettings().connections };
    for (const item of keys) {
      const engine = mapEngine(item?.engine);
      const key = String(item?.key || item?.value || '').trim();
      if (!engine || !key) continue;
      const conn = connections[engine] || { keys: [] };
      const list = Array.isArray(conn.keys) ? [...conn.keys] : [];
      if (!list.includes(key)) list.push(key);
      connections[engine] = { ...conn, keys: list };
      result.keys += 1;
    }
    updateSettings({ connections });
  } else if (keys && typeof keys === 'object') {
    result.note = '这次备份里的密钥是加密的（小手机的「加密密钥」选项），需要在新设备上重新填一次；其它内容都搬过来了。';
  }

  if (!result.note) {
    const bits = [
      result.roles ? `${result.roles} 个角色音色` : '',
      result.audio ? `${result.audio} 条收藏的语音` : '',
      result.sounds ? `${result.sounds} 个音效` : '',
      result.voices ? `${result.voices} 段参考音频` : '',
      result.keys ? `${result.keys} 把密钥` : '',
    ].filter(Boolean);
    result.note = bits.length
      ? `搬过来了：${bits.join(' · ')}。收藏的语音按我们自己的规则重算过缓存 key：同一句、同一音色、同样的设置就能直接播、不再花钱；对不上的也留在音频页里，能听。`
      : '这份备份里没找到能搬的东西：确认导出时勾选了「设置、预设和角色音色」「收藏的语音」「音效」。';
  }
  return result;
}
