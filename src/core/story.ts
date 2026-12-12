import { getSTContext, hostDocument, hostWindow, notify } from './env';
import { activeDialogueFormat, getSettings } from './settings';
import { knownFormats, dialogueProblems, parseDialogue, plainDialogue, tagRangeOf, translationShownBefore, type DialogueLine } from './protocol';
import { findSounds, listSounds, parseSounds, pickSound, variation, type SoundTag } from './sounds';
import { voiceEffect } from './voiceFx';
import { cacheHas } from './cache';
import { findRole, peekKey, synthesize, voiceStatus } from './tts';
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
 * 手动标注（用户 2026-12-12 定案）：正文写完 → 点这一楼的「标注台词」→ 发一次请求（柏宝绘接口）
 * 让模型把**台词标记 + 音效标记**一起插进正文 → 写回楼层 → decorate → 点声波播放（生成配音）。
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
  // 8 态：没绑定音色显示成"未绑定"，点击会提示去角色页选音色
  const state = !voiceStatus(line.role).ready
    ? 'unbound'
    : playingKey === key
      ? 'playing'
      : generating.has(key)
        ? 'generating'
        : played.has(key)
          ? 'played'
          : ready.has(key)
            ? 'ready'
            : 'ungenerated';
  const { effect } = voiceEffect(line.emotion);
  const fx = effect === 'inner' ? '心声' : effect === 'phone' ? '电话' : '';
  const label = `${fx ? `${fx} · ` : ''}${line.role}：${line.text}`;
  const still = getSettings().general.waveMotion === false ? ' is-still' : '';
  return (
    `<button type="button" class="vv-wave${still}" data-vv-play="1" data-vv-role="${escapeAttr(line.role)}"` +
    ` data-vv-emotion="${escapeAttr(line.emotion)}" data-vv-text="${escapeAttr(line.text)}"` +
    ` data-vv-fx="${effect}"` +
    ` data-vv-key="${escapeAttr(key)}" data-vv-state="${state}" title="${escapeAttr(label)}"` +
    ` aria-busy="${state === 'generating' ? 'true' : 'false'}">` +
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
      const prefix = source.slice(cursor, range.start);
      out += prefix;
      // 4 段写法（角色|情绪|译文|原文）的译文在标签里，正文前面没有就补一句给人看
      if (line.translationFromTag && !translationShownBefore(prefix, line.translation)) {
        out += `“${escapeHtml(line.translation)}” `;
      }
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
  // v0.3.0：隐藏楼（is_system）也要装饰（用户 2026-12-13 要的），不再拦它
  if (node.closest('.mes_reasoning, pre, code, #curEditTextarea, textarea, .vv-json')) return false;
  return true;
}

/**
 * 用「当前格式 → 内置默认 → 旧格式」逐个试，哪个能读出句子就用哪个：
 * 换过格式、或楼层是别的预设写的，也不至于完全读不出来。
 */
function parseWithKnownFormats(raw: string, format: string): DialogueLine[] {
  for (const candidate of knownFormats(format)) {
    const lines = parseDialogue(raw, candidate);
    if (lines.length) return lines;
  }
  return [];
}

/** 从缓存点亮"可播放"（每层楼一次，别每帧都查 IDB） */
async function warmStates(host: HTMLElement): Promise<void> {
  const nodes = [...host.querySelectorAll<HTMLElement>('.vv-wave[data-vv-play]')].slice(0, 80);
  for (const node of nodes) {
    const key = node.dataset.vvKey || '';
    const text = node.dataset.vvText || '';
    if (!key || !text) continue;
    if (ready.has(key) || played.has(key) || generating.has(key)) continue;
    if (!voiceStatus(node.dataset.vvRole || '').ready) continue;
    try {
      const cacheKey = await peekKey({ role: node.dataset.vvRole || '', text, emotion: node.dataset.vvEmotion || '' });
      if (!cacheKey) continue;
      if (await cacheHas(cacheKey)) {
        ready.add(key);
        if (node.dataset.vvState === 'ungenerated') node.dataset.vvState = 'ready';
      }
    } catch {
      /* 查不到就当没生成过 */
    }
  }
}

