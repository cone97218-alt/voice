import { getSTContext, hostDocument, notify } from './env';
import { activeDialogueFormat, getSettings } from './settings';
import { parseDialogue, plainDialogue, tagRangeOf, type DialogueLine } from './protocol';
import { findSounds, listSounds, parseSounds, pickSound, variation } from './sounds';
import { findRole, synthesize, voiceStatus } from './tts';
import { app, toast } from '../state/app';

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
 *
 * 手动配音（用户 2026-12-12 定案）：正文写完 → 点这一楼的「配音」→ 发一次请求（柏宝绘接口）
 * 让模型把**音频标记 + 音效标记**一起插进正文 → 写回楼层 → decorate → 点声波播放。
 * 支持一楼 / 最近 N 楼 / 整篇（`annotateRecent`），以及整篇重标。
 */

type LineRef = { role: string; emotion: string; text: string };

/** 一眼就能看出这段文字里有配音标签（`<tts>` 和小手机的 `<i-tts>` 都算） */
const HAS_TAG = /<i?-tts[\s>/]/i;

/** 已经生成过/播过的（内存里记一份，用来点亮"可播放 / 已播放"两态） */
const ready = new Set<string>();
const played = new Set<string>();
const generating = new Set<string>();
let playingKey = '';
let audio: HTMLAudioElement | null = null;
let audioUrl = '';
/** 每次"要播"就 +1：await 回来的人先比对，过期的就不建音轨了 */
let playToken = 0;

const keyOf = (line: LineRef): string => `${line.role}|${line.emotion}|${line.text}`;

function enabled(): boolean {
  return getSettings().general.storyVoice === true;
}

/** 提前生成开关（§7-K6）：默认开，关掉就只在点击时合成 */
function prefetchOn(): boolean {
  return getSettings().general.storyPrefetch !== false;
}

function autoOn(): boolean {
  return getSettings().general.storyAuto === true;
}

function autoTtsOn(): boolean {
  return getSettings().general.storyAutoTts === true;
}

/**
 * 提示：面板开着就用自己的轻提示（不弹宿主 toastr），面板关着才退回宿主的。
 * 手动配音是在聊天界面上触发的，用户可能压根没开面板。
 */
function report(kind: 'info' | 'success' | 'warning' | 'error', message: string): void {
  if (app.open) toast(kind, message, kind === 'error' ? 6000 : 3600);
  else notify(kind, message);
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

  const format = activeDialogueFormat();
  const walker = hostDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue || '';
    if (HAS_TAG.test(text)) targets.push(node as Text);
    node = walker.nextNode();
  }

  for (const textNode of targets) {
    const source = textNode.nodeValue || '';
    // 用和小手机同一套解析（认 i-tts、全角竖线、大小写、漏引号…），只换标签本身，译文留在正文里
    const lines = parseDialogue(source, format);
    if (!lines.length) continue;
    let out = '';
    let cursor = 0;
    let changed = false;
    for (const line of lines) {
      const range = tagRangeOf(source, line);
      if (range.start < cursor) continue;
      out += source.slice(cursor, range.start);
      out += waveMarkup({ role: line.role, emotion: line.emotion, text: line.text });
      cursor = range.end;
      changed = true;
    }
    if (!changed) continue;
    out += source.slice(cursor);
    const holder = hostDocument.createElement('span');
    holder.innerHTML = out;
    textNode.parentNode?.replaceChild(holder, textNode);
  }

  root.dataset.vvDone = `${root.textContent?.length || 0}:${root.innerHTML.length}`;
}

