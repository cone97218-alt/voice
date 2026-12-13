import { cacheFindByText, cacheGet, cacheHas, cachePut } from './cache';
import { toBlob } from './audio';
import { HttpError, httpReason, request } from './http';
import { hashKey, hashParts } from './hash';
import { ledgerVoice } from './ledger';
import { markUsed } from './used';
import { maskKey } from './keys';
import { queue } from './queue';
import { currentCardId, currentChatId } from './env';
import { applyVoiceEffect, voiceEffect, type VoiceEffect } from './voiceFx';
import { getSettings, resolveRole, updateConnection, type RoleBinding, type RoleRoute } from './settings';
import { requireEngine } from '../engines/registry';
import type { BuiltRequest, EngineDef, SynthRequest } from '../engines/types';

/**
 * 合成流水线：**这一层是唯一需要懂"怎么拿到音频"的地方**。
 *
 *   解析角色 → 选引擎 → 拼请求 → 查缓存 → 排队 → 发请求（密钥轮换）→ 解码 → 存缓存 → 记账
 *
 * 上层（相册留声、正文配音、第三方脚本）只调 synthesize()，拿一个 Blob 就走。
 * 试听走 audition()：不写账本、不落缓存、不排队 —— 换音色试来试去不该污染缓存。
 */

export interface SynthOptions {
  /** 角色名：按设置里的绑定找音色；找不到就必须直接给 engine + voice */
  role?: string;
  text: string;
  emotion?: string;
  engine?: string;
  model?: string;
  voice?: string;
  language?: string;
  /** 临时覆盖这一句的语速 / 音量（角色页试听用，不写进设置） */
  speed?: number;
  volume?: number;
  /** 越大越先做：用户点的 10，提前生成 5，后台预读 1 */
  priority?: number;
  /** 可选独立作用域（如相册留声的 workId），供跨音色缓存复用严格隔离 */
  scopeId?: string;
  signal?: AbortSignal;
}

export interface SynthResult {
  blob: Blob;
  engine: string;
  model: string;
  voice: string;
  fromCache: boolean;
  /** 缓存 key，界面"音频库"里用它定位 */
  key: string;
}

export interface VoiceStatus {
  ready: boolean;
  /** 不能用的原因（说人话） */
  missing: string;
  role: string;
  engine: string;
}

export function findRole(role: string): RoleRoute | null {
  // 作用域解析（WORK.md §6.6.3）：聊天 > 角色 > 全局，同名不再串
  return resolveRole(role, { cardId: currentCardId(), chatId: currentChatId() });
}

/**
 * 把这个人的语速 / 音量折到连接配置的 params 上，再交给引擎去 build。
 * 引擎自己的 params 是"这台引擎的默认"，角色上的值是"这个人的覆盖"。
 * 参数参与缓存签名，所以改了语速不会听到旧音频。
 */
function tuningOf(
  engineId: string,
  conn: Record<string, any> | undefined,
  route: RoleBinding | null,
  options: SynthOptions,
): Record<string, any> {
  if (!conn) return conn as any;
  const params = { ...(conn.params || {}) };
  // 只把**引擎真的认**的语速折进参数；音量是播放端增益（和小手机一致），
  // 折进参数会让"调音量"变成"重新计费生成一遍"。
  const speed = Number(options.speed ?? route?.speed ?? 1);
  if (Number.isFinite(speed) && speed > 0 && speed !== 1 && 'speed' in params) {
    const clamped = Math.min(2, Math.max(0.5, speed));
    // 豆包的 speed 对应 speech_rate（-50 ~ 100 整数，0 为正常倍速）
    params.speed = engineId === 'doubao' ? Math.round((clamped - 1) * 100) : clamped;
  }
  return { ...conn, params };
}

