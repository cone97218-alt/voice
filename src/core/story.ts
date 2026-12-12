import { getSTContext, hostDocument, hostWindow } from './env';
import { getSettings } from './settings';
import { parseDialogue, type DialogueLine } from './protocol';
import { synthesize, voiceStatus } from './tts';

/**
 * 正文配音的注入层（WORK.md §7-D4 / §6.13，照小手机 `index.js` 的 decorate + click + observer 抄的思路）。
 *
 * 三层兜底，从稳到不稳：
 * 1. **DOM 兜底（主力）**：盯着 `#chat` 里每个 `.mes_text`，把文本里的
 *    `<tts>角色|情绪|台词</tts>`（自由模式）和 `<tts role="…" emotion="…">…</tts>`（旧格式）
 *    原地换成**声波按钮**；节点上打 `data-vv-done` 指纹，重复渲染不重复处理。
 * 2. **messageFormatter 钩子**：酒馆支持时，把自定义格式（带 {译文} 那种）在渲染阶段就换掉。
 * 3. 都不行就什么都不做，不影响原有正文。
 *
 * 声波**五态**（§7-J8）：未生成 / 生成中 / 可播放 / 正在播 / 已播放，靠 `data-vv-state` 换样式。
 * 点一下 → `synthesize()`（走角色绑定、缓存、并发）→ 播 → 状态回写。
 */

type LineRef = { role: string; emotion: string; text: string };

const FREE = /<tts>([^<|]*)\|([^<|]*)\|([^<]*)<\/tts>/g;
const LEGACY = /<tts\s+role=["“]?([^"”>]+)["”]?\s+emotion=["“]?([^"”>]*)["”]?\s*>([^<]*)<\/tts>/g;

/** 已经生成过/播过的（内存里记一份，用来点亮"可播放 / 已播放"两态） */
const ready = new Set<string>();
const played = new Set<string>();
const generating = new Set<string>();
let playingKey = '';
let audio: HTMLAudioElement | null = null;
let audioUrl = '';

const keyOf = (line: LineRef): string => `${line.role}|${line.emotion}|${line.text}`;

function enabled(): boolean {
  return getSettings().general.storyVoice === true;
}

/** 提前生成开关（§7-K6）：默认开，关掉就只在点击时合成 */
function prefetchOn(): boolean {
  return getSettings().general.storyPrefetch !== false;
}

function waveMarkup(line: LineRef): string {
  const key = keyOf(line);
  const state = playingKey === key ? 'playing' : generating.has(key) ? 'generating' : played.has(key) ? 'played' : ready.has(key) ? 'ready' : 'ungenerated';
  const label = `${line.role}：${line.text}`;
  return (
    `<button type="button" class="vv-wave" data-vv-play="1" data-vv-role="${escapeAttr(line.role)}"` +
    ` data-vv-emotion="${escapeAttr(line.emotion)}" data-vv-text="${escapeAttr(line.text)}"` +
    ` data-vv-key="${escapeAttr(key)}" data-vv-state="${state}" title="${escapeAttr(label)}">` +
    `<span class="vv-wave-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>` +
    `<span class="vv-wave-text">${escapeHtml(line.role || '念一句')}</span></button>`
  );
}

function escapeHtml(text: string): string {
  return String(text).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] || char);
}

const escapeAttr = escapeHtml;

/** 把一个 .mes_text 里的台词换成声波按钮（文本节点级别，不破坏其它结构） */
function decorateNode(root: HTMLElement): void {
  if (!enabled()) return;
  const fingerprint = `${root.textContent?.length || 0}:${root.innerHTML.length}`;
  if (root.dataset.vvDone === fingerprint) return;

  const walker = hostDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue || '';
    if (text.includes('<tts')) targets.push(node as Text);
    node = walker.nextNode();
  }

  for (const textNode of targets) {
    const source = textNode.nodeValue || '';
    let changed = false;
    const replaced = source.replace(FREE, (raw, role: string, emotion: string, body: string) => {
      changed = true;
      return waveMarkup({ role: role.trim(), emotion: emotion.trim(), text: body.trim() }) || raw;
    });
    const finalText = replaced.replace(LEGACY, (raw, role: string, emotion: string, body: string) => {
      changed = true;
      return waveMarkup({ role: role.trim(), emotion: emotion.trim(), text: body.trim() }) || raw;
    });
    if (!changed) continue;
    const holder = hostDocument.createElement('span');
    holder.innerHTML = finalText;
    textNode.parentNode?.replaceChild(holder, textNode);
  }

  root.dataset.vvDone = fingerprint;
}