/** 把 `<sfx>名字|轻</sfx>` / `<ambience>名字</ambience>` 换成可以点的音效小按钮 */
function decorateSounds(root: HTMLElement): void {
  if (!enabled()) return;
  const mark = (): string =>
    `${root.querySelectorAll('.vv-sfx').length}:${/<(?:sfx|ambience)\b/i.test(root.textContent || '') ? 1 : 0}`;
  if (root.dataset.vvSfxMark === mark()) return;

  const walker = hostDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue || '';
    if (/<(?:sfx|ambience)\b/i.test(text)) targets.push(node as Text);
    node = walker.nextNode();
  }
  for (const textNode of targets) {
    const source = textNode.nodeValue || '';
    const tags = parseSounds(source);
    if (!tags.length) continue;
    let out = '';
    let cursor = 0;
    for (const tag of tags) {
      if (tag.index < cursor) continue;
      out += escapeHtml(source.slice(cursor, tag.index));
      const label = tag.stop ? '停' : tag.name;
      const title = tag.stop
        ? '停掉现在的氛围音'
        : `${tag.kind === 'ambience' ? '氛围音' : '音效'}：${tag.name}${tag.strength ? ` · ${tag.strength}` : ''}（点一下听）`;
      out +=
        `<button type="button" class="vv-sfx${tag.stop ? ' is-stop' : ''}" data-vv-sfx="${escapeAttr(tag.name)}"` +
        ` data-vv-sfx-kind="${tag.kind}" data-vv-sfx-strength="${escapeAttr(tag.strength)}"` +
        ` data-vv-sfx-stop="${tag.stop ? '1' : ''}" title="${escapeAttr(title)}">` +
        `<span class="vv-sfx-icon" aria-hidden="true">${tag.stop ? '◼' : '♪'}</span>` +
        `<span class="vv-sfx-text">${escapeHtml(label)}</span></button>`;
      cursor = tag.index + tag.raw.length;
    }
    out += escapeHtml(source.slice(cursor));
    const holder = hostDocument.createElement('span');
    holder.innerHTML = out;
    textNode.parentNode?.replaceChild(holder, textNode);
  }
  root.dataset.vvSfxMark = mark();
}

/** 只处理 AI 楼；跳过 user 楼、便签、正在编辑的楼层 */
function isStoryTextNode(node: Element): boolean {
  const mes = node.closest('.mes') as HTMLElement | null;
  if (!mes) return false;
  if (mes.getAttribute('is_user') === 'true' || mes.classList.contains('is_user')) return false;
  if (mes.getAttribute('is_system') === 'true') return false;
  if (node.closest('.mes_reasoning, pre, code, #curEditTextarea, textarea, .vv-json')) return false;
  return true;
}

function decorateAll(): void {
  if (!enabled()) return;
  const chat = hostDocument.querySelector('#chat');
  if (!chat) return;
  chat.querySelectorAll('.mes_text').forEach((node) => {
    const host = node as HTMLElement;
    if (!isStoryTextNode(host)) return;
    decorateNode(host);
    decorateSounds(host);
  });
  ensureMessageButtons();
}

/* ── 提前生成 / 预读下一句（§7-F5/F6，照 player.js 的 prepare / makeAhead） ── */

/**
 * 提前生成：把这一楼的台词先做出来（优先级 5），**几条一起发**（受队列的引擎并发限制）。
 * 跳过没绑音色的角色，别浪费请求；`generating` 里有的不重复发。
 */