export function voiceStatus(role: string): VoiceStatus {
  const route = findRole(role);
  const engineId = route?.engine || '';
  if (!route) return { ready: false, missing: '还没有给这个角色绑定音色', role, engine: engineId };
  if (!route.voice) return { ready: false, missing: '这个角色还没有选音色', role, engine: engineId };
  const conn = getSettings().connections[route.engine];
  if (!conn) return { ready: false, missing: `引擎 ${route.engine} 没有配置`, role, engine: engineId };
  try {
    const def = requireEngine(route.engine);
    const error = def.validate?.(conn) || '';
    if (error) return { ready: false, missing: error, role, engine: engineId };
  } catch (error) {
    return { ready: false, missing: error instanceof Error ? error.message : String(error), role, engine: engineId };
  }
  return { ready: true, missing: '', role, engine: engineId };
}

/* ── 密钥池 ──────────────────────────────────────────────────────────── */

/** 被拒绝的密钥：key → 到期时间。过期后自动重新参与轮换（429 多半是暂时限流）。 */
const refused = new Map<string, Map<string, number>>();
const REFUSE_MS = 10 * 60 * 1000;

function refusedOf(engine: string): Map<string, number> {
  let set = refused.get(engine);
  if (!set) {
    set = new Map();
    refused.set(engine, set);
  }
  return set;
}

function isRefused(engine: string, key: string): boolean {
  const until = refusedOf(engine).get(key);
  if (!until) return false;
  if (until <= Date.now()) {
    refusedOf(engine).delete(key);
    return false;
  }
  return true;
}

function keysOf(conn: Record<string, any> | undefined): string[] {
  return Array.isArray(conn?.keys) ? conn.keys.map(String).filter(Boolean) : [];
}

/** 这次请求要用的密钥顺序：从"正在用"那个开始，跳过被拒的，转一圈。 */
function keyOrder(engine: string, conn: Record<string, any> | undefined): string[] {
  const keys = keysOf(conn);
  if (!keys.length) return [''];
  const start = Math.min(Math.max(0, Number(conn?.current) || 0), keys.length - 1);
  const ordered = [...keys.slice(start), ...keys.slice(0, start)];
  const available = ordered.filter((key) => !isRefused(engine, key));
  if (available.length) return available;
  // 全都被拒过：清掉本轮冷却再从头试一次，避免返回空列表导致丢失真实报错且 10 分钟无法重试
  refusedOf(engine).clear();
  return ordered;
}

function markRefused(engine: string, key: string): void {
  if (!key) return;
  refusedOf(engine).set(key, Date.now() + REFUSE_MS);
}

/** 401/402/403/429 才换密钥；500 类不换（服务自己的问题，换密钥也没用）。 */
const KEY_SWITCH = new Set([401, 402, 403, 429]);

/* ── 缓存签名 ────────────────────────────────────────────────────────── */

/**
 * 连接配置里"会影响声音"的部分：参与缓存 key。
 * 密钥 / 当前密钥 / 中转地址 / GroupId 不参与 —— 换密钥、换中转、换账号不应该让整库音频重新计费。
 */
function soundOf(conn: Record<string, any>): Record<string, unknown> {
  const { keys: _k, current: _c, relay: _r, groupId: _g, model: _m, params, ...rest } = conn;
  void _k;
  void _c;
  void _r;
  void _g;
  void _m;
  if (params && typeof params === 'object') {
    const { url: _u, appid: _a, voices: _v, ...soundParams } = params as Record<string, unknown>;
    void _u;
    void _a;
    void _v;
    return { ...rest, params: soundParams };
  }
  return rest;
}

/**
 * 缓存签名。和声音有关的东西都要进来，否则"改了设置还放旧音频"：
 * - `language` 必须进（换台词语言还播旧音频是 MiniMax / ElevenLabs 最明显的坑）；
 * - `effect` 必须进：同一句「电话·开心」和「开心」是两段不同的音频（前者做了窄带）；
 * - 语速等**真正会进请求**的参数由 `params` 带进来；
 * - 音量不在里面：它是播放端增益，不是引擎参数。
 * 密钥 / 当前密钥 / 中转地址不进：换账号、换中转不该让整库音频重新计费。
 */