/** 渲染节流：DOM 变化、事件回调都走这里，40ms 内只画一次 */
let renderTimer: ReturnType<typeof setTimeout> | null = null;

function queueRender(delay = 40): void {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    decorateAll();
  }, delay);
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
    if (host.dataset.vvWarmed !== '1' && host.querySelector('.vv-wave[data-vv-play]')) {
      host.dataset.vvWarmed = '1';
      void warmStates(host);
    }
  });
  ensureMessageButtons();
  syncPlayButton();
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
    const general = getSettings().general;
    const busGain = kind === 'ambience' ? general.ambienceVolume : general.sfxVolume;
    const url = URL.createObjectURL(picked.blob);
    const track = new Audio(url);
    track.playbackRate = rate;
    track.volume = Math.min(1, Math.max(0, gain * (Number.isFinite(busGain) ? busGain : 0.8)));
    track.onended = () => URL.revokeObjectURL(url);
    track.onerror = () => URL.revokeObjectURL(url);
    if (kind === 'ambience') {
      // 氛围音：当底子循环放着；同名再来就先停旧的
      if (bedAudio) stopAmbience(300);
      bedAudio = track;
      bedUrl = url;
      bedName = picked.name;
      track.loop = true;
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

  // 楼层尾部的「整楼」按钮 → 从这一楼开头念下去 / 暂停 / 继续
  const play = target.closest('.vv-mes-play') as HTMLElement | null;
  if (play) {
    event.preventDefault();
    event.stopPropagation();
    const mesid = Number(play.dataset.vvMesPlay);
    if (Number.isInteger(mesid) && mesid >= 0) togglePlayback(mesid);
    return;
  }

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
      report('info', '这一楼已经标注过，点声波就能听；要重标用设置里的「整篇重标」');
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
  // 单句点播优先：整楼正在念就先把整楼停下，别两条音轨打架
  stopPlayback(true);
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
        const prefix = text.slice(at, line.start);
        out += prefix;
        // 译文继续显示（读者要看的本来就是它），声波接在后面；自由正文里 tagOnly 的前文已经在正文里
        if (line.translationFromTag) {
          if (!translationShownBefore(prefix, line.translation)) out += `“${escapeHtml(line.translation)}” `;
        } else if (!line.tagOnly && line.translation) {
          out += `“${escapeHtml(line.translation)}” `;
        }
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

/** 宿主事件：切聊天 / 编辑 / 删除 / 生成结束都要重画（照小手机 index.js 的订阅表） */
const eventOff: Array<() => void> = [];

function hookEvents(): void {
  const ctx = ctxOf();
  const source = ctx?.eventSource;
  const types = ctx?.eventTypes;
  if (!source?.on || !types) return;
  const names = [
    'CHAT_CHANGED',
    'MESSAGE_EDITED',
    'MESSAGE_UPDATED',
    'MESSAGE_DELETED',
    'MESSAGE_SWIPED',
    'GENERATION_ENDED',
    'CHARACTER_MESSAGE_RENDERED',
  ];
  for (const name of names) {
    const value = types[name];
    if (typeof value !== 'string') continue;
    const handler = (): void => {
      if (name === 'CHAT_CHANGED') {
        // 换聊天：停播、停氛围音，状态灯从头再来
        stopPlayback(true);
        clearSfx();
        stopAmbience(300);
        ready.clear();
        played.clear();
        generating.clear();
        hostDocument.querySelectorAll('.mes_text').forEach((node) => {
          delete (node as HTMLElement).dataset.vvWarmed;
        });
      }
      queueRender(name === 'CHAT_CHANGED' ? 80 : 40);
    };
    try {
      const off = source.on(value, handler);
      eventOff.push(typeof off === 'function' ? off : () => source.removeListener?.(value, handler));
    } catch {
      /* 这个版本没有这个事件，跳过 */
    }
  }
}

export function attachStory(): void {
  if (observer) return;
  lastEnabled = enabled();
  lastFormat = activeDialogueFormat();
  attachFormatter();
  hookAuto();
  hookEvents();
  hostDocument.addEventListener('click', onClick, true);
  // 宿主每改一点 DOM 都会回调：攒 40ms 再统一处理，别一条消息打几十次
  observer = new MutationObserver(() => queueRender(40));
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
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }
  for (const off of eventOff.splice(0)) {
    try {
      off();
    } catch {
      /* ignore */
    }
  }
  if (hookOff) hookOff();
  hookOff = null;
  hooked = false;
  stopPlayback(true);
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
    delete (node as HTMLElement).dataset.vvWarmed;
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

/* ── 整楼播放器（照小手机 DialoguePlayer 裁一版） ─────────────────────────
   一条队列：台词 + （可选）台词之间的正文当旁白。
   一句播完自动下一句，播放前把"上一句结束 → 本句开始"之间的音效放掉。
   暂停/继续只作用于当前这一句的 <audio>；停下会作废令牌，迟到的结果不再播。 */

type PlayPhase = 'idle' | 'generating' | 'playing' | 'paused';

interface QueueItem {
  role: string;
  emotion: string;
  text: string;
  kind: 'line' | 'narration';
  /** 这一句开始之前要放的音效（上一句结束到本句开始之间的标记） */
  sounds: SoundTag[];
}

interface Session {
  mesid: number;
  queue: QueueItem[];
  index: number;
  phase: PlayPhase;
  token: number;
  waiters: Array<() => void>;
}

const NARRATOR = '旁白';
let session: Session | null = null;
let sessionToken = 0;
let sessionAudio: HTMLAudioElement | null = null;
let sessionUrl = '';

function sessionAlive(token: number): boolean {
  return !!session && session.token === token;
}

function clearSessionAudio(): void {
  if (sessionAudio) {
    try {
      sessionAudio.pause();
    } catch {
      /* ignore */
    }
    sessionAudio = null;
  }
  if (sessionUrl) {
    URL.revokeObjectURL(sessionUrl);
    sessionUrl = '';
  }
}

/** 正文切段当旁白：去标签、按句末标点打包成 ≤220 字的小段 */
export function narrationPieces(text: string): string[] {
  const clean = String(text || '')
    .replace(/<(?:i-img|img|sfx|ambience|bgm|outfit|iphonie)\b[^>]*>[\s\S]*?<\/[^>]+>/gi, ' ')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];
  const sentences = clean.split(/(?<=[。！？；…!?;])\s*/).filter(Boolean);
  const out: string[] = [];
  let buffer = '';
  for (const sentence of sentences) {
    if (sentence.length > 220) {
      if (buffer) {
        out.push(buffer);
        buffer = '';
      }
      for (let at = 0; at < sentence.length; at += 220) out.push(sentence.slice(at, at + 220));
      continue;
    }
    if (buffer && buffer.length + sentence.length > 220) {
      out.push(buffer);
      buffer = '';
    }
    buffer += sentence;
  }
  if (buffer) out.push(buffer);
  return out.slice(0, 200);
}