async function prefetchLines(lines: LineRef[]): Promise<void> {
  if (!prefetchOn() || !lines.length) return;
  const todo: LineRef[] = [];
  for (const line of lines) {
    const key = keyOf(line);
    if (ready.has(key) || generating.has(key)) continue;
    if (!voiceStatus(line.role).ready) continue;
    todo.push(line);
  }
  if (!todo.length) return;
  const width = Math.max(1, Math.min(4, Number(getSettings().general.concurrency) || 2));
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < todo.length) {
      if (!enabled()) return;
      const line = todo[cursor++];
      const key = keyOf(line);
      generating.add(key);
      setState(key, 'generating');
      try {
        await synthesize({ role: line.role, text: line.text, emotion: line.emotion, priority: 5 });
        ready.add(key);
        setState(key, played.has(key) ? 'played' : 'ready');
      } catch {
        /* 这一句做不出来就算了，别打断别的 */
        setState(key, ready.has(key) ? 'ready' : 'ungenerated');
      } finally {
        generating.delete(key);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, todo.length) }, () => worker()));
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
  playToken++;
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
  // 连点两句时，只有**最后一次点击**能真正建音轨，否则两个 <audio> 会同时念
  const token = ++playToken;
  generating.add(key);
  setState(key, 'generating');
  try {
    const result = await synthesize({ role: line.role, text: line.text, emotion: line.emotion, priority: 10 });
    ready.add(key);
    generating.delete(key);
    if (token !== playToken) return;
    audioUrl = URL.createObjectURL(result.blob);
    audio = new Audio(audioUrl);
    // 角色音量是**播放增益**（和小手机一致），不进引擎参数、不影响缓存
    const gain = Number(findRole(line.role)?.volume ?? 1);
    audio.volume = Number.isFinite(gain) && gain > 0 ? Math.min(1, gain) : 1;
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
    console.warn('[voice] 正文配音失败', message);
    button.title = `配音失败：${message}`;
    report('error', `配音失败：${message}`);
  }
}

/* ── 音效：独立音轨，不打断正在念的台词（§6.9 G2/G4） ────────────────── */

/** 每个名字上次播的是哪条（多版本随机时排除它，别每次都一样） */
const lastSound = new Map<string, string>();
let sfxAudio: HTMLAudioElement | null = null;
let bedAudio: HTMLAudioElement | null = null;
let bedUrl = '';
let bedName = '';
let dotTimer: ReturnType<typeof setTimeout> | null = null;

function clearSfx(): void {
  if (sfxAudio) {
    try {
      sfxAudio.pause();
    } catch {
      /* ignore */
    }
    sfxAudio = null;
  }
}