async function cacheKeyOf(
  engineId: string,
  model: string,
  voice: string,
  language: string,
  emotion: string,
  effect: VoiceEffect,
  text: string,
  built: BuiltRequest,
  conn: Record<string, any>,
): Promise<string> {
  return hashKey(
    hashParts({
      engine: engineId,
      model,
      voice,
      language,
      emotion,
      effect,
      text,
      format: built.format,
      sampleRate: built.sampleRate,
      // 语速、温度等所有生成参数都在里面：改了任何一项都该重新生成
      extras: { params: soundOf(conn) },
    }),
  );
}

function reasonOf(def: EngineDef<any>, error: unknown, keys: string[]): string {
  if (error instanceof DOMException) return error.name === 'TimeoutError' ? '请求超时，请稍后再试' : '已取消';
  if (error instanceof HttpError) return `${def.name}：${httpReason(error.status)}${error.body ? `（${maskKey(error.body.slice(0, 200), keys)}）` : ''}`;
  return error instanceof Error ? error.message : String(error || '生成失败');
}

/* ── 字段自愈（照小手机 providers.js 的 refused 集合） ───────────────────
   有的模型不认某个参数（典型：ElevenLabs v4 收到 `voice_settings.style`、
   v3 收到 `similarity_boost`、multilingual_v2 收到 `language_code`），
   服务会回 400「Providing X is not supported with the 'M' model」。
   这里去掉那一项、同一把钥匙重发一次，并按「引擎:模型」记住，
   下一句直接不发。**不写进设置**：用户界面上看到的参数值不变。 */

const healed = new Map<string, Set<string>>();

function healedOf(engineId: string, model: string): Set<string> {
  const key = `${engineId}:${model}`;
  let set = healed.get(key);
  if (!set) {
    set = new Set();
    healed.set(key, set);
  }
  return set;
}

/** 从 400 的报文里抠出"不支持的那个字段名" */
export function unsupportedField(body: string): string {
  const hit = /Providing\s+([A-Za-z0-9_.\[\]]+?)\s+is\s+not\s+supported\s+with\s+(?:the\s+)?'?([A-Za-z0-9_.-]+)'?\s*model/i.exec(
    String(body || ''),
  );
  return hit ? hit[1] : '';
}

/** 把记住的字段从请求体里删掉（`voice_settings.speed` 删子键，删空后连父键一起删） */
function withFieldsDropped(built: BuiltRequest, fields: Set<string>): BuiltRequest {
  if (!fields.size || !built.body) return built;
  let data: any;
  try {
    data = JSON.parse(built.body);
  } catch {
    return built;
  }
  if (!data || typeof data !== 'object') return built;
  let changed = false;
  for (const field of fields) {
    if (field.includes('.')) {
      const dot = field.indexOf('.');
      const root = field.slice(0, dot);
      const leaf = field.slice(dot + 1);
      const branch = data[root];
      if (branch && typeof branch === 'object' && leaf in branch) {
        delete branch[leaf];
        if (!Object.keys(branch).length) delete data[root];
        changed = true;
      }
    } else if (field in data) {
      delete data[field];
      changed = true;
    }
  }
  return changed ? { ...built, body: JSON.stringify(data) } : built;
}

/** 发一次并解码；非 2xx 抛带原文的 HttpError（自愈要用 body） */
async function sendOnce(def: EngineDef<any>, built: BuiltRequest, signal?: AbortSignal): Promise<Uint8Array> {
  const response = await request(built.url, { method: built.method, headers: built.headers, body: built.body, signal });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new HttpError(httpReason(response.status), response.status, body);
  }
  return def.decode ? def.decode(response, built) : new Uint8Array(await response.arrayBuffer());
}

/**
 * 带自愈的发请求：400 + 「Providing X …」→ 记住、删掉、重发一次。
 * 返回字节和**实际用的那个 built**（format / sampleRate 以它为准）。
 */
