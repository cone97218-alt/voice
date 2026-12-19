import { getSTContext, hostWindow } from './env';
import { request } from './http';
import { maskExtraBlocks, stripExtraText } from './outgoing';
import { activeDialogueFormat, getSettings, updateSettings, type StoryChannel } from './settings';
import { applyPlan } from './protocol';

/**
 * 调文字模型（WORK.md §11.2 / 用户 2026-12-12 定案）：**走柏宝绘（ST-BaiBai-Image）的公开接口**，
 * 自己不接模型、不读酒馆的 generateRaw。
 *
 * 为什么这么走：
 * - 柏宝绘已经有 `generateText({ presetId, brief, channel })`，副 API / 主 API 都接好了；
 * - 它的文字预设可以第三方读、改、写回（`createTextPreset` / `saveTextPreset`），
 *   所以我们能塞一份**自己的**「台词标注」预设进去，不污染用户已有的文字预设。
 *
 * 2026-12-13 修的一个大坑：柏宝绘的 `brief` 只替换预设里的 `{{request}}`，
 * 不会自己作为 user 消息发出去。我们原来只塞了一条 system 规则、没写 `{{request}}`，
 * 等于**正文根本没发给模型**——模型只能瞎编，于是每次都报「正文被改写」。
 * 现在预设固定两条：system = 标注规则，user = `{{request}}`（正文），正文后的要求再一条 user。
 *
 * 用法：`annotateReply(正文)` → 返回 `{ text, voices, sounds, speakers }`。
 * 模型只回「原句 ⇒ 标签」的行，`applyPlan()` 拿原句精确匹配插回正文。
 */

/** 长文本文字标注请求（如数万字长楼）的最低超时保护：至少 3 分钟 */
const MIN_LLM_TIMEOUT_MS = 180000;

export interface StApiProfile {
  id: string;
  name: string;
  url: string;
  key: string;
  model: string;
  models: string[];
  favModels: string[];
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** 从 ST-API（API 管理，存放在 extensionSettings.apiVault.profiles）读取渠道列表 */
export function listStApiProfiles(): StApiProfile[] {
  const ctx = getSTContext();
  const raw = ctx?.extensionSettings?.apiVault?.profiles;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item: any) => item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim())
    .map((item: any) => ({
      id: String(item.id).trim(),
      name: String(item.name || item.url || item.id).trim(),
      url: String(item.url || '').trim(),
      key: String(item.key || '').trim(),
      model: String(item.model || '').trim(),
      models: Array.isArray(item.models) ? item.models.map(String).filter(Boolean) : [],
      favModels: Array.isArray(item.favModels) ? item.favModels.map(String).filter(Boolean) : [],
    }));
}