function narrationOn(): boolean {
  return getSettings().general.storyNarration === true;
}

function roleGain(role: string): number {
  const gain = Number(findRole(role)?.volume ?? 1);
  return Number.isFinite(gain) && gain > 0 ? Math.min(1, gain) : 1;
}

/** 这一楼要念的队列：台词 + 旁白（旁白默认关） */
function queueFor(mesid: number): QueueItem[] {
  const raw = String(ctxOf()?.chat?.[mesid]?.mes || '');
  if (!raw.trim()) return [];
  const lines = parseWithKnownFormats(raw, activeDialogueFormat());
  const items: QueueItem[] = [];
  if (!lines.length) {
    if (narrationOn()) for (const piece of narrationPieces(raw)) items.push({ role: NARRATOR, emotion: '', text: piece, kind: 'narration', sounds: [] });
    return items;
  }
  let cursor = 0;
  for (const line of lines) {
    const gap = raw.slice(cursor, line.start);
    const sounds = parseSounds(gap);
    if (narrationOn()) {
      for (const piece of narrationPieces(gap)) items.push({ role: NARRATOR, emotion: '', text: piece, kind: 'narration', sounds: [] });
    }
    items.push({ role: line.role, emotion: line.emotion, text: line.text, kind: 'line', sounds });
    cursor = line.end;
  }
  if (narrationOn()) {
    for (const piece of narrationPieces(raw.slice(cursor))) items.push({ role: NARRATOR, emotion: '', text: piece, kind: 'narration', sounds: [] });
  }
  return items;
}