async function playSfx(name: string, kind: 'sfx' | 'ambience' = 'sfx', strength: '' | '轻' | '重' = ''): Promise<void> {
  const wanted = String(name || '').trim();
  if (!wanted) return;
  try {
    const rows = await listSounds();
    const picked = pickSound(rows, wanted, { kind, strength, last: lastSound.get(wanted) });
    if (!picked) {
      report('warning', `音效库里没有「${wanted}」：去音效页导入，或者用「现场生成」做一个`);
      return;
    }
    lastSound.set(wanted, picked.id);
    const { rate, gain } = variation(strength);
    const url = URL.createObjectURL(picked.blob);
    const track = new Audio(url);
    track.playbackRate = rate;
    track.volume = gain;
    track.onended = () => URL.revokeObjectURL(url);
    track.onerror = () => URL.revokeObjectURL(url);
    if (kind === 'ambience') {
      // 氛围音：当底子循环放着；同名再来就先停旧的
      if (bedAudio) stopAmbience(300);
      bedAudio = track;
      bedUrl = url;
      bedName = picked.name;
      track.loop = true;
      track.volume = Math.min(1, gain * 0.7);
      void track.play().catch(() => undefined);
      scheduleDots();
      report('info', `氛围音：${picked.name}（用 <ambience>停</ambience> 或再点一次停）`);
      return;
    }
    clearSfx();
    sfxAudio = track;
    await track.play().catch(() => undefined);
  } catch (error) {
    console.warn('[voice] 播音效失败', error);
    report('error', `播音效失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 点缀：只从**这个氛围音名下**的 dot 版本里挑，8–25 秒随机一个 */
function scheduleDots(): void {
  if (dotTimer) clearTimeout(dotTimer);
  if (!bedAudio) return;
  const delay = 8000 + Math.random() * 17000;
  dotTimer = setTimeout(() => {
    dotTimer = null;
    if (!bedAudio) return;
    void (async () => {
      try {
        const rows = await listSounds();
        const dots = findSounds(rows, bedName, 'ambience').filter((row) => row.layer === 'dot');
        if (dots.length) {
          const pick = dots[Math.floor(Math.random() * dots.length)];
          const { rate, gain } = variation(pick.strength);
          const url = URL.createObjectURL(pick.blob);
          const track = new Audio(url);
          track.playbackRate = rate;
          track.volume = Math.min(1, gain * 0.9);
          track.onended = () => URL.revokeObjectURL(url);
          void track.play().catch(() => undefined);
        }
      } catch {
        /* 放不出来就算了，别打断底子 */
      }
      scheduleDots();
    })();
  }, delay);
}

/** 停氛围音（带一点淡出，别硬切） */
function stopAmbience(fadeMs = 800): void {
  if (dotTimer) {
    clearTimeout(dotTimer);
    dotTimer = null;
  }
  const track = bedAudio;
  bedAudio = null;
  bedName = '';
  if (track) {
    const start = Date.now();
    const from = track.volume;
    const timer = setInterval(() => {
      const left = Math.max(0, 1 - (Date.now() - start) / fadeMs);
      track.volume = Math.max(0, from * left);
      if (left <= 0) {
        clearInterval(timer);
        try {
          track.pause();
        } catch {
          /* ignore */
        }
        URL.revokeObjectURL(bedUrl);
        bedUrl = '';
      }
    }, 60);
  }
}

function onClick(event: MouseEvent): void {
  if (!enabled()) return;
  const target = event.target as HTMLElement | null;
  if (!target?.closest) return;

  // 楼层尾部的「配音」按钮 → 手动标注这一楼
  const voice = target.closest('.vv-mes-voice') as HTMLButtonElement | null;
  if (voice) {
    event.preventDefault();
    event.stopPropagation();
    if (voice.disabled) return;
    const mesid = Number(voice.dataset.vvMesVoice);
    if (!Number.isInteger(mesid) || mesid < 0) return;
    const text = String(ctxOf()?.chat?.[mesid]?.mes || '');
    if (hasTags(text)) {
      // 已经标过：不再花一次模型调用
      decorateAll();
      report('info', '这一楼已经配过音，点声波就能听；要重标用设置里的「整篇重标」');
      return;
    }
    void annotateMessage(mesid);
    return;
  }

  // 音效小按钮 → 从音效库里播（氛围音循环 + 点缀）
  const sfx = target.closest('.vv-sfx') as HTMLElement | null;
  if (sfx) {
    event.preventDefault();
    event.stopPropagation();
    if (sfx.dataset.vvSfxStop === '1') {
      stopAmbience();
      report('info', '氛围音停了');
      return;
    }
    const kind = sfx.dataset.vvSfxKind === 'ambience' ? 'ambience' : 'sfx';
    const strength = (sfx.dataset.vvSfxStrength || '') as '' | '轻' | '重';
    void playSfx(sfx.dataset.vvSfx || '', kind, strength);
    return;
  }

  const button = target.closest('.vv-wave[data-vv-play]') as HTMLElement | null;
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  void playLine(button);
}

/* ── 挂载 / 卸载 ───────────────────────────────────────────────────── */

let observer: MutationObserver | null = null;
let decorateTimer: ReturnType<typeof setTimeout> | null = null;
let hooked = false;
let hookOff: (() => void) | null = null;
let lastEnabled = false;
/** 上一次生效的台词格式：格式变了也要重画（原来只有开关翻转才重画） */
let lastFormat = '';

/** messageFormatter 钩子：支持自定义格式（带 {译文} 的那种） */
function attachFormatter(): void {
  const ctx = getSTContext();
  const formatter = (ctx as any)?.messageFormatter;
  if (!formatter?.addHook) return;
  try {
    const off = formatter.addHook((text: string, meta: any) => {
      if (meta?.isUser || meta?.isReasoning) return text;
      const format = activeDialogueFormat();
      // 配音关掉时：标签换成"只留译文"，正文里不留 <tts> 这种字样（小手机 plainDialogue 的做法）
      if (!enabled()) return plainDialogue(text, format);
      const lines: DialogueLine[] = parseDialogue(text, format);
      if (!lines.length) return text;
      let out = '';
      let at = 0;
      for (const line of lines) {
        out += text.slice(at, line.start);
        // 译文继续显示（读者要看的本来就是它），声波接在后面；自由正文里 tagOnly 的前文已经在正文里
        if (!line.tagOnly && line.translation) out += `“${escapeHtml(line.translation)}” `;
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
  lastEnabled = enabled();
  lastFormat = activeDialogueFormat();
  attachFormatter();
  hookAuto();
  hostDocument.addEventListener('click', onClick, true);
  // 宿主每改一点 DOM 都会回调：攒 120ms 再统一处理，别一条消息打几十次
  observer = new MutationObserver(() => {
    if (decorateTimer) return;
    decorateTimer = setTimeout(() => {
      decorateTimer = null;
      decorateAll();
    }, 120);
  });
  observer.observe(hostDocument.body, { childList: true, subtree: true });
  decorateAll();
}

export function detachStory(): void {
  hostDocument.removeEventListener('click', onClick, true);
  observer?.disconnect();
  observer = null;
  if (decorateTimer) {
    clearTimeout(decorateTimer);
    decorateTimer = null;
  }
  if (hookOff) hookOff();
  hookOff = null;
  hooked = false;
  stopAudio();
  clearSfx();
  stopAmbience(0);
}

/** 让酒馆按 message.mes 重画每一楼（切开关、换格式之后要重来一遍才干净） */
function rerenderChat(): boolean {
  const ctx = ctxOf();
  if (typeof ctx?.updateMessageBlock !== 'function') return false;
  const chat: any[] = Array.isArray(ctx?.chat) ? ctx.chat : [];
  chat.forEach((_message, mesid) => {
    if (!isAiMessage(mesid)) return;
    try {
      ctx.updateMessageBlock(mesid, chat[mesid]);
    } catch {
      /* 版本不认就当没这回事 */
    }
  });
  return true;
}

/** 设置里改了开关 / 格式之后，立刻按新状态重刷一遍正文 */
export function refreshStory(): void {
  const now = enabled();
  const format = activeDialogueFormat();
  const formatChanged = format !== lastFormat;
  const flipped = now !== lastEnabled;
  lastFormat = format;
  if (flipped) lastEnabled = now;
  if (flipped || formatChanged) {
    // 开关或台词格式变了：先让酒馆按原始正文重画，再决定要不要重新注入
    if (!rerenderChat() && !now) restorePlain();
  }
  hostDocument.querySelectorAll('.mes_text').forEach((node) => {
    delete (node as HTMLElement).dataset.vvDone;
    delete (node as HTMLElement).dataset.vvSfxMark;
  });
  if (!now) {
    hostDocument.querySelectorAll('.vv-mes-voice').forEach((node) => node.remove());
    // 顶一下重画：有的版本 updateMessageBlock 是异步渲染
    if (flipped || formatChanged) {
      setTimeout(() => {
        if (!enabled()) restorePlain();
      }, 260);
    }
    return;
  }
  decorateAll();
  // 只有开关/格式真的变了才需要补一遍（宿主那边是异步重画的）
  if (flipped || formatChanged) {
    setTimeout(() => {
      if (enabled()) decorateAll();
    }, 260);
  }
}

/** 兜底：把已经注入的按钮换回纯文字（正文看起来和原来一样） */
function restorePlain(): void {
  hostDocument.querySelectorAll('.vv-wave[data-vv-play]').forEach((node) => {
    const el = node as HTMLElement;
    const span = hostDocument.createElement('span');
    span.textContent = el.dataset.vvText || '';
    el.replaceWith(span);
  });
  hostDocument.querySelectorAll('.vv-sfx').forEach((node) => {
    const el = node as HTMLElement;
    const span = hostDocument.createElement('span');
    span.textContent = el.dataset.vvSfx || '';
    el.replaceWith(span);
  });
  hostDocument.querySelectorAll('.vv-mes-voice').forEach((node) => node.remove());
  hostDocument.querySelectorAll('.mes_text').forEach((node) => {
    delete (node as HTMLElement).dataset.vvDone;
    delete (node as HTMLElement).dataset.vvSfxMark;
  });
}

export function storyStatus(): { enabled: boolean; hooked: boolean; observing: boolean } {
  return { enabled: enabled(), hooked, observing: !!observer };
}

/** 给手机调试用：手动跑一次注入 */
export function decorateNow(): number {
  decorateAll();
  return hostDocument.querySelectorAll('.vv-wave[data-vv-play]').length;
}

/* ── 手动给楼层配音（用户 2026-12-12 定案） ───────────────────────────────
   流程：正文写完 → 用户点这一楼的「配音」→ 发一次请求（柏宝绘接口）让模型
   把**音频标记 + 音效标记**一起插进正文 → 写回楼层 → decorate → 用户点声波播放。
   「自动配音」（回复完自动跑这一步）和「自动对接 TTS」（标完自动合成）都是可选开关，
   永远不把规则塞进正常聊天请求（不做"随正文一起输出"）。 */

function ctxOf(): any {
  return getSTContext() as any;
}

/** 这一楼是不是可以配音的 AI 楼 */
function isAiMessage(mesid: number): boolean {
  const message = ctxOf()?.chat?.[mesid];
  return !!message && message.is_user !== true && String(message.mes || '').trim().length > 0;
}

function hasTags(text: string): boolean {
  return HAS_TAG.test(text);
}

/** 把标注过的标记全部去掉，还原成模型当初看到的正文（整篇重标用） */
function stripTags(text: string): string {
  return String(text || '')
    .replace(/<i?tts[^>]*>[\s\S]*?<\/i?tts>/g, '')
    .replace(/<(sfx|ambience)[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function messageButton(mesid: number): HTMLButtonElement | null {
  return hostDocument.querySelector<HTMLButtonElement>(`.vv-mes-voice[data-vv-mes-voice="${mesid}"]`);
}

/** 每条 AI 楼尾部挂一个「配音」小按钮（手动入口） */
function ensureMessageButtons(): void {
  if (!enabled()) return;
  const chat: any[] = Array.isArray(ctxOf()?.chat) ? ctxOf().chat : [];
  const list = hostDocument.querySelectorAll('#chat .mes');
  list.forEach((element) => {
    const mesid = Number((element as HTMLElement).getAttribute('mesid'));
    if (!Number.isInteger(mesid) || mesid < 0) return;
    if (!isAiMessage(mesid)) return;
    const host = element.querySelector('.mes_text');
    if (!host) return;
    const tagged = hasTags(String(chat[mesid]?.mes || ''));
    const found = element.querySelector('.vv-mes-voice') as HTMLButtonElement | null;
    const label = tagged ? '已配音' : '配音';
    const title = tagged
      ? '这一楼已经标过配音：点声波就能听；要重新标用设置里的「整篇重标」'
      : '给这一楼配音：让模型把台词和音效标进正文，然后就能一句句点着听';
    if (found) {
      // 已经挂上了：只同步文案和状态，不再插入一次
      if (!found.disabled) {
        if (found.textContent !== label) found.textContent = label;
        if (found.title !== title) found.title = title;
        found.classList.toggle('is-done', tagged);
      }
      return;
    }
    const button = hostDocument.createElement('button');
    button.type = 'button';
    button.className = tagged ? 'vv-mes-voice is-done' : 'vv-mes-voice';
    button.dataset.vvMesVoice = String(mesid);
    button.textContent = label;
    button.title = title;
    host.parentElement?.insertBefore(button, host.nextSibling);
  });
}

/** 把标注结果写回楼层（正文 + 当前 swipe），再让 DOM 跟上 */
async function writeBack(ctx: any, mesid: number, message: any, text: string): Promise<void> {
  message.mes = text;
  // 只改 mes 的话，同一楼左右滑一下又变回没标注的那份
  const swipe = Number(message.swipe_id);
  if (Number.isInteger(swipe) && Array.isArray(message.swipes) && swipe >= 0 && swipe < message.swipes.length) {
    message.swipes[swipe] = text;
  }
  try {
    await ctx.saveChat?.();
  } catch (error) {
    console.warn('[voice] saveChat 失败', error);
  }
  try {
    ctx.updateMessageBlock?.(mesid, message);
  } catch {
    /* 有的版本签名不同，忽略 */
  }
}

function refreshFloorDom(mesid: number, text: string): HTMLElement | null {
  const host = hostDocument.querySelector<HTMLElement>(`#chat .mes[mesid="${mesid}"] .mes_text`);
  if (!host) return null;
  // 酒馆重画时如果原样吐出了标记文字，就保住它自己的排版（斜体、引用都还在）；
  // 如果标记被当 HTML 吃掉了，就只能铺纯文本，否则正文就丢了。
  const kept = (host.textContent || '').includes('<tts') || host.innerHTML.includes('&lt;tts');
  if (!kept) host.textContent = text;
  delete host.dataset.vvDone;
  delete host.dataset.vvSfxMark;
  decorateNode(host);
  decorateSounds(host);
  return host;
}

/** 手动配音：标这一楼 → 写回楼层 → 立刻 decorate（点了就能播） */
async function annotateMessage(mesid: number, options: { auto?: boolean; force?: boolean } = {}): Promise<boolean> {
  const ctx = ctxOf();
  const message = ctx?.chat?.[mesid];
  if (!message) {
    console.warn('[voice] 找不到这一楼', mesid);
    return false;
  }
  const raw = String(message.mes || '');
  if (!raw.trim()) return false;
  if (hasTags(raw) && !options.force) {
    // 已经标过了：不再花一次模型调用
    if (!options.auto) decorateAll();
    return true;
  }
  const storyText = options.force ? stripTags(raw) : raw;
  if (!storyText.trim()) {
    report('warning', '这一楼去掉配音标记之后没有正文了，跳过');
    return false;
  }

  const button = messageButton(mesid);
  if (button) {
    button.disabled = true;
    button.textContent = '标注中…';
  }
  try {
    const [{ annotateReply }, rules, sounds] = await Promise.all([import('./model'), import('./promptRules'), import('./sounds')]);
    const table = rules.loadRules();
    const rulesText = [table.fish, table.s1, table.drama, table.mini, table.eleven].filter(Boolean).join('\n');
    // 音效白名单：只让模型从**音效库里已有的名字**里挑。库里有几个就发几个，不截断。
    let soundNames: string[] = [];
    try {
      const rows = await sounds.listSounds();
      soundNames = [...new Set(rows.map((row) => String(row.name || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    } catch {
      soundNames = [];
    }
    const result = await annotateReply(storyText, {
      format: activeDialogueFormat(),
      rulesText,
      channel: getSettings().general.storyChannel === 'main' ? 'main' : 'sub',
      soundNames,
    });
    await writeBack(ctx, mesid, message, result.text);
    const host = refreshFloorDom(mesid, result.text);
    if (button) {
      button.disabled = false;
      button.textContent = '已配音';
      button.classList.add('is-done');
      button.title = '这一楼已经标过配音：点声波就能听；要重新标用设置里的「整篇重标」';
    }
    if (host) {
      const lines: LineRef[] = [...host.querySelectorAll<HTMLElement>('.vv-wave[data-vv-play]')].map((node) => ({
        role: node.dataset.vvRole || '',
        emotion: node.dataset.vvEmotion || '',
        text: node.dataset.vvText || '',
      }));
      const waves = lines.length;
      const sfxCount = host.querySelectorAll('.vv-sfx').length;
      if (!batchQuiet) {
        if (waves || sfxCount) {
          report('success', `第 ${mesid + 1} 楼标好了：${waves} 句台词${sfxCount ? ` · ${sfxCount} 个音效` : ''}`);
        } else {
          report('warning', '模型没标出任何台词：检查正文格式是不是和设置里的台词格式一致');
        }
      }
      // 手动点的：顺手把台词提前做出来（自动模式下看「自动对接 TTS」开关）
      if (lines.length && (autoTtsOn() || !options.auto)) void prefetchLines(lines);
    }
    return true;
  } catch (error) {
    const message2 = error instanceof Error ? error.message : String(error);
    console.warn('[voice] 配音标注失败', message2);
    if (button) {
      button.disabled = false;
      button.textContent = hasTags(String(message.mes || '')) ? '已配音' : '配音';
    }
    report('error', `配音失败：${message2}`);
    return false;
  }
}

/* ── 批量配音：最近 N 楼 / 整篇（用户 2026-12-12 要的） ───────────────── */

export interface BatchProgress {
  done: number;
  total: number;
  /** 正在处理哪一楼（-1 = 还没开始） */
  mesid: number;
  ok: number;
  skip: number;
  fail: number;
  running: boolean;
}

let batchRunning = false;
let batchStopFlag = false;
/** 批量跑的时候别一楼一条成功提示，最后统一报一次 */
let batchQuiet = false;

/**
 * 给最近的 N 楼配音（`count = 0` 就是整篇）。
 * - 已经标过的楼默认**跳过**（不重复花钱）；
 * - `force = true` 时先摘掉旧标记再重标（"整篇重标"）；
 * - 一楼失败不影响后面，最后把结果报出来。
 */
export async function annotateRecent(count = 0, onProgress?: (progress: BatchProgress) => void, force = false): Promise<BatchProgress> {
  const ctx = ctxOf();
  const chat: any[] = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const ids: number[] = [];
  for (let index = chat.length - 1; index >= 0; index--) {
    if (!isAiMessage(index)) continue;
    ids.push(index);
    if (count > 0 && ids.length >= count) break;
  }
  ids.reverse();
  const progress: BatchProgress = { done: 0, total: ids.length, mesid: -1, ok: 0, skip: 0, fail: 0, running: true };
  if (!ids.length) {
    progress.running = false;
    report('warning', '聊天里还没有可配音的 AI 楼');
    return progress;
  }
  if (batchRunning) {
    progress.running = false;
    report('warning', '上一批还没跑完，先等一下');
    return progress;
  }
  batchRunning = true;
  batchQuiet = true;
  try {
    for (const mesid of ids) {
      if (batchStopFlag) break;
      progress.mesid = mesid;
      onProgress?.({ ...progress });
      if (hasTags(String(chat[mesid]?.mes || '')) && !force) {
        progress.skip++;
        progress.done++;
        onProgress?.({ ...progress });
        continue;
      }
      const ok = await annotateMessage(mesid, { force });
      if (ok) progress.ok++;
      else progress.fail++;
      progress.done++;
      onProgress?.({ ...progress });
    }
  } finally {
    batchStopFlag = false;
    batchRunning = false;
    batchQuiet = false;
    progress.running = false;
    onProgress?.({ ...progress });
  }
  report(
    progress.fail ? 'warning' : 'success',
    `批量配音结束：成功 ${progress.ok} 楼${progress.skip ? ` · 跳过 ${progress.skip}（已经标过）` : ''}${progress.fail ? ` · 失败 ${progress.fail}` : ''}`,
  );
  return progress;
}

/** 叫停正在跑的批量（这一楼做完就停） */
export function cancelBatch(): void {
  batchStopFlag = true;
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
      void annotateMessage(mesid, { auto: true });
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

export { ensureMessageButtons, playSfx, refreshFloorDom };
