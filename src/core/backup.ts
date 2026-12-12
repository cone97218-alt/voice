import { BUILD, VERSION } from './build';
import { getSettings, updateSettings, type Settings } from './settings';
import { idbAll, idbClear, idbPut, STORE_AUDIO, STORE_SOUNDS, STORE_VOICES } from './idb';
import { loadBlocks, saveBlocks, type PromptBlock } from './prompts';
import { loadRules, saveRules, type RuleId } from './promptRules';
import type { CacheRow } from './cache';
import type { FavoriteVoice } from './voices';
import type { SoundRow } from './sounds';
import { downloadBlob, makeZip, type ZipEntry } from './zip';
import { readZip } from './zipread';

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
    if (!row?.id || !row.blob) continue;
    const file = `sounds/${row.id}.${extOf(row.blob.type || row.mime || '')}`;
    entries.push({ name: file, data: new Uint8Array(await row.blob.arrayBuffer()) });
    const { blob: _blob, ...rest } = row;
    void _blob;
    soundsIndex.push({ ...rest, mime: row.blob.type || row.mime || 'audio/mpeg', file });
  }
  for (const voice of voices) {
    if (voice.refAudio) {
      const file = `voices/${voice.id}.ref`;
      entries.push({ name: file, data: new Uint8Array(await voice.refAudio.arrayBuffer()) });
      const { refAudio: _ref, ...rest } = voice;
      void _ref;
      voicesWithAudio.push({ ...rest, refAudioName: rest.refAudioName || `${voice.id}.ref` } as FavoriteVoice);
      entries.push({ name: `voices/${voice.id}.name`, data: encoder.encode(`${rest.refAudioName || ''}`) });
    } else {
      voicesWithAudio.push(voice);
    }
  }

  const manifest: Manifest = {
    kind: KIND,
    version: VERSION,
    build: BUILD,
    at: Date.now(),
    settings: getSettings(),
    prompts: loadBlocks(),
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
      const bytes = files.get(String(row.file || ''));
      if (!id || !bytes) continue;
      if (existing?.has(id)) continue;
      const { file: _file, ...rest } = row;
      void _file;
      await idbPut<SoundRow>(STORE_SOUNDS, {
        ...(rest as unknown as SoundRow),
        blob: new Blob([bytes as unknown as BlobPart], { type: String(row.mime || 'audio/mpeg') }),
        size: bytes.length,
      });
      sounds++;
    }
  }

  let voices = 0;
  const voicesBytes = files.get('voices.json');
  if (voicesBytes) {
    const rows = JSON.parse(new TextDecoder().decode(voicesBytes)) as Array<Record<string, any>>;
    for (const row of rows) {
      const id = String(row.id || '');
      if (!id) continue;
      const ref = row.refAudioName ? files.get(`voices/${id}.ref`) : undefined;
      await idbPut<FavoriteVoice>(STORE_VOICES, {
        ...(row as unknown as FavoriteVoice),
        ...(ref ? { refAudio: new Blob([ref as unknown as BlobPart], { type: 'audio/mpeg' }) } : {}),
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