function updateSessionPhase(phase: PlayPhase): void {
  if (!session) return;
  session.phase = phase;
  syncPlayButton();
}

/** 按钮跟着状态写字：整楼 / 生成中… / 暂停 / 继续 */
function syncPlayButton(): void {
  hostDocument.querySelectorAll<HTMLElement>('.vv-mes-play').forEach((button) => {
    const mesid = Number(button.dataset.vvMesPlay);
    const current = session && session.mesid === mesid ? session : null;
    const phase: PlayPhase = current ? current.phase : 'idle';
    const label = phase === 'idle' ? '整楼' : phase === 'paused' ? '继续' : phase === 'generating' ? '生成中…' : '暂停';
    if (button.textContent !== label) button.textContent = label;
    button.classList.toggle('is-playing', phase === 'playing' || phase === 'generating');
    button.title =
      phase === 'idle'
        ? '从这一楼开头整楼念下去（设置里可打开「旁白」把正文也念出来）'
        : phase === 'paused'
          ? '继续念'
          : '暂停（再点一次「整楼」就是停在这一句）';
  });
}

/** 放掉"这一句之前"的音效标记 */
function playItemSounds(item: QueueItem): void {
  for (const tag of item.sounds) void playSoundTag(tag);
}

/** 一条音效标记：音效随手放，氛围音当底子循环 / "停"就停 */
async function playSoundTag(tag: SoundTag): Promise<void> {
  if (tag.stop) {
    stopAmbience(500);
    return;
  }
  if (!tag.name) return;
  await playSfx(tag.name, tag.kind, tag.strength);
}

function playBlobInSession(blob: Blob, gain: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    clearSessionAudio();
    sessionUrl = URL.createObjectURL(blob);
    const track = new Audio(sessionUrl);
    sessionAudio = track;
    track.volume = Math.min(1, Math.max(0, gain));
    track.onended = () => {
      clearSessionAudio();
      resolve(true);
    };
    track.onerror = () => {
      clearSessionAudio();
      resolve(false);
    };
    void track.play().catch(() => {
      clearSessionAudio();
      resolve(false);
    });
  });
}

/** 浏览器自带朗读（免费、不落缓存）；手机上必须先被用户点一下才允许出声 */
function speakWithSystem(text: string): Promise<boolean> {
  const synth = (hostWindow as any).speechSynthesis;
  const Utterance = (hostWindow as any).SpeechSynthesisUtterance;
  if (!synth || typeof Utterance !== 'function') return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    try {
      const utter = new Utterance(text);
      utter.lang = 'zh-CN';
      utter.rate = 1;
      utter.onend = () => resolve(true);
      utter.onerror = () => resolve(false);
      synth.cancel();
      synth.speak(utter);
    } catch {
      resolve(false);
    }
  });
}

function waitIfPaused(token: number): Promise<void> {
  const current = session;
  if (!current || current.token !== token || current.phase !== 'paused') return Promise.resolve();
  return new Promise<void>((resolve) => current.waiters.push(resolve));
}