function decorateAll(): void {
  if (!enabled()) return;
  const chat = hostDocument.querySelector('#chat');
  if (!chat) return;
  chat.querySelectorAll('.mes_text').forEach((node) => decorateNode(node as HTMLElement));
}

/* ── 提前生成 / 预读下一句（§7-F5/F6，照 player.js 的 prepare / makeAhead） ── */

let prefetching = false;

/**
 * 提前生成：**顺序**把这一楼的台词先做出来（优先级 5）。
 * 跳过没绑音色的角色，别浪费请求；被打断就停（`prefetching` 一把锁，避免多楼同时抢）。
 */
async function prefetchLines(lines: LineRef[]): Promise<void> {
  if (!prefetchOn() || prefetching || !lines.length) return;
  prefetching = true;
  try {
    for (const line of lines) {
      if (!enabled()) break;
      const key = keyOf(line);
      if (ready.has(key) || generating.has(key)) continue;
      if (!voiceStatus(line.role).ready) continue;
      try {
        await synthesize({ role: line.role, text: line.text, emotion: line.emotion, priority: 5 });
        ready.add(key);
        setState(key, played.has(key) ? 'played' : 'ready');
      } catch {
        /* 这一句做不出来就算了，别打断别的 */
      }
    }
  } finally {
    prefetching = false;
  }
}

/** 预读下一句：播放中顺手把下一句做出来（优先级 5，失败无所谓） */
function prefetchNext(current: HTMLElement): void {
  if (!prefetchOn()) return;
  const all = [...hostDocument.querySelectorAll<HTMLElement>('.vv-wave[data-vv-play]')];
  const index = all.indexOf(current);
  const next = index >= 0 ? all[index + 1] : null;
  if (!next) return;
  const line: LineRef = { role: next.dataset.vvRole || '', emotion: next.dataset.vvEmotion || '', text: next.dataset.vvText || '' };
  void prefetchLines([line]);
}

/* ── 点击 → 合成 → 播放 ─────────────────────────────────────────────── */

function setState(key: string, state: string): void {
  hostDocument.querySelectorAll(`.vv-wave[data-vv-key="${cssEscape(key)}"]`).forEach((node) => {
    (node as HTMLElement).dataset.vvState = state;
  });
}