async function sendHealed(
  def: EngineDef<any>,
  conn: Record<string, any>,
  req: SynthRequest,
  keyValue: string | null,
  engineId: string,
  model: string,
  built0: BuiltRequest,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; built: BuiltRequest }> {
  const known = healedOf(engineId, model);
  const built = withFieldsDropped(built0, known);
  if (typeof def.send === 'function') {
    const custom = await def.send(conn, req, keyValue, built, signal);
    if (custom) return { bytes: custom, built };
  }
  try {
    return { bytes: await sendOnce(def, built, signal), built };
  } catch (error) {
    const field = error instanceof HttpError && error.status === 400 ? unsupportedField(error.body) : '';
    if (!field || ['text', 'model_id'].includes(field) || known.has(field)) throw error;
    known.add(field);
    const retry = withFieldsDropped(built, new Set([field]));
    console.warn(`[voice] ${def.name} 不认 ${field}，这次先不发（已记住，之后也不再发）`);
    return { bytes: await sendOnce(def, retry, signal), built: retry };
  }
}

export async function synthesize(options: SynthOptions): Promise<SynthResult> {
  const settings = getSettings();
  const route = options.role ? findRole(options.role) : null;
  const engineId = options.engine || route?.engine || '';
  if (!engineId) throw new Error('没有指定引擎，也没有给这个角色绑定音色');

  const def: EngineDef<any> = requireEngine(engineId);
  const rawConn = settings.connections[engineId];
  if (!rawConn) throw new Error(`引擎 ${def.name} 没有配置`);
  // 这个人的语速 / 音量盖在引擎默认参数上
  const conn = tuningOf(engineId, rawConn, route, options);

  const text = String(options.text || '').trim();
  if (!text) throw new Error('配音文本不能为空');
  if (text.length > 20000) throw new Error('这一段超过 20000 字，请按台词分段提交');

  const voice = String(options.voice || route?.voice || '').trim();
  const model = String(options.model || route?.model || conn.model || def.defaultModel).trim();
  if (!voice) throw new Error('请先选择音色');
  const language = String(options.language || route?.language || settings.general.defaultLanguage || 'zh');
  // 心声 / 电话：情绪前缀只用于播放处理，**剥掉再给引擎**（否则 S3 会把「心声·」念成说戏）
  const asked = String(options.emotion || '');
  const { effect, emotion } = voiceEffect(asked);

  const req: SynthRequest = { text, emotion, voice, model, language };
  const probe = def.build(conn, req, null);
  const key = await cacheKeyOf(engineId, model, voice, language, emotion, effect, text, probe, conn);

  const cached = await cacheGet(key);
  if (cached) {
    return { blob: cached, engine: engineId, model, voice, fromCache: true, key };
  }

  const keys = keyOrder(engineId, conn);
  const blob = await queue.submit<Blob>({
    key,
    engine: engineId,
    priority: options.priority ?? 10,
    signal: options.signal,
    run: async (signal) => {
      let lastError: unknown = null;
      for (const keyValue of keys) {
        try {
          const built0 = def.build(conn, req, keyValue || null);
          const { bytes, built } = await sendHealed(def, conn, req, keyValue || null, engineId, model, built0, signal);
          promoteKey(engineId, conn, keyValue || null);
          // 心声贴耳压低 / 电话窄带：和请求放在同一个队列任务里，同 key 合并时只处理一次
          return await applyVoiceEffect(toBlob(bytes, built.format, built.sampleRate, built.channels), effect);
        } catch (error) {
          if (error instanceof DOMException) throw error;
          lastError = error;
          // 400 已经不是"钥匙"的问题（自愈里重试过了），按原样报
          if (!(error instanceof HttpError) || !KEY_SWITCH.has(error.status)) break;
          if (keys.length > 1) markRefused(engineId, keyValue);
        }
      }
      throw new Error(reasonOf(def, lastError, keysOf(conn)));
    },
  });

  // 只在新生成时记账（缓存命中不算，否则统计会虚高）
  const decorated = def.decorate ? def.decorate(text, emotion, { ...conn, model }) : text;
  void ledgerVoice(engineId, decorated);
  // 用量页只给"真用过"的渠道显示余额（用户 2026-12-12 的要求）
  markUsed(engineId, 'voice');
  void cachePut(key, blob, {
    engine: engineId,
    model,
    voice,
    text,
    role: options.role || route?.name || '',
    cardId: currentCardId(),
    chatId: currentChatId(),
    ...(options.scopeId ? { scopeId: options.scopeId } : {}),
    emotion: asked,
  });

  return { blob, engine: engineId, model, voice, fromCache: false, key };
}