async function runSession(token: number): Promise<void> {
  while (session && session.token === token && session.index < session.queue.length) {
    const current = session;
    const item = current.queue[current.index];
    playItemSounds(item);

    if (item.kind === 'narration') {
      await waitIfPaused(token);
      if (!sessionAlive(token)) return;
      updateSessionPhase('playing');
      const byRole = getSettings().general.narrationMode === 'role' && voiceStatus(NARRATOR).ready;
      if (byRole) {
        try {
          const result = await synthesize({ role: NARRATOR, text: item.text, priority: 10 });
          if (!sessionAlive(token)) return;
          await playBlobInSession(result.blob, roleGain(NARRATOR));
        } catch {
          await speakWithSystem(item.text);
        }
      } else {
        await speakWithSystem(item.text);
      }
      if (!sessionAlive(token)) return;
      current.index += 1;
      continue;
    }

    const key = keyOf(item);
    updateSessionPhase('generating');
    generating.add(key);
    setState(key, 'generating');
    let blob: Blob;
    try {
      const result = await synthesize({ role: item.role, text: item.text, emotion: item.emotion, priority: 10 });
      blob = result.blob;
      ready.add(key);
    } catch (error) {
      generating.delete(key);
      setState(key, ready.has(key) ? 'ready' : voiceStatus(item.role).ready ? 'ungenerated' : 'unbound');
      if (!sessionAlive(token)) return;
      console.warn('[voice] 整楼播放：这一句没做出来，跳过', error);
      current.index += 1;
      continue;
    }
    generating.delete(key);
    if (!sessionAlive(token)) return;
    await waitIfPaused(token);
    if (!sessionAlive(token)) return;
    updateSessionPhase('playing');
    setState(key, 'playing');
    const finished = await playBlobInSession(blob, roleGain(item.role));
    if (!sessionAlive(token)) return;
    if (finished) played.add(key);
    setState(key, played.has(key) ? 'played' : 'ready');
    current.index += 1;
  }
  if (session && session.token === token) {
    stopPlayback(false);
    report('success', '整楼念完了');
  }
}

/** 开始 / 暂停 / 继续 / 停止（同一个按钮） */
export function togglePlayback(mesid: number): void {
  if (!enabled()) return;
  if (session && session.mesid === mesid) {
    if (session.phase === 'playing' || session.phase === 'generating') {
      if (sessionAudio) sessionAudio.pause();
      updateSessionPhase('paused');
      return;
    }
    if (session.phase === 'paused') {
      updateSessionPhase(sessionAudio ? 'playing' : 'generating');
      const waiters = session.waiters.splice(0);
      for (const wake of waiters) wake();
      if (sessionAudio) void sessionAudio.play().catch(() => undefined);
      return;
    }
  }
  startPlayback(mesid);
}

function startPlayback(mesid: number): void {
  const queue = queueFor(mesid);
  if (!queue.length) {
    report('warning', '这一楼还没有可念的内容：没有配音标记时就只有「旁白」（设置里打开）');
    return;
  }
  stopPlayback(false);
  stopAudio();
  session = { mesid, queue, index: 0, phase: 'generating', token: ++sessionToken, waiters: [] };
  syncPlayButton();
  void runSession(session.token);
}

/** 停止（`quiet = false` 时也给一句提示） */
export function stopPlayback(quiet = true): void {
  sessionToken += 1;
  const had = !!session;
  if (session) {
    for (const wake of session.waiters.splice(0)) wake();
    session = null;
  }
  clearSessionAudio();
  try {
    (hostWindow as any).speechSynthesis?.cancel?.();
  } catch {
    /* ignore */
  }
  if (playingKey) {
    setState(playingKey, played.has(playingKey) ? 'played' : 'ready');
    playingKey = '';
  }
  syncPlayButton();
  if (!quiet && had) report('info', '停下了');
}

export function playbackPhase(mesid?: number): PlayPhase {
  if (!session) return 'idle';
  if (mesid !== undefined && session.mesid !== mesid) return 'idle';
  return session.phase;
}

/** 这一楼会念什么（第三方预览 / 调试用） */
export function storyQueue(mesid: number): QueueItem[] {
  return queueFor(mesid);
}

/* ── 手动给楼层标注（用户 2026-12-12 定案） ───────────────────────────────
   流程：正文写完 → 用户点这一楼的「标注台词」→ 发一次请求（柏宝绘接口）让模型
   把**台词标记 + 音效标记**一起插进正文 → 写回楼层 → decorate → 用户点声波播放（这是生成配音）。
   「自动标注」（回复完自动跑这一步）和「自动生成配音」（标完自动合成）都是可选开关，
   永远不把规则塞进正常聊天请求（不做"随正文一起输出"）。 */