function cssEscape(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

function stopAudio(): void {
  if (audio) {
    try {
      audio.pause();
    } catch {
      /* ignore */
    }
    audio = null;
  }
  if (audioUrl) {
    URL.revokeObjectURL(audioUrl);
    audioUrl = '';
  }
  if (playingKey) {
    setState(playingKey, played.has(playingKey) ? 'played' : 'ready');
    playingKey = '';
  }
}

async function playLine(button: HTMLElement): Promise<void> {
  const line: LineRef = {
    role: button.dataset.vvRole || '',
    emotion: button.dataset.vvEmotion || '',
    text: button.dataset.vvText || '',
  };
  const key = keyOf(line);
  if (playingKey === key) {
    stopAudio();
    return;
  }
  stopAudio();
  generating.add(key);
  setState(key, 'generating');
  try {
    const result = await synthesize({ role: line.role, text: line.text, emotion: line.emotion, priority: 10 });
    ready.add(key);
    generating.delete(key);
    audioUrl = URL.createObjectURL(result.blob);
    audio = new Audio(audioUrl);
    playingKey = key;
    setState(key, 'playing');
    // 播这一句的时候，把下一句先做出来（§7-F6）
    prefetchNext(button);
    audio.onended = () => {
      played.add(key);
      stopAudio();
    };
    audio.onerror = () => stopAudio();
    await audio.play();
  } catch (error) {
    generating.delete(key);
    setState(key, ready.has(key) ? 'ready' : 'ungenerated');
    const message = error instanceof Error ? error.message : String(error);
    // 没有绑定就把原因说清楚，别静默
    console.warn('[voice] 正文配音失败', message);
    button.title = `配音失败：${message}`;
  }
}

function onClick(event: MouseEvent): void {
  if (!enabled()) return;
  const target = event.target as HTMLElement | null;
  const button = target?.closest?.('.vv-wave[data-vv-play]') as HTMLElement | null;
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  void playLine(button);
}

/* ── 挂载 / 卸载 ───────────────────────────────────────────────────── */

let observer: MutationObserver | null = null;
let hooked = false;
let hookOff: (() => void) | null = null;

/** messageFormatter 钩子：支持自定义格式（带 {译文} 的那种） */
function attachFormatter(): void {
  const ctx = getSTContext();
  const formatter = (ctx as any)?.messageFormatter;
  if (!formatter?.addHook) return;
  try {
    const off = formatter.addHook((text: string, meta: any) => {
      if (!enabled()) return text;
      if (meta?.isUser || meta?.isReasoning) return text;
      const format = getSettings().general.dialogueFormat;
      const lines: DialogueLine[] = parseDialogue(text, format);
      if (!lines.length) return text;
      let out = '';
      let at = 0;
      for (const line of lines) {
        out += text.slice(at, line.start);
        out += waveMarkup({ role: line.role, emotion: line.emotion, text: line.text });
        at = line.end;
      }
      return out + text.slice(at);
    });
    hookOff = typeof off === 'function' ? off : null;
    hooked = true;
  } catch (error) {
    console.warn('[voice] messageFormatter 钩子挂不上，只用 DOM 兜底', error);
  }
}

export function attachStory(): void {
  if (observer) return;
  attachFormatter();
  hookAuto();
  hostDocument.addEventListener('click', onClick, true);
  observer = new MutationObserver(() => decorateAll());
  observer.observe(hostDocument.body, { childList: true, subtree: true });
  decorateAll();
}

export function detachStory(): void {
  hostDocument.removeEventListener('click', onClick, true);
  observer?.disconnect();
  observer = null;
  if (hookOff) hookOff();
  hookOff = null;
  hooked = false;
  stopAudio();
}

/** 设置里改了开关 / 格式之后，立刻按新状态重刷一遍正文 */
export function refreshStory(): void {
  if (!enabled()) {
    // 关掉时把已经插进去的按钮换回纯文字，正文看起来和原来一样
    hostDocument.querySelectorAll('.vv-wave[data-vv-play]').forEach((node) => {
      const el = node as HTMLElement;
      const span = hostDocument.createElement('span');
      span.textContent = el.dataset.vvText || '';
      el.replaceWith(span);
    });
    hostDocument.querySelectorAll('.mes_text').forEach((node) => {
      delete (node as HTMLElement).dataset.vvDone;
    });
    return;
  }
  hostDocument.querySelectorAll('.mes_text').forEach((node) => {
    delete (node as HTMLElement).dataset.vvDone;
  });
  decorateAll();
}

export function storyStatus(): { enabled: boolean; hooked: boolean; observing: boolean } {
  return { enabled: enabled(), hooked, observing: !!observer };
}

/** 给手机调试用：手动跑一次注入 */
export function decorateNow(): number {
  decorateAll();
  return hostDocument.querySelectorAll('.vv-wave[data-vv-play]').length;
}

// 窗口大小变化时不用重算；但聊天切换后 DOM 会整片重建，observer 会兜住。
if (typeof hostWindow.addEventListener === 'function') {
  /* noop：保留引用，避免打包器把它摇掉 */
}


/* ── 手动给楼层配音（用户 2026-12-12 定案） ───────────────────────────────
   流程：正文写完 → 用户点这一楼的「配音」→ 发一次请求（柏宝绘接口）让模型
   把**音频标记 + 音效标记**一起插进正文 → 写回楼层 → decorate → 用户点声波播放。
   「自动配音」（回复完自动跑这一步）和「自动对接 TTS」（标完自动合成）都是可选开关，
   永远不把规则塞进正常聊天请求（不做"随正文一起输出"）。 */

const SFX_RE = /<(sfx|ambience)>([^<|]*)(?:\|([^<]*))?<\/\1>/g;

function ctxOf(): any {
  return getSTContext() as any;
}

function autoOn(): boolean {
  return getSettings().general.storyAuto === true;
}

function autoTtsOn(): boolean {
  return getSettings().general.storyAutoTts === true;
}

/** 把 <sfx>/<ambience> 换成可以点的音效小按钮 */
function decorateSounds(root: HTMLElement): void {
  if (!enabled()) return;
  const walker = hostDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue || '';
    if (text.includes('<sfx>') || text.includes('<ambience>')) targets.push(node as Text);
    node = walker.nextNode();
  }
  for (const textNode of targets) {
    const source = textNode.nodeValue || '';
    let changed = false;
    const replaced = source.replace(SFX_RE, (_raw, tag: string, name: string, strength: string) => {
      changed = true;
      const label = String(name || '').trim();
      if (!label) return '';
      return (
        `<button type="button" class="vv-sfx" data-vv-sfx="${escapeAttr(label)}" data-vv-sfx-kind="${tag}"` +
        ` title="${escapeAttr(`${tag === 'ambience' ? '氛围音' : '音效'}：${label}${strength ? ` · ${strength}` : ''}`)}">` +
        `<span class="vv-sfx-icon" aria-hidden="true">♪</span><span class="vv-sfx-text">${escapeHtml(label)}</span></button>`
      );
    });
    if (!changed) continue;
    const holder = hostDocument.createElement('span');
    holder.innerHTML = replaced;
    textNode.parentNode?.replaceChild(holder, textNode);
  }
}