/** 试听：**走缓存**（同一句 + 同一音色 + 同一套参数不会再花一次钱），不写账本、不排队。 */
export async function audition(options: SynthOptions): Promise<Blob> {
  const engineId = options.engine || (options.role ? findRole(options.role)?.engine : '');
  if (!engineId) throw new Error('没有指定引擎');
  const def = requireEngine(engineId);
  const rawConn = getSettings().connections[engineId];
  if (!rawConn) throw new Error(`引擎 ${def.name} 没有配置`);
  // 试听也吃这份临时的语速 / 音量（角色编辑页里还没保存的那份值）
  const route = options.role ? findRole(options.role) : null;
  const conn = tuningOf(engineId, rawConn, route, options);
  const text = String(options.text || '').trim();
  if (!text) throw new Error('试听文本不能为空');

  const model = options.model || route?.model || conn.model || def.defaultModel;
  const voice = options.voice || route?.voice || '';
  const language = String(options.language || route?.language || getSettings().general.defaultLanguage || 'zh');
  const asked = String(options.emotion || '');
  const { effect, emotion } = voiceEffect(asked);
  const req: SynthRequest = { text, emotion, voice, model, language };

  // v0.3.0：试听先查缓存。用户实机问过"同一句同一音色点两次为什么还重新生成"——
  // 原来试听故意不落缓存，等于每点一次都重新计费一次；现在和正文配音用同一套 key。
  const probe = def.build(conn, req, null);
  const cacheKey = await cacheKeyOf(engineId, model, voice, language, emotion, effect, text, probe, conn);
  const cached = await cacheGet(cacheKey);
  if (cached) return cached;

  const keys = keyOrder(engineId, conn);
  let lastError: unknown = null;
  for (const keyValue of keys) {
    try {
      const built0 = def.build(conn, req, keyValue || null);
      const { bytes, built } = await sendHealed(def, conn, req, keyValue || null, engineId, model, built0, options.signal);
      promoteKey(engineId, conn, keyValue || null);
      const shaped = await applyVoiceEffect(toBlob(bytes, built.format, built.sampleRate, built.channels), effect);
      // 试听也是真花了额度，同样算"用过这家渠道"
      markUsed(engineId, 'voice');
      void cachePut(cacheKey, shaped, {
        engine: engineId,
        model,
        voice,
        text,
        role: options.role || route?.name || '',
        cardId: currentCardId(),
        chatId: currentChatId(),
        emotion: asked,
      });
      return shaped;
    } catch (error) {
      if (error instanceof DOMException) throw error;
      lastError = error;
      if (!(error instanceof HttpError) || !KEY_SWITCH.has(error.status)) break;
      if (keys.length > 1) markRefused(engineId, keyValue);
    }
  }
  throw new Error(reasonOf(def, lastError, keysOf(conn)));
}

/**
 * 成功之后把"正在用"的钥匙挪到这一把（照小手机的 nextKey/useKey）：
 * 否则第一把坏钥匙永远排在最前面，每句话都要先吃一个 401。
 */
function promoteKey(engineId: string, conn: Record<string, any>, used: string | null): void {
  if (!used) return;
  const keys = keysOf(conn);
  if (keys.length < 2) return;
  const index = keys.indexOf(used);
  if (index < 0 || index === Number(conn.current)) return;
  updateConnection(engineId, { current: index });
}