function normalizeOpenAIEndpoint(rawUrl: string): string {
  const clean = rawUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v\d+(?:alpha\d*|beta\d*)?$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

function isAnthropicUrl(url: string): boolean {
  try {
    return /(^|\.)anthropic\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function isGoogleGeminiUrl(url: string): boolean {
  try {
    return /generativelanguage\.googleapis\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** 直接使用 ST-API（API 管理）中勾选的渠道与模型发起文字请求（未选时回落第一条可用渠道） */
async function callStApiChat(messages: ChatMessage[]): Promise<{ text: string; channel: string; model: string; truncated?: boolean }> {
  const general = getSettings().general;
  const profiles = listStApiProfiles();
  if (!profiles.length) {
    throw new Error('未检测到 ST-API（API 管理）里的渠道：请先在 ST-API 中添加渠道');
  }
  const route = getSTContext()?.extensionSettings?.apiVault?.extensionRoutes?.voice;
  const routePid = typeof route?.profileId === 'string' ? route.profileId.trim() : '';
  const routeModel = typeof route?.model === 'string' ? route.model.trim() : '';
  const pickedId = routePid || general.storyApiProfileId;
  const profile =
    (pickedId ? profiles.find((p) => p.id === pickedId) : null) ||
    profiles[0];
  if (!profile.url) {
    throw new Error(`渠道「${profile.name}」没有配置接口地址（URL）`);
  }
  if (!profile.key) {
    throw new Error(`渠道「${profile.name}」没有明文密钥（仅托管在酒馆加密槽的渠道暂无法直连，请选带密钥的渠道或在 ST-API 中补填密钥）`);
  }
  const model = (routeModel || general.storyApiModel || profile.model || profile.favModels[0] || profile.models[0] || '').trim();
  if (!model) {
    throw new Error(`渠道「${profile.name}」未指定模型：请去「设置 → 正文配音 → 使用模型」选择或填写模型名`);
  }

  const base = profile.url.trim().replace(/\/+$/, '');
  const llmTimeoutMs = Math.max(Number(general.timeoutMs) || 60000, MIN_LLM_TIMEOUT_MS);

  // 1) Anthropic 官方接口
  if (isAnthropicUrl(base)) {
    const endpoint = /\/v1\/messages$/i.test(base) ? base : /\/v1$/i.test(base) ? `${base}/messages` : `${base}/v1/messages`;
    const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const chatMsgs = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
    const res = await request(endpoint, {
      method: 'POST',
      timeoutMs: llmTimeoutMs,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': profile.key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: 32768,
        ...(systemText ? { system: systemText } : {}),
        messages: chatMsgs.length ? chatMsgs : [{ role: 'user', content: '' }],
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.error?.message || data?.message || `HTTP ${res.status}`;
      throw new Error(`API 请求失败（${profile.name}）：${msg}`);
    }
    const text = Array.isArray(data?.content)
      ? data.content.filter((b: any) => b?.type === 'text').map((b: any) => String(b.text || '')).join('')
      : '';
    return { text, channel: `stapi:${profile.name}`, model, truncated: data?.stop_reason === 'max_tokens' };
  }

  // 2) Google Gemini 官方接口
  if (isGoogleGeminiUrl(base)) {
    const root = base.replace(/\/v1(?:beta|alpha)?$/i, '');
    const modelName = model.replace(/^models\//, '');
    const endpoint = `${root}/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(profile.key)}`;
    const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
    const res = await request(endpoint, {
      method: 'POST',
      timeoutMs: llmTimeoutMs,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        contents: contents.length ? contents : [{ role: 'user', parts: [{ text: '' }] }],
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.error?.message || data?.message || `HTTP ${res.status}`;
      throw new Error(`API 请求失败（${profile.name}）：${msg}`);
    }
    const parts = data?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts) ? parts.map((p: any) => String(p?.text || '')).join('') : '';
    const finish = String(data?.candidates?.[0]?.finishReason || '');
    return { text, channel: `stapi:${profile.name}`, model, truncated: finish === 'MAX_TOKENS' };
  }

  // 3) OpenAI 兼容接口（绝大多数中转/反代/DeepSeek/OpenRouter 等）
  // 优先走酒馆服务端代理 /api/backends/chat-completions/generate + 流式 SSE（无 CORS、防 Cloudflare 空闲超时）
  const ctx = getSTContext();
  const normalizeProxyBase = (u: string): string => {
    const c = u.trim().replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(c)) return c.replace(/\/chat\/completions$/i, '');
    if (/^https?:\/\/[^/?#]+$/i.test(c)) return `${c}/v1`;
    return c;
  };
  const readSse = async (resp: Response): Promise<{ text: string; truncated: boolean }> => {
    const reader = resp.body?.getReader?.();
    if (!reader) {
      const d = await resp.json().catch(() => null);
      const ch = d?.choices?.[0];
      const msg = ch?.message;
      const c = typeof msg?.content === 'string' ? msg.content : '';
      return {
        text: c.trim() || String(msg?.reasoning ?? msg?.reasoning_content ?? msg?.thinking ?? '').trim(),
        truncated: ch?.finish_reason === 'length' || ch?.finish_reason === 'max_tokens',
      };
    }
    const decoder = new TextDecoder();
    let buf = '';
    let out = '';
    let reasoningOut = '';
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const t = line.trim();
        if (!t || !t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const json = JSON.parse(payload);
          if (json?.error) throw new Error(json.error.message || '接口返回错误');
          const choice = json?.choices?.[0];
          if (choice?.finish_reason === 'length' || choice?.finish_reason === 'max_tokens') truncated = true;
          const src = choice?.delta ?? choice?.message;
          const delta = src?.content ?? choice?.text;
          if (typeof delta === 'string') out += delta;
          const rDelta = src?.reasoning ?? src?.reasoning_content ?? src?.thinking;
          if (typeof rDelta === 'string') reasoningOut += rDelta;
        } catch (err: any) {
          if (err?.message && !/JSON/i.test(err.message)) throw err;
        }
      }
    }
    return { text: out.trim() || reasoningOut.trim(), truncated };
  };

  if (ctx) {
    const AcCtor = (hostWindow as any).AbortController || AbortController;
    const ac = new AcCtor();
    const timer = setTimeout(() => ac.abort(), llmTimeoutMs);
    try {
      const headers = typeof ctx.getRequestHeaders === 'function'
        ? ctx.getRequestHeaders()
        : { 'Content-Type': 'application/json' };
      const resp = await hostWindow.fetch('/api/backends/chat-completions/generate', {
        method: 'POST',
        headers,
        signal: ac.signal,
        body: JSON.stringify({
          chat_completion_source: 'openai',
          reverse_proxy: normalizeProxyBase(base),
          proxy_password: profile.key,
          model,
          messages,
          temperature: 0.3,
          stream: true,
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`API 请求失败（${profile.name}，HTTP ${resp.status}）：${errText.slice(0, 200)}`);
      }
      const sse = await readSse(resp);
      if (!sse.text) throw new Error(`API 返回空内容（${profile.name}）`);
      return { text: sse.text, channel: `stapi:${profile.name}`, model, truncated: sse.truncated };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new Error(`API 请求超时（>${Math.round(llmTimeoutMs / 1000)}秒，${profile.name}）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // 无 ST 上下文时兜底直连（不强设 max_tokens，走模型自身最大输出上限）
  const endpoint = normalizeOpenAIEndpoint(base);
  const res = await request(endpoint, {
    method: 'POST',
    timeoutMs: llmTimeoutMs,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${profile.key}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.3,
    }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error?.message || data?.message || `HTTP ${res.status}`;
    throw new Error(`API 请求失败（${profile.name}）：${msg}`);
  }
  const chObj = data?.choices?.[0];
  const msgObj = chObj?.message;
  const choice = msgObj?.content;
  const text = (typeof choice === 'string'
    ? choice
    : Array.isArray(choice)
      ? choice.map((item: any) => (typeof item === 'string' ? item : String(item?.text || ''))).join('')
      : ''
  ).trim() || String(msgObj?.reasoning ?? msgObj?.reasoning_content ?? msgObj?.thinking ?? '').trim();
  const truncated = chObj?.finish_reason === 'length' || chObj?.finish_reason === 'max_tokens';
  return { text, channel: `stapi:${profile.name}`, model: String(data?.model || model), truncated };
}

export function pushVoiceRouteToStApi(profileId: string, model: string): void {
  const ctx = getSTContext() as { extensionSettings?: Record<string, any>; saveSettingsDebounced?: () => void } | null;
  const vault = ctx?.extensionSettings?.apiVault;
  if (!vault || typeof vault !== 'object') return;
  if (!vault.extensionRoutes || typeof vault.extensionRoutes !== 'object') vault.extensionRoutes = {};
  const pid = String(profileId || '').trim();
  const mod = String(model || '').trim();
  const prev = vault.extensionRoutes.voice;
  if (prev?.profileId === pid && prev?.model === mod) return;
  vault.extensionRoutes.voice = { profileId: pid, model: mod };
  ctx?.saveSettingsDebounced?.();
  try {
    hostWindow.dispatchEvent(new CustomEvent('stapi:route-updated-from-ext', {
      detail: { extId: 'voice', profileId: pid, model: mod },
    }));
  } catch { /* ignore */ }
}

export function registerVoiceStApiConsumer(): () => void {
  const ctx = getSTContext() as { extensionSettings?: Record<string, any> } | null;
  const route = ctx?.extensionSettings?.apiVault?.extensionRoutes?.voice;
  if (route && typeof route === 'object') {
    const rPid = typeof route.profileId === 'string' ? route.profileId.trim() : '';
    const rModel = typeof route.model === 'string' ? route.model.trim() : '';
    const g = getSettings().general;
    if ((rPid && g.storyApiProfileId !== rPid) || ((rPid || rModel) && g.storyApiModel !== rModel)) {
      updateSettings({
        general: { ...g, storyApiProfileId: rPid || g.storyApiProfileId, storyApiModel: rModel },
      });
    }
  }
  const win = hostWindow as Record<string, any>;
  const reg = (win.__STAPI_CONSUMERS__ ||= {});
  const entry = {
    id: 'voice',
    name: '独立语音端',
    desc: '正文配音标注 · AI 挑音色',
    icon: 'fa-microphone-lines',
    order: 60,
    getRoute: () => {
      const g = getSettings().general;
      return {
        profileId: String(g.storyApiProfileId || '').trim(),
        model: String(g.storyApiModel || '').trim(),
      };
    },
    onRouteChange: (next: { profileId?: string; model?: string }) => {
      const g = getSettings().general;
      updateSettings({
        general: {
          ...g,
          storyApiProfileId: typeof next?.profileId === 'string' ? next.profileId.trim() : '',
          storyApiModel: typeof next?.model === 'string' ? next.model.trim() : '',
        },
      });
    },
  };
  reg.voice = entry;
  try { hostWindow.dispatchEvent(new CustomEvent('stapi:consumers-changed')); } catch { /* ignore */ }
  return () => {
    if (win.__STAPI_CONSUMERS__?.voice === entry) {
      delete win.__STAPI_CONSUMERS__.voice;
      try { hostWindow.dispatchEvent(new CustomEvent('stapi:consumers-changed')); } catch { /* ignore */ }
    }
  };
}

export function modelReady(): boolean {
  const general = getSettings().general;
  const profiles = listStApiProfiles();
  const route = getSTContext()?.extensionSettings?.apiVault?.extensionRoutes?.voice;
  const pickedId = (typeof route?.profileId === 'string' ? route.profileId.trim() : '') || general.storyApiProfileId;
  const p =
    (pickedId ? profiles.find((item) => item.id === pickedId) : null) ||
    profiles[0];
  return !!(p && p.url && p.key);
}

/** 去掉模型爱加的代码围栏和前言（带箭头的标注行不能误删） */
function clean(raw: string): string {
  let text = String(raw || '').trim();
  const fence = /^```[a-z]*\n([\s\S]*?)\n```$/i.exec(text);
  if (fence) text = fence[1].trim();
  const firstLine = text.split('\n')[0] || '';
  if (/^(好的|以下是|这是)/.test(firstLine) && !/(?:⇒|=>|→|➡)/.test(firstLine)) {
    text = text.replace(/^[^\n]*\n+/, '');
  }
  return text.trim();
}

export interface AnnotateResult {
  /** 插好标签的整楼正文 */
  text: string;
  channel: string;
  model: string;
  voices: number;
  sounds: number;
  speakers: string[];
  unmatched: number;
  /** 模型输出是否达到上限被截断（后半段可能漏标） */
  truncated?: boolean;
}

/**
 * 给一楼正文加配音/音效标记。返回插入后的整楼正文。
 * 模型只输出台词行 / 音效行，代码按原句匹配插回；**不再要求模型整楼重写**。
 */
export async function annotateReply(
  story: string,
  options: { format?: string; channel?: StoryChannel; soundNames?: string[]; mode?: 'voice' | 'sound' | 'both' } = {},
): Promise<AnnotateResult> {
  const text = String(story || '').trim();
  if (!text) throw new Error('这一楼没有正文可标');

  const mode = options.mode || 'both';
  const format = options.format || activeDialogueFormat();
  // 按「额外剥离」把思维链/状态栏等标签剥掉再发给标注模型；原文用占位符保护，插回时原样保留
  const forModel = stripExtraText(text).trim() || text;
  const parts = await annotationRules(forModel, mode);
  if (!parts.system.trim()) throw new Error('提示词页里一块启用的都没有：先去把「任务」那块打开');
  const system = parts.system;

  // 统一走 ST-API，不设字数上限、整楼直发
  const msgs: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: forModel },
  ];
  const after = parts.afterStory.trim();
  if (after) msgs.push({ role: 'user', content: after });
  const result = await callStApiChat(msgs);
  const replies: string[] = [clean(result.text || '')];
  const channel: string = result.channel;
  const model: string = result.model;
  const reply = replies.join('\n').trim();
  if (!reply) throw new Error('模型没有返回内容');
  // 模型按要求对纯旁白/无音效楼层返回「无」：视为正常 0 条，不报错
  if (/^(?:无|none|无台词|无音效)[。.]?$/i.test(reply)) {
    return { text, channel, model, voices: 0, sounds: 0, speakers: [], unmatched: 0 };
  }

  const { masked, restore } = maskExtraBlocks(text);
  const applied = applyPlan(masked, reply, format, { voices: mode !== 'sound', sounds: mode !== 'voice' });
  if (applied.voices === 0 && applied.sounds === 0) {
    throw new Error('AI 没按「原句 ⇒ 标签」的格式返回，或者一句都对不上正文；这次不要用，可以重试一次');
  }
  return {
    text: restore(applied.text),
    channel,
    model,
    voices: applied.voices,
    sounds: applied.sounds,
    speakers: applied.speakers,
    unmatched: applied.unmatched,
    truncated: result.truncated === true,
  };
}

/** 标注用的 system 提示词：按 mode 自动跳过不相关的槽位（只标台词不发音效块，只标音效不发台词块） */
export function annotationRules(story?: string, mode: 'voice' | 'sound' | 'both' = 'both'): Promise<{ system: string; afterStory: string }> {
  return import('./prompts').then(({ PLAN_CONTRACT, annotationParts, blocksForMode, loadBlocks, promptVars }) =>
    promptVars(story).then((vars) => {
      const parts = annotationParts(blocksForMode(loadBlocks(), mode), vars);
      return { system: [parts.system, PLAN_CONTRACT].filter(Boolean).join('\n\n'), afterStory: parts.afterStory };
    }),
  );
}

/* ── 自动挑音色（标注完成后让 AI 从音色库里挑） ───────────────────────── */

export interface VoicePickCandidate {
  /** 给模型看的一行：名字 · 性别 · 年龄 · 风格 */
  label: string;
}

export interface VoicePickRole {
  name: string;
  profile: string;
}

/** 构造自动挑音色的 user 消息（供实际调用和提示词页预览共用） */
export function formatPickBrief(roles: VoicePickRole[], candidates: VoicePickCandidate[]): string {
  const roleBlock = roles.map((r, i) => `【角色 ${i + 1}：${r.name}】\n${r.profile}`).join('\n\n');
  const list = candidates.map((candidate, index) => `${index + 1}. ${candidate.label}`).join('\n');
  return `${roleBlock}\n\n【收藏音色候选列表】\n${list}\n\n请按「角色名｜编号｜一句话理由」（不合适写「角色名｜无」）逐行输出：`;
}

/**
 * 批量让 AI 一次请求为多个缺音色角色挑音色（不再每个角色单独发一次请求）。
 * 返回 `角色名 → { index, reason }`；兼容单角色只回「编号｜理由」的写法。
 */
export async function pickVoicesBatchWithAI(
  roles: VoicePickRole[],
  candidates: VoicePickCandidate[],
  _options: { channel?: StoryChannel } = {},
): Promise<Map<string, { index: number; reason: string }>> {
  const out = new Map<string, { index: number; reason: string }>();
  if (!roles.length || !candidates.length) return out;
  const { loadPickPrompt } = await import('./prompts');
  const systemPrompt = loadPickPrompt();
  const brief = formatPickBrief(roles, candidates);
  const result = await callStApiChat([
    { role: 'system', content: systemPrompt },
    { role: 'user', content: brief },
  ]);
  const rawText = result.text || '';
  const body = clean(rawText).replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  const roleNames = roles.map((r) => r.name);

  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•·\d.、)）\s]+/, '');
    if (!line) continue;
    const parts = line.split(/[|｜]/).map((p) => p.trim());
    if (parts.length >= 2) {
      const matchedName = roleNames.find((n) => n === parts[0] || parts[0].includes(n) || n.includes(parts[0]));
      if (matchedName) {
        if (/^无/.test(parts[1])) continue;
        const idx = Number(parts[1].match(/\d+/)?.[0]) - 1;
        if (idx >= 0 && idx < candidates.length) {
          out.set(matchedName, { index: idx, reason: parts.slice(2).join('｜').slice(0, 80) });
        }
        continue;
      }
    }
    // 只有 1 个角色时兼容旧格式「编号｜理由」
    if (roles.length === 1 && !out.size) {
      const cleanLine = line.replace(/^[^\d无]*/, '');
      if (!cleanLine || /^无/.test(cleanLine)) continue;
      const idx = Number(cleanLine.match(/^\d+/)?.[0]) - 1;
      if (idx >= 0 && idx < candidates.length) {
        out.set(roles[0].name, { index: idx, reason: cleanLine.replace(/^\d+\s*[|｜:：.、]?\s*/, '').slice(0, 80) });
      }
    }
  }
  return out;
}

/** 单角色兼容包装 */
export async function pickVoiceWithAI(
  name: string,
  profile: string,
  candidates: VoicePickCandidate[],
  options: { channel?: StoryChannel } = {},
): Promise<{ index: number; reason: string } | null> {
  const map = await pickVoicesBatchWithAI([{ name, profile }], candidates, options);
  return map.get(name) || null;
}