function ctxOf(): any {
  return getSTContext() as any;
}

/** 这一楼是不是可以配音的 AI 楼 */
function isAiMessage(mesid: number): boolean {
  const message = ctxOf()?.chat?.[mesid];
  // 隐藏楼（is_system）也算：只要是正文、不是用户自己说的，就能标 / 播放
  return !!message && message.is_user !== true && String(message.mes || '').trim().length > 0;
}

function hasTags(text: string): boolean {
  return HAS_TAG.test(text);
}

/** 把标注过的标记全部去掉，还原成模型当初看到的正文（整篇重标用） */
function stripTags(text: string): string {
  return String(text || '')
    .replace(/<i?-tts[^>]*>[\s\S]*?<\/i?-tts>/g, '')
    .replace(/<(sfx|ambience)[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function messageButton(mesid: number): HTMLButtonElement | null {
  return hostDocument.querySelector<HTMLButtonElement>(`.vv-mes-voice[data-vv-mes-voice="${mesid}"]`);
}

/* ── 楼层「更多」里的配音入口 + 悬浮菜单（v0.3.0，用户 2026-12-12 要的） ─────
   为什么放「更多」里：楼层按钮那一排已经够挤了，配音是低频但重要的动作，
   塞进 ⋯ 展开的 extraMesButtons 里最合适；图标故意用"声波 + 笔"的组合，不走大众化的喇叭。
   点开是一块跟着按钮走的悬浮卡：标注台词 / 标注音效 / 标注台词并生成配音 / 整楼播放。 */

const FLOOR_MENU_ID = 'vv-floor-menu';

/** 「更多」里的那颗按钮：用酒馆自带的 Font Awesome（跟宿主的字号 / 颜色一起变，不会突兀） */
const FLOOR_BTN_SVG = '<i class="fa-solid fa-closed-captioning" aria-hidden="true"></i>';

const FLOOR_ICONS: Record<string, string> = {
  annotate: '<i class="fa-solid fa-closed-captioning" aria-hidden="true"></i>',
  'annotate-play': '<i class="fa-solid fa-volume-high" aria-hidden="true"></i>',
  play: '<i class="fa-solid fa-play" aria-hidden="true"></i>',
};

let closeMenuOutside: ((event: Event) => void) | null = null;

function closeFloorMenu(): void {
  hostDocument.getElementById(FLOOR_MENU_ID)?.remove();
  if (closeMenuOutside) {
    hostDocument.removeEventListener('pointerdown', closeMenuOutside, true);
    closeMenuOutside = null;
  }
}

/** 悬浮卡：跟着「更多」里那颗按钮走，出了屏幕就翻到里面 */
function openFloorMenu(mesid: number, anchor: HTMLElement): void {
  closeFloorMenu();
  const box = hostDocument.createElement('div');
  box.id = FLOOR_MENU_ID;
  box.className = 'vv-floor-menu';
  const item = (act: string, title: string, hint: string): string =>
    `<button type="button" class="vv-floor-item" data-vv-floor-act="${act}">` +
    `<span class="vv-floor-ico">${FLOOR_ICONS[act] || ''}</span>` +
    `<span class="vv-floor-text"><b>${title}</b><small>${hint}</small></span>` +
    `</button>`;
  box.innerHTML =
    `<div class="vv-floor-head">第 ${mesid + 1} 楼</div>` +
    item('annotate', '标注台词 / 标注音效', '只做标注，不生成配音') +
    item('annotate-play', '标注台词并生成配音', '标完立刻生成配音') +
    item('play', '整楼播放', '从头一句一句往下播放（含音效 / 旁白）');

  hostDocument.body.appendChild(box);
  const rect = anchor.getBoundingClientRect();
  const width = box.offsetWidth || 250;
  const height = box.offsetHeight || 180;
  const left = Math.min(Math.max(8, rect.right - width), Math.max(8, hostWindow.innerWidth - width - 8));
  const below = rect.bottom + 8;
  const top = below + height > hostWindow.innerHeight - 8 ? Math.max(8, rect.top - height - 8) : below;
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;

  box.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest<HTMLElement>('[data-vv-floor-act]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    const act = String(button.dataset.vvFloorAct || '');
    closeFloorMenu();
    void runFloorAction(mesid, act);
  });

  closeMenuOutside = (event: Event) => {
    const target = event.target as Node | null;
    if (target && box.contains(target)) return;
    if (target && (target as HTMLElement)?.closest?.('.vv-floor-btn')) return;
    closeFloorMenu();
  };
  hostDocument.addEventListener('pointerdown', closeMenuOutside, true);
  scheduleFloorMenuRefresh();
}

/** 面板滚动 / 手机键盘顶起来时，悬浮卡容易"飘走"：滚一下就关掉（比跟着算位置便宜且不抖） */
function scheduleFloorMenuRefresh(): void {
  const onScroll = (): void => closeFloorMenu();
  hostWindow.addEventListener('scroll', onScroll, { once: true, capture: true });
}

/** 悬浮卡上的三个动作 */
async function runFloorAction(mesid: number, action: string): Promise<void> {
  if (!Number.isInteger(mesid) || mesid < 0) return;
  if (action === 'play') {
    togglePlayback(mesid);
    return;
  }
  if (action === 'annotate') {
    // 只标注：不生成配音（prefetch: false 才是真正的"只标注"）
    await annotateMessage(mesid, { prefetch: false });
    return;
  }
  if (action === 'annotate-play') {
    const ok = await annotateMessage(mesid, { prefetch: true });
    if (ok) report('success', `第 ${mesid + 1} 楼开始生成配音（台词一句句生成，点声波就能听）`);
  }
}

/** 对外：第三方脚本也能调楼层动作（annotate / annotate-play / play） */
export function floorAction(mesid: number, action: string): Promise<void> {
  return runFloorAction(mesid, action);
}

/** 每条 AI 楼尾部挂两个小按钮：「配音」（标注）和「整楼」（整楼念） */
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

    // 「更多」里那颗配音按钮（点开是这个文件上面的悬浮卡）
    const extra = element.querySelector('.extraMesButtons');
    if (extra && !extra.querySelector('.vv-floor-btn')) {
      const floorBtn = hostDocument.createElement('div');
      floorBtn.className = 'mes_button vv-floor-btn';
      floorBtn.dataset.vvFloor = String(mesid);
      floorBtn.title = '标注台词 / 标注音效 / 生成配音 / 整楼播放';
      floorBtn.setAttribute('role', 'button');
      floorBtn.setAttribute('tabindex', '0');
      floorBtn.innerHTML = FLOOR_BTN_SVG;
      floorBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openFloorMenu(mesid, floorBtn);
      });
      extra.appendChild(floorBtn);
    }

    // 整楼播放按钮（有没有标记都能点：只看旁白也算内容）
    const playFound = element.querySelector('.vv-mes-play') as HTMLButtonElement | null;
    if (!playFound) {
      const play = hostDocument.createElement('button');
      play.type = 'button';
      play.className = 'vv-mes-play';
      play.dataset.vvMesPlay = String(mesid);
      play.textContent = '整楼';
      play.title = '从这一楼开头整楼念下去（设置里可打开「旁白」把正文也念出来）';
      host.parentElement?.insertBefore(play, host.nextSibling);
    }

    const found = element.querySelector('.vv-mes-voice') as HTMLButtonElement | null;
    const label = tagged ? '已标注' : '标注台词';
    const title = tagged
      ? '这一楼已经标注过：点声波就能听；要重新标用设置里的「整篇重标」'
      : '标注台词 / 标注音效：让模型把标记写进正文，然后就能一句句点着听';

    // 标签写歪了就在楼层尾上挂一句原因（手机上 title 看不见，所以要有可见的字）
    const raw = String(chat[mesid]?.mes || '');
    const problems = tagged ? dialogueProblems(raw, parseWithKnownFormats(raw, activeDialogueFormat())) : [];
    const lint = element.querySelector('.vv-mes-lint') as HTMLElement | null;
    if (problems.length) {
      const text = `⚠ 标注解析失败：${problems.length} 处标签没认出来 · ${problems[0].reason}`;
      if (lint) {
        if (lint.textContent !== text) lint.textContent = text;
      } else {
        const chip = hostDocument.createElement('span');
        chip.className = 'vv-mes-lint';
        chip.textContent = text;
        chip.title = problems.map((item) => item.reason).join('；');
        host.parentElement?.insertBefore(chip, host.nextSibling);
      }
    } else if (lint) {
      lint.remove();
    }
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
  const kept = /<i?-tts/i.test(host.textContent || '') || /&lt;i?-tts/i.test(host.innerHTML);
  if (!kept) host.textContent = text;
  delete host.dataset.vvDone;
  delete host.dataset.vvSfxMark;
  decorateNode(host);
  decorateSounds(host);
  return host;
}