/** 现在哪些钥匙还在"被拒"冷却里（界面显示用；过期的不算） */
export function refusedKeys(engineId: string): string[] {
  const set = refusedOf(engineId);
  const now = Date.now();
  return [...set.entries()].filter(([, until]) => until > now).map(([key]) => key);
}

/** 换密钥（界面上「用这个」）：写入设置并解除它的被拒状态。 */
export function useKey(engineId: string, index: number): void {
  const conn = getSettings().connections[engineId];
  if (!conn) return;
  const keys = keysOf(conn);
  if (index < 0 || index >= keys.length) return;
  refusedOf(engineId).delete(keys[index]);
  updateConnection(engineId, { current: index });
}

/** 取消一条排队中/生成中的任务（关面板、切句时用）。 */
export function cancel(key: string): void {
  queue.cancel(key);
}

/** 先算出某句话的缓存 key（不生成），给"预取/取消/点亮状态"用。 */
export async function peekKey(options: SynthOptions): Promise<string | null> {
  const route = options.role ? findRole(options.role) : null;
  const engineId = options.engine || route?.engine || '';
  const conn = getSettings().connections[engineId];
  if (!engineId || !conn) return null;
  const def = requireEngine(engineId);
  const model = String(options.model || route?.model || conn.model || def.defaultModel).trim();
  const voice = String(options.voice || route?.voice || '').trim();
  // 和 synthesize 用同一份参数（原来 peek 少带 language，预取和点击会算出两条 key，各付一次）
  const language = String(options.language || route?.language || getSettings().general.defaultLanguage || 'zh');
  const text = String(options.text || '').trim();
  const tuned = tuningOf(engineId, conn, route, options);
  const { effect, emotion } = voiceEffect(options.emotion || '');
  const built = def.build(tuned, { text, voice, model, language, emotion }, null);
  return cacheKeyOf(engineId, model, voice, language, emotion, effect, text, built, tuned);
}

export interface AltCachedAudio {
  key: string;
  blob: Blob;
  voice: string;
  voiceName: string;
  engine: string;
  model: string;
}

/**
 * 若当前角色/音色的精确缓存未命中，查找同一句台词在其他音色/引擎下是否已有缓存音频。
 * 供正文点播和相册留声弹窗询问用户「直接用原缓存播，还是按新音色重生成」。
 */
export async function findAltCached(options: {
  role?: string;
  text: string;
  emotion?: string;
  scopeId?: string;
}): Promise<AltCachedAudio | null> {
  const text = String(options.text || '').trim();
  if (!text) return null;
  let currentKey = '';
  try {
    currentKey = (await peekKey({ role: options.role, text, emotion: options.emotion })) || '';
    if (currentKey && (await cacheHas(currentKey))) return null;
  } catch {
    currentKey = '';
  }
  const roleName = String(options.role || '').trim();
  const hit = await cacheFindByText(text, currentKey, roleName, {
    cardId: currentCardId(),
    chatId: currentChatId(),
    scopeId: options.scopeId,
  });
  if (!hit?.blob) return null;

  const voiceId = String(hit.meta?.voice || '');
  let voiceName = voiceId;
  try {
    const { listFavorites } = await import('./voices');
    const favs = await listFavorites();
    const fav = favs.find((f) => f.voice === voiceId && (!hit.meta?.engine || f.engine === hit.meta.engine));
    if (fav?.name) voiceName = fav.name;
    else {
      const role = getSettings().roles.find((r) => r.voice === voiceId && r.voiceName);
      if (role?.voiceName) voiceName = role.voiceName;
    }
  } catch {
    /* ignore */
  }
  return {
    key: hit.key,
    blob: hit.blob,
    voice: voiceId,
    voiceName: voiceName || voiceId || '原音色',
    engine: String(hit.meta?.engine || ''),
    model: String(hit.meta?.model || ''),
  };
}