/** 音效：从音效库里按名字找，同名多版本随机挑一个（§6.9 G2/G4） */
async function playSfx(name: string): Promise<void> {
  const wanted = String(name || '').trim();
  if (!wanted) return;
  try {
    const { listSounds, pickVersion } = await import('./sounds');
    const rows = await listSounds();
    const exact = rows.filter((row) => row.name === wanted);
    const fuzzy = exact.length ? exact : rows.filter((row) => row.name.includes(wanted) || wanted.includes(row.name));
    if (!fuzzy.length) {
      console.warn('[voice] 音效库里没有', wanted);
      return;
    }
    const picked = pickVersion(rows, fuzzy[0].name) || fuzzy[0];
    stopAudio();
    audioUrl = URL.createObjectURL(picked.blob);
    audio = new Audio(audioUrl);
    audio.onended = () => stopAudio();
    await audio.play();
  } catch (error) {
    console.warn('[voice] 播音效失败', error);
  }
}

/** 这一楼是不是可以配音的 AI 楼 */
function isAiMessage(mesid: number): boolean {
  const message = ctxOf()?.chat?.[mesid];
  return !!message && message.is_user !== true && String(message.mes || '').trim().length > 0;
}

/** 每条 AI 楼尾部挂一个「配音」小按钮（手动入口） */
function ensureMessageButtons(): void {
  if (!enabled()) return;
  const list = hostDocument.querySelectorAll('#chat .mes');
  list.forEach((element) => {
    const mesid = Number((element as HTMLElement).getAttribute('mesid'));
    if (!Number.isInteger(mesid) || mesid < 0) return;
    if (!isAiMessage(mesid)) return;
    if (element.querySelector('.vv-mes-voice')) return;
    const host = element.querySelector('.mes_text');
    if (!host) return;
    const button = hostDocument.createElement('button');
    button.type = 'button';
    button.className = 'vv-mes-voice';
    button.dataset.vvMesVoice = String(mesid);
    button.textContent = '配音';
    button.title = '给这一楼配音：让模型把台词和音效标进正文，然后就能一句句点着听';
    host.parentElement?.insertBefore(button, host.nextSibling);
  });
}