/** 手动配音：标这一楼 → 写回楼层 → 立刻 decorate（点了就能播） */
async function annotateMessage(mesid: number, options: { auto?: boolean; force?: boolean; prefetch?: boolean } = {}): Promise<boolean> {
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
    report('warning', '这一楼去掉标注标记之后没有正文了，跳过');
    return false;
  }

  const button = messageButton(mesid);
  if (button) {
    button.disabled = true;
    button.textContent = '标注中…';
  }
  try {
    const { annotateReply } = await import('./model');
    // v0.3.0：提示词（含音效白名单、朗读规则、风格）全部由「提示词」页那几块拼，这里不再自己拼
    const result = await annotateReply(storyText, {
      channel: getSettings().general.storyChannel === 'main' ? 'main' : 'sub',
    });
    await writeBack(ctx, mesid, message, result.text);
    const host = refreshFloorDom(mesid, result.text);
    if (button) {
      button.disabled = false;
      button.textContent = '已标注';
      button.classList.add('is-done');
      button.title = '这一楼已经标注过：点声波就能听；要重新标用设置里的「整篇重标」';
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
          report('success', `第 ${mesid + 1} 楼标注好了：${waves} 句台词${sfxCount ? ` · ${sfxCount} 个音效` : ''}`);
        } else {
          report('warning', '标完没读出任何台词：格式可能和设置里的台词格式对不上，楼层尾部有具体原因');
        }
      }
      // 手动点的：顺手把台词提前做出来（自动模式下看「自动生成配音」开关）
      if (lines.length && options.prefetch !== false && (autoTtsOn() || !options.auto)) void prefetchLines(lines);
    }
    return true;
  } catch (error) {
    const message2 = error instanceof Error ? error.message : String(error);
    console.warn('[voice] 标注失败', message2);
    if (button) {
      button.disabled = false;
      button.textContent = hasTags(String(message.mes || '')) ? '已标注' : '标注台词';
    }
    report('error', `标注失败：${message2}`);
    return false;
  }
}

/* ── 批量标注：最近 N 楼 / 整篇（用户 2026-12-12 要的） ───────────────── */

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
 * 给最近的 N 楼标注台词与音效（`count = 0` 就是整篇）。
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
    report('warning', '聊天里还没有可标注的 AI 楼');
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
    `批量标注结束：成功 ${progress.ok} 楼${progress.skip ? ` · 跳过 ${progress.skip}（已经标过）` : ''}${progress.fail ? ` · 失败 ${progress.fail}` : ''}`,
  );
  return progress;
}

/** 叫停正在跑的批量（这一楼做完就停） */
export function cancelBatch(): void {
  batchStopFlag = true;
}

/** 自动标注：回复一到就标（§11.2 拓展一） */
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
    console.warn('[voice] 自动标注钩子挂不上', error);
  }
}

export function annotateNow(mesid: number): Promise<boolean> {
  return annotateMessage(mesid);
}

export { ensureMessageButtons, playSfx, refreshFloorDom };