/** 手动配音：标这一楼 → 写回楼层 → 立刻 decorate（点了就能播） */
async function annotateMessage(mesid: number, auto = false): Promise<boolean> {
  const ctx = ctxOf();
  const message = ctx?.chat?.[mesid];
  if (!message) {
    console.warn('[voice] 找不到这一楼', mesid);
    return false;
  }
  const storyText = String(message.mes || '');
  if (!storyText.trim()) return false;
  if (storyText.includes('<tts>') || storyText.includes('<i-tts>')) {
    // 已经标过了：不再花一次模型调用
    if (!auto) decorateAll();
    return true;
  }

  const button = hostDocument.querySelector<HTMLButtonElement>(`.vv-mes-voice[data-vv-mes-voice="${mesid}"]`);
  if (button) {
    button.disabled = true;
    button.textContent = '标注中…';
  }
  try {
    const { annotateReply } = await import('./model');
    const rules = await import('./promptRules');
    const table = rules.loadRules();
    const rulesText = [table.fish, table.s1, table.drama, table.mini, table.eleven]
      .filter(Boolean)
      .join('\n');
    // 音效白名单：只让模型从**音效库里已有的名字**里挑（用户 2026-12-12 定的下一步）
    let soundNames: string[] = [];
    try {
      const sounds = await import('./sounds');
      const rows = await sounds.listSounds();
      soundNames = [...new Set(rows.map((row) => String(row.name || '').trim()).filter(Boolean))].slice(0, 80);
    } catch {
      soundNames = [];
    }
    const result = await annotateReply(storyText, {
      format: getSettings().general.dialogueFormat,
      rulesText,
      channel: getSettings().general.storyChannel === 'main' ? 'main' : 'sub',
      soundNames,
    });
    message.mes = result.text;
    if (typeof ctx.saveChat === 'function') await ctx.saveChat();
    if (typeof ctx.updateMessageBlock === 'function') {
      try {
        ctx.updateMessageBlock(mesid, message);
      } catch {
        /* 有的版本签名不同，忽略 */
      }
    }
    const host = hostDocument.querySelector<HTMLElement>(`#chat .mes[mesid="${mesid}"] .mes_text`);
    if (host) {
      host.textContent = result.text;
      delete host.dataset.vvDone;
      decorateNode(host);
      decorateSounds(host);
      if (autoTtsOn() || !auto) {
        const lines: LineRef[] = [...host.querySelectorAll<HTMLElement>('.vv-wave[data-vv-play]')].map((node) => ({
          role: node.dataset.vvRole || '',
          emotion: node.dataset.vvEmotion || '',
          text: node.dataset.vvText || '',
        }));
        if (lines.length) void prefetchLines(lines);
      }
    }
    return true;
  } catch (error) {
    const message2 = error instanceof Error ? error.message : String(error);
    console.warn('[voice] 配音标注失败', message2);
    if (button) {
      button.disabled = false;
      button.textContent = '配音';
    }
    alert(`配音失败：${message2}`);
    return false;
  }
}

/** 自动配音：回复一到就标（§11.2 拓展一） */
function hookAuto(): void {
  const ctx = ctxOf();
  const types = ctx?.eventTypes;
  if (!ctx?.eventSource?.on || !types) return;
  const onChange = (mesid: number) => {
    if (!enabled() || !autoOn()) return;
    if (!Number.isInteger(mesid) || mesid < 0) return;
    setTimeout(() => {
      void annotateMessage(mesid, true);
    }, 600);
  };
  try {
    ctx.eventSource.on(types.MESSAGE_RECEIVED, onChange);
    ctx.eventSource.on(types.MESSAGE_SWIPED, onChange);
  } catch (error) {
    console.warn('[voice] 自动配音钩子挂不上', error);
  }
}

export function annotateNow(mesid: number): Promise<boolean> {
  return annotateMessage(mesid);
}

export { ensureMessageButtons, decorateSounds, playSfx };