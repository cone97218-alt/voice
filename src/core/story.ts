import { currentCardId, currentChatId, getSTContext, hostDocument, hostWindow } from './env';
import { attachAudioGain, createHostAudio } from './audio';
import { activeDialogueFormat, DEFAULT_SUBTITLE_WRAPPERS, getSettings, updateSettings, type RoleBinding, type StoryChannel } from './settings';
import { escapeHTML, knownFormats, dialogueProblems, parseDialogue, plainDialogue, tagRangeOf, translationShownBefore, type DialogueLine } from './protocol';
import { ensureBuiltinSounds, findSounds, listSounds, parseSounds, pickSound, resolveSoundBlob, variation, type SoundTag } from './sounds';
import { voiceEffect } from './voiceFx';
import { cacheHas } from './cache';
import { findAltCached, findRole, peekKey, synthesize, voiceStatus } from './tts';
import { listFavorites, genderLabel, ageLabel, type FavoriteVoice } from './voices';
import { app, toast } from '../state/app';
import { theme } from '../state/theme';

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

type LineRef = { role: string; emotion: string; text: string; translation?: string };

/** 一眼就能看出这段文字里有配音标签（`<tts>` 和小手机的 `<i-tts>` 都算） */
const HAS_TAG = /<(?:i-)?tts[\s>/]/i;

/** 已经生成过/播过的（内存里记一份，用来点亮"可播放 / 已播放"两态） */
const ready = new Set<string>();
const played = new Set<string>();
const generating = new Set<string>();
let playingKey = '';
let audio: HTMLAudioElement | null = null;
let audioRevoke: (() => void) | null = null;
let audioGainCleanup: (() => void) | null = null;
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

const FLOAT_TOAST_ID = 'vv-float-toasts';
const SUBTITLE_BAR_ID = 'vv-subtitle-bar';

/* ── 极窄悬浮台词小窗（双语播原文、显中文，不挡正文） ─────────────────── */

let subHideTimer: ReturnType<typeof setTimeout> | null = null;
let subExpanded = false;

function subtitleBarOn(): boolean {
  return getSettings().general.subtitleBar !== false;
}

function subtitlePos(): 'top' | 'top-left' | 'bottom' {
  const pos = getSettings().general.subtitlePos;
  return pos === 'top-left' || pos === 'bottom' ? pos : 'top';
}

function removeSubtitleBar(): void {
  if (subHideTimer) {
    clearTimeout(subHideTimer);
    subHideTimer = null;
  }
  subExpanded = false;
  hostDocument.getElementById(SUBTITLE_BAR_ID)?.remove();
}

/** 剥掉 TTS 引擎控制标签（如 [压低声音] / (laughs) / <break/>），只留干净可读台词 */
function cleanSpokenText(text: string): string {
  return String(text || '')
    .replace(/\[[^\]]*\]|<[^>]*>|\((?:[a-z][a-z\s'-]*)\)/gi, '')
    .trim();
}

/** 判断一段文字像不像中文译文（含汉字，且不含日文假名 / 韩文） */
function looksChineseOnly(text: string): boolean {
  const s = String(text || '').trim();
  if (!s) return false;
  return /[\u4e00-\u9fff]/.test(s) && !/[\u3040-\u30ff\uac00-\ud7af]/.test(s);
}

/** 解析用户自定义的包裹符号对（如 `（…） 『…』 *…* 〔…〕`）→ `[open, close][]` */
function parseWrapperPairs(raw?: string): Array<[string, string]> {
  const source = String(raw ?? getSettings().general.subtitleWrappers ?? DEFAULT_SUBTITLE_WRAPPERS).trim() || DEFAULT_SUBTITLE_WRAPPERS;
  const out: Array<[string, string]> = [];
  const seen = new Set<string>();
  const add = (open: string, close: string) => {
    const o = open.trim();
    const c = close.trim();
    if (!o || !c || o.length > 6 || c.length > 6) return;
    const key = `${o}\0${c}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push([o, c]);
  };
  for (const token of source.split(/[\s,，、;\n]+/).filter(Boolean)) {
    if (token.includes('…')) {
      const [o, c] = token.split('…');
      add(o || '', c || '');
    } else if (token.includes('...')) {
      const [o, c] = token.split('...');
      add(o || '', c || '');
    } else if (token.length === 2) {
      add(token[0], token[1]);
    }
  }
  return out.length ? out : [['（', '）'], ['(', ')'], ['『', '』'], ['「', '」'], ['“', '”'], ['*', '*']];
}

/** 递归剥掉外层成对符号（支持 `*『中文』*`、`（*中文*）` 等任意多层组合符号） */
function unwrapQuote(text: string, pairs = parseWrapperPairs()): string {
  let s = String(text || '').trim();
  let prev = '';
  while (s && s !== prev) {
    prev = s;
    // 先处理 Markdown 多重星号/下划线（**…** / ***…*** / __…__）
    s = s.replace(/^(\*{1,3}|_{1,2})([\s\S]*?)\1$/, '$2').trim();
    for (const [open, close] of pairs) {
      if (s.length > open.length + close.length && s.startsWith(open) && s.endsWith(close)) {
        s = s.slice(open.length, s.length - close.length).trim();
      }
    }
  }
  return s;
}

/** 从字符串末尾匹配一对自定义符号块，返回 `{ inner, start }`（支持组合符号外层先剥壳） */
function matchTrailingWrapper(text: string, pairs: Array<[string, string]>): { inner: string; start: number } | null {
  const s = String(text || '').trimEnd();
  if (!s) return null;
  // 按 close 长度降序，优先匹配较长闭合符（例如 `**` 优先于 `*`）
  const ordered = [...pairs].sort((a, b) => b[1].length - a[1].length);
  for (const [open, close] of ordered) {
    if (!s.endsWith(close)) continue;
    const beforeClose = s.slice(0, s.length - close.length);
    const openIdx = beforeClose.lastIndexOf(open);
    if (openIdx < 0) continue;
    const rawInner = beforeClose.slice(openIdx + open.length);
    if (!rawInner || rawInner.length > 1200 || /\n\s*\n/.test(rawInner)) continue;
    return { inner: rawInner, start: openIdx };
  }
  return null;
}

/**
 * 从紧贴 `<tts>` / `<i-tts>` 之前的正文片段里提取最适合小窗展示的中文台词：
 * - 自动兼容用户自定义的所有包裹符号对（`subtitleWrappers`）
 * - 支持组合符号嵌套，例如 `*『日语』（中文）*`、`*『中文』*`、`（*中文*）`、`「日语」（中文）`、`“中文”（日语）`
 * - 兜底回落去掉 `[压低声音]` 等引擎标签后的朗读原文
 */
function extractSubtitleText(beforeRaw: string, spokenText: string): string {
  const pairs = parseWrapperPairs();
  let cursor = String(beforeRaw || '').trimEnd();

  // 如果整段末尾被组合符号外层（如 `*『日语』（中文）*` 或 `**「日语」（中文）**`）包住，先展开最外层斜体/粗体
  const outerEmphasis = /(\*{1,3}|_{1,2})([^*\n_]{1,1400}?)\1\s*$/.exec(cursor);
  if (outerEmphasis) {
    const inside = outerEmphasis[2].trim();
    // 只有当里面本身还含其他符号对时才展开继续拆；否则当作普通心声块处理
    if (matchTrailingWrapper(inside, pairs)) {
      cursor = inside;
    }
  }

  let fallbackCandidate = '';
  // 最多连续往前拆 3 个紧邻包裹块（例如 `「日语」（中文）`、`“中文”（日语）`、`*『日语』*（中文）`）
  for (let step = 0; step < 3 && cursor; step += 1) {
    const hit = matchTrailingWrapper(cursor, pairs);
    if (!hit) break;
    const cleaned = unwrapQuote(hit.inner, pairs);
    if (cleaned) {
      if (looksChineseOnly(cleaned)) return cleaned;
      if (!fallbackCandidate) fallbackCandidate = cleaned;
    }
    cursor = cursor.slice(0, hit.start).trimEnd();
  }

  if (fallbackCandidate && !looksChineseOnly(cleanSpokenText(spokenText))) {
    return fallbackCandidate;
  }
  return cleanSpokenText(spokenText) || String(spokenText || '').trim();
}

/** 从 DOM 节点往前收集紧贴的同段前置文本（解决酒馆把引号包成 <q> / <em> 后分节点拿不到前文的问题） */
function prevInlineText(node: Node | null, maxLen = 400): string {
  const chunks: string[] = [];
  let total = 0;
  let cur: Node | null = node?.previousSibling || null;
  let steps = 0;
  while (cur && steps < 12 && total < maxLen) {
    steps += 1;
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as HTMLElement;
      const tag = el.tagName.toUpperCase();
      if (tag === 'BR' || tag === 'P' || tag === 'DIV' || el.matches?.('[data-vv-play="1"]')) break;
    }
    const piece = cur.textContent || '';
    if (piece) {
      chunks.unshift(piece);
      total += piece.length;
    }
    cur = cur.previousSibling;
  }
  return chunks.join('');
}

function ensureSubtitleBar(): HTMLElement {
  let el = hostDocument.getElementById(SUBTITLE_BAR_ID);
  if (el) return el;
  el = hostDocument.createElement('div');
  el.id = SUBTITLE_BAR_ID;
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.innerHTML =
    `<span class="vv-sub-eq" aria-hidden="true"><i></i><i></i><i></i></span>` +
    `<span class="vv-sub-role"></span>` +
    `<span class="vv-sub-fx"></span>` +
    `<span class="vv-sub-spacer" aria-hidden="true"></span>` +
    `<div class="vv-sub-track" title="点击展开/收起完整台词"><span class="vv-sub-text"></span></div>` +
    `<button type="button" class="vv-sub-btn" data-vv-sub-act="toggle" title="暂停 / 继续" aria-label="暂停或继续"></button>` +
    `<button type="button" class="vv-sub-btn" data-vv-sub-act="dismiss" title="收起小窗（继续播放）" aria-label="收起小窗">×</button>`;
  for (const ev of ['pointerdown', 'mousedown', 'touchstart'] as const) {
    el.addEventListener(ev, (e) => e.stopPropagation());
  }
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    const target = e.target as HTMLElement | null;
    const btn = target?.closest<HTMLElement>('[data-vv-sub-act]');
    if (btn) {
      const act = btn.dataset.vvSubAct;
      if (act === 'dismiss') {
        hideSubtitleBar(true);
      } else if (act === 'toggle' && session) {
        togglePlayback(session.mesid);
      }
      return;
    }
    if (target?.closest('.vv-sub-track')) {
      subExpanded = !subExpanded;
      el!.classList.toggle('is-expanded', subExpanded);
    }
  });
  hostDocument.body.appendChild(el);
  return el;
}

function showSubtitleBar(opts: {
  role: string;
  text: string;
  emotion?: string;
  phase?: 'playing' | 'paused';
  hasSession?: boolean;
}): void {
  if (!subtitleBarOn()) {
    removeSubtitleBar();
    return;
  }
  const display = String(opts.text || '').trim();
  if (!display) return;
  if (subHideTimer) {
    clearTimeout(subHideTimer);
    subHideTimer = null;
  }
  const el = ensureSubtitleBar();
  const phase = opts.phase || 'playing';
  el.dataset.vvPos = subtitlePos();
  el.dataset.vvTheme = theme.mode;
  el.dataset.vvPhase = phase;
  el.classList.toggle('is-still', getSettings().general.waveMotion === false);
  el.classList.toggle('is-expanded', subExpanded);

  const roleEl = el.querySelector<HTMLElement>('.vv-sub-role');
  const fxEl = el.querySelector<HTMLElement>('.vv-sub-fx');
  const trackEl = el.querySelector<HTMLElement>('.vv-sub-track');
  const textEl = el.querySelector<HTMLElement>('.vv-sub-text');
  const toggleBtn = el.querySelector<HTMLElement>('[data-vv-sub-act="toggle"]');

  const { effect } = voiceEffect(opts.emotion || '');
  const fxLabel = effect === 'inner' ? '心声' : effect === 'phone' ? '电话' : '';

  if (roleEl) {
    roleEl.textContent = opts.role || '';
    roleEl.style.display = opts.role ? '' : 'none';
  }
  if (fxEl) {
    fxEl.textContent = fxLabel;
    fxEl.style.display = fxLabel ? '' : 'none';
  }
  if (toggleBtn) {
    toggleBtn.style.display = opts.hasSession ? '' : 'none';
    toggleBtn.textContent = phase === 'paused' ? '▶' : '❚❚';
  }
  if (textEl && trackEl) {
    textEl.textContent = display;
    textEl.classList.remove('is-marquee');
    textEl.style.removeProperty('--vv-sub-shift');
    textEl.style.removeProperty('--vv-sub-dur');
    setTimeout(() => {
      if (!el.isConnected || el.classList.contains('is-expanded')) return;
      const overflow = textEl.scrollWidth - trackEl.clientWidth;
      if (overflow > 10) {
        const dur = Math.max(4, Math.min(26, overflow / 28 + 2.4));
        textEl.style.setProperty('--vv-sub-shift', `-${Math.ceil(overflow + 12)}px`);
        textEl.style.setProperty('--vv-sub-dur', `${dur.toFixed(1)}s`);
        textEl.classList.add('is-marquee');
      }
    }, 30);
  }
  void el.offsetWidth;
  el.classList.add('is-open');
}

function updateSubtitlePhase(phase: 'playing' | 'paused'): void {
  const el = hostDocument.getElementById(SUBTITLE_BAR_ID);
  if (!el) return;
  el.dataset.vvPhase = phase;
  const toggleBtn = el.querySelector<HTMLElement>('[data-vv-sub-act="toggle"]');
  if (toggleBtn) toggleBtn.textContent = phase === 'paused' ? '▶' : '❚❚';
}

function hideSubtitleBar(immediate = false): void {
  const el = hostDocument.getElementById(SUBTITLE_BAR_ID);
  if (!el) return;
  if (subHideTimer) {
    clearTimeout(subHideTimer);
    subHideTimer = null;
  }
  if (immediate) {
    el.classList.remove('is-open');
    subExpanded = false;
    el.classList.remove('is-expanded');
    return;
  }
  el.dataset.vvPhase = 'paused';
  subHideTimer = setTimeout(() => {
    subHideTimer = null;
    const node = hostDocument.getElementById(SUBTITLE_BAR_ID);
    if (!node) return;
    node.classList.remove('is-open');
    subExpanded = false;
    node.classList.remove('is-expanded');
  }, 1500);
}

function syncSubtitleBarSettings(): void {
  if (!subtitleBarOn()) {
    removeSubtitleBar();
    return;
  }
  const el = hostDocument.getElementById(SUBTITLE_BAR_ID);
  if (!el) return;
  el.dataset.vvPos = subtitlePos();
  el.dataset.vvTheme = theme.mode;
  el.classList.toggle('is-still', getSettings().general.waveMotion === false);
}

function floatToastBox(): HTMLElement {
  let box = hostDocument.getElementById(FLOAT_TOAST_ID);
  if (!box) {
    box = hostDocument.createElement('div');
    box.id = FLOAT_TOAST_ID;
    hostDocument.body.appendChild(box);
  }
  return box;
}

/**
 * 提示：统一用脚本自己的顶层左上角轻提示（绝不走宿主 toastr），面板开着时同步走面板内轻提示。
 */
function report(kind: 'info' | 'success' | 'warning' | 'error', message: string): void {
  const ms = kind === 'error' ? 5600 : 3400;
  if (app.open) {
    toast(kind, message, ms);
    return;
  }
  try {
    const box = floatToastBox();
    while (box.children.length >= 4) box.firstElementChild?.remove();
    const el = hostDocument.createElement('div');
    el.className = `vv-float-toast is-${kind}`;
    el.dataset.vvTheme = theme.mode;
    el.textContent = message;
    el.addEventListener('click', () => el.remove());
    box.appendChild(el);
    setTimeout(() => el.remove(), ms);
  } catch {
    console.log(`[voice] ${message}`);
  }
}

/** 顶层左上角自绘确认弹框（替代原生 window.confirm，样式与脚本一致） */
function showFloatConfirm(title: string, message: string, confirmText = '确定重新标注', cancelText = '取消'): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const backdrop = hostDocument.createElement('div');
    backdrop.className = 'vv-float-confirm-backdrop';
    const card = hostDocument.createElement('div');
    card.className = 'vv-float-confirm';
    card.dataset.vvTheme = theme.mode;
    card.innerHTML =
      `<div class="vv-float-confirm-title">${escapeHtml(title)}</div>` +
      `<div class="vv-float-confirm-msg">${escapeHtml(message)}</div>` +
      `<div class="vv-float-confirm-actions">` +
      `<button type="button" class="vv-float-confirm-btn" data-vv-cf="0">${escapeHtml(cancelText)}</button>` +
      `<button type="button" class="vv-float-confirm-btn is-primary" data-vv-cf="1">${escapeHtml(confirmText)}</button>` +
      `</div>`;

    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      hostWindow.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      card.remove();
      resolve(ok);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') done(false);
    };
    backdrop.addEventListener('click', () => done(false));
    card.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-vv-cf]');
      if (!btn) return;
      done(btn.dataset.vvCf === '1');
    });
    hostWindow.addEventListener('keydown', onKey, true);
    hostDocument.body.appendChild(backdrop);
    hostDocument.body.appendChild(card);
  });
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
  const still = getSettings().general.waveMotion === false;
  return (
    `<button type="button" class="vv-wave${still ? ' is-still' : ''}" data-vv-play="1"${still ? ' data-vv-still="1"' : ''} data-vv-role="${escapeAttr(line.role)}"` +
    ` data-vv-emotion="${escapeAttr(line.emotion)}" data-vv-text="${escapeAttr(line.text)}"` +
    ` data-vv-trans="${escapeAttr(line.translation || '')}"` +
    ` data-vv-fx="${effect}"` +
    ` data-vv-key="${escapeAttr(key)}" data-vv-state="${state}" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}"` +
    ` aria-busy="${state === 'generating' ? 'true' : 'false'}">` +
    `<span class="vv-wave-bars" data-vv-bars="1" aria-hidden="true"><i data-vv-bar="1"></i><i data-vv-bar="1"></i><i data-vv-bar="1"></i><i data-vv-bar="1"></i><i data-vv-bar="1"></i></span>` +
    `</button>`
  );
}

const escapeHtml = escapeHTML;
const escapeAttr = escapeHTML;

/** 把一个 .mes_text 里的台词换成声波按钮（先原地换被浏览器当成 HTML 元素的 <tts>/<i-tts>，再扫文本节点，完整保留排版与正则） */
function decorateNode(root: HTMLElement): void {
  if (!enabled()) return;
  const fingerprint = `${root.textContent?.length || 0}:${root.innerHTML.length}`;
  if (root.dataset.vvDone === fingerprint) return;

  const format = activeDialogueFormat();
  // 隐藏楼或未转义楼层里，<tts> / <i-tts> 会被浏览器直接解析成未知 HTML 元素：原地替换它即可保留全部 Markdown 与正则 DOM
  const rawEls = [...root.querySelectorAll('tts, i-tts')];
  for (const el of rawEls) {
    if (el.closest('.mes_reasoning, pre, code, #curEditTextarea, textarea, .vv-json')) continue;
    const tagName = el.tagName.toLowerCase();
    const attrs = [...el.attributes].map((a) => ` ${a.name}="${escapeAttr(a.value)}"`).join('');
    const reconstructed = `<${tagName}${attrs}>${el.textContent || ''}</${tagName}>`;
    const lines = parseWithKnownFormats(reconstructed, format);
    if (!lines.length) continue;
    const line = lines[0];
    const prevText = prevInlineText(el);
    let html = '';
    if (line.translationFromTag && !translationShownBefore(prevText, line.translation)) {
      html += `“${escapeHtml(line.translation)}” `;
    }
    const subTrans = line.translationFromTag ? line.translation : extractSubtitleText(prevText, line.text);
    html += waveMarkup({ role: line.role, emotion: line.emotion, text: line.text, translation: subTrans });
    const holder = hostDocument.createElement('span');
    holder.innerHTML = html;
    el.parentNode?.replaceChild(holder, el);
  }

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
    const lines = parseWithKnownFormats(source, format);
    if (!lines.length) continue;
    let out = '';
    let cursor = 0;
    let changed = false;
    for (const line of lines) {
      const range = tagRangeOf(source, line);
      if (range.start < cursor) continue;
      const prefix = source.slice(cursor, range.start);
      out += escapeHtml(prefix);
      // 4 段写法（角色|情绪|译文|原文）的译文在标签里，正文前面没有就补一句给人看
      if (line.translationFromTag && !translationShownBefore(prefix, line.translation)) {
        out += `“${escapeHtml(line.translation)}” `;
      }
      const beforeChunk = cursor === 0 ? `${prevInlineText(textNode)}${prefix}` : prefix;
      const subTrans = line.translationFromTag ? line.translation : extractSubtitleText(beforeChunk, line.text);
      out += waveMarkup({ role: line.role, emotion: line.emotion, text: line.text, translation: subTrans });
      cursor = range.end;
      changed = true;
    }
    if (!changed) continue;
    out += escapeHtml(source.slice(cursor));
    const holder = hostDocument.createElement('span');
    holder.innerHTML = out;
    textNode.parentNode?.replaceChild(holder, textNode);
  }

  root.dataset.vvDone = `${root.textContent?.length || 0}:${root.innerHTML.length}`;
}

function soundMarkup(tag: SoundTag): string {
  const label = tag.stop ? '停' : tag.name;
  const title = tag.stop
    ? '停掉现在的氛围音'
    : `${tag.kind === 'ambience' ? '氛围音' : '音效'}：${tag.name}${tag.strength ? ` · ${tag.strength}` : ''}（点一下听）`;
  return (
    `<button type="button" class="vv-sfx${tag.stop ? ' is-stop' : ''}" data-vv-sfx="${escapeAttr(tag.name)}"` +
    ` data-vv-sfx-kind="${tag.kind}" data-vv-sfx-strength="${escapeAttr(tag.strength)}"` +
    ` data-vv-sfx-stop="${tag.stop ? '1' : ''}" title="${escapeAttr(title)}">` +
    `<span class="vv-sfx-icon" aria-hidden="true">${tag.stop ? '◼' : '♪'}</span>` +
    `<span class="vv-sfx-text">${escapeHtml(label)}</span></button>`
  );
}

/** 把 `<sfx>名字|轻</sfx>` / `<ambience>名字</ambience>` 换成可以点的音效小按钮 */
function decorateSounds(root: HTMLElement): void {
  if (!enabled()) return;
  const mark = (): string =>
    `${root.querySelectorAll('[data-vv-sfx]').length}:${root.querySelectorAll('sfx, ambience').length}:${/<(?:sfx|ambience)\b/i.test(root.textContent || '') ? 1 : 0}`;
  if (root.dataset.vvSfxMark === mark()) return;

  // 同上：原地替换被浏览器解析成未知 HTML 元素的 <sfx> / <ambience>
  for (const el of [...root.querySelectorAll('sfx, ambience')]) {
    if (el.closest('.mes_reasoning, pre, code, #curEditTextarea, textarea, .vv-json')) continue;
    const tagName = el.tagName.toLowerCase();
    const tags = parseSounds(`<${tagName}>${el.textContent || ''}</${tagName}>`);
    if (!tags.length) continue;
    const holder = hostDocument.createElement('span');
    holder.innerHTML = soundMarkup(tags[0]);
    el.parentNode?.replaceChild(holder, el);
  }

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
      out += soundMarkup(tag);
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

/** 从缓存点亮"可播放"（不截断前 80 条，长楼层全部声波都会点亮） */
async function warmStates(host: HTMLElement): Promise<void> {
  const nodes = [...host.querySelectorAll<HTMLElement>('[data-vv-play="1"]')];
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

/** 角色绑定变化（含自动挑音色完成）后，立刻同步楼层里已有声波按钮的 unbound / ungenerated 状态 */
function syncWaveBindings(): void {
  hostDocument.querySelectorAll<HTMLElement>('[data-vv-play="1"]').forEach((node) => {
    const state = node.dataset.vvState || '';
    const role = node.dataset.vvRole || '';
    const key = node.dataset.vvKey || '';
    const ok = voiceStatus(role).ready;
    if (!ok && state !== 'unbound') {
      node.dataset.vvState = 'unbound';
    } else if (ok && state === 'unbound') {
      node.dataset.vvState = playingKey === key ? 'playing' : generating.has(key) ? 'generating' : played.has(key) ? 'played' : ready.has(key) ? 'ready' : 'ungenerated';
    }
  });
}

function decorateAll(): void {
  if (!enabled()) return;
  // 隐藏楼（/hide、is_system）可能不在 #chat 的可见列表里，单独把它们的 .mes_text 也扫一遍
  const nodes = hostDocument.querySelectorAll('#chat .mes_text, .mes[is_system="true"] .mes_text, .mes.is_system .mes_text');
  nodes.forEach((node) => {
    const host = node as HTMLElement;
    if (!isStoryTextNode(host)) return;
    try {
      decorateNode(host);
      decorateSounds(host);
      if (host.dataset.vvWarmed !== '1' && host.querySelector('[data-vv-play="1"]')) {
        host.dataset.vvWarmed = '1';
        void warmStates(host);
      }
    } catch (error) {
      console.warn('[voice] 楼层正文装饰失败', error);
    }
  });
  syncWaveBindings();
  ensureMessageButtons();
  healAndLintFloors();
  syncPlayButton();
}

/* ── 提前生成 / 预读下一句（§7-F5/F6，照 player.js 的 prepare / makeAhead） ── */

/**
 * 提前生成：把这一楼的台词先做出来（优先级 5），**几条一起发**（受队列的引擎并发限制）。
 * 跳过没绑音色的角色，别浪费请求；`generating` 里有的不重复发。
 */
async function prefetchLines(lines: LineRef[], onProgress?: (done: number, total: number) => void, force = false): Promise<void> {
  if ((!force && !prefetchOn()) || !lines.length) return;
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
  let done = 0;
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
        done += 1;
        onProgress?.(done, todo.length);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, todo.length) }, () => worker()));
}

/** 预读下一句：播放中顺手把下一句做出来（优先级 5，失败无所谓） */
function prefetchNext(current: HTMLElement): void {
  if (!prefetchOn()) return;
  const all = [...hostDocument.querySelectorAll<HTMLElement>('[data-vv-play="1"]')];
  const index = all.indexOf(current);
  const next = index >= 0 ? all[index + 1] : null;
  if (!next) return;
  const line: LineRef = { role: next.dataset.vvRole || '', emotion: next.dataset.vvEmotion || '', text: next.dataset.vvText || '' };
  void prefetchLines([line]);
}

/* ── 点击 → 合成 → 播放 ─────────────────────────────────────────────── */

function setState(key: string, state: string): void {
  hostDocument.querySelectorAll(`[data-vv-play="1"][data-vv-key="${cssEscape(key)}"]`).forEach((node) => {
    (node as HTMLElement).dataset.vvState = state;
  });
}

function cssEscape(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

function stopAudio(): void {
  playToken++;
  if (audioGainCleanup) {
    try {
      audioGainCleanup();
    } catch {
      /* ignore */
    }
    audioGainCleanup = null;
  }
  if (audio) {
    try {
      audio.pause();
    } catch {
      /* ignore */
    }
    audio = null;
  }
  if (audioRevoke) {
    audioRevoke();
    audioRevoke = null;
  }
  if (playingKey) {
    setState(playingKey, played.has(playingKey) ? 'played' : 'ready');
    playingKey = '';
  }
  if (!sessionAudio) {
    setAmbienceDuck(false);
    hideSubtitleBar(false);
  }
}

/** 跨音色缓存复用记忆（本次会话内同一组「旧音色 -> 当前音色」问一次即可，免得每句都弹） */
const altReuseChoice = new Map<string, boolean>();

/** 询问或读取本次会话对「旧音色 -> 当前音色」的复用选择；返回复用的 Blob 或 null（走重生成） */
async function resolveAltBlob(line: LineRef, isAlive: () => boolean): Promise<Blob | null> {
  const alt = await findAltCached(line);
  if (!isAlive() || !alt) return null;
  const curVoice = findRole(line.role)?.voice || '';
  const pairKey = `${line.role || ''}::${alt.voice}->${curVoice}`;
  let useAlt = altReuseChoice.get(pairKey);
  if (useAlt === undefined) {
    useAlt = await showFloatConfirm(
      '发现已缓存的旧音色音频',
      `「${line.role || '本句'}」曾用音色「${alt.voiceName}」生成过缓存。要直接用原缓存播放吗？选左侧将按当前音色重新生成。`,
      '用原缓存播',
      '按新音色重生成',
    );
    if (!isAlive()) return null;
    altReuseChoice.set(pairKey, useAlt);
  }
  return useAlt ? alt.blob : null;
}

async function playLine(button: HTMLElement): Promise<void> {
  const line: LineRef = {
    role: button.dataset.vvRole || '',
    emotion: button.dataset.vvEmotion || '',
    text: button.dataset.vvText || '',
    translation: button.dataset.vvTrans || '',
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
    let blob = await resolveAltBlob(line, () => token === playToken);
    if (token !== playToken) {
      generating.delete(key);
      setState(key, played.has(key) ? 'played' : ready.has(key) ? 'ready' : 'ungenerated');
      return;
    }
    if (!blob) {
      const result = await synthesize({ role: line.role, text: line.text, emotion: line.emotion, priority: 10 });
      blob = result.blob;
    }
    ready.add(key);
    generating.delete(key);
    if (token !== playToken) {
      setState(key, played.has(key) ? 'played' : 'ready');
      return;
    }
    const created = createHostAudio(blob);
    audioRevoke = created.revoke;
    audio = created.audio;
    // 角色音量是**播放增益**（0.2–2.0，走宿主 Web Audio GainNode 真正支持放大与手机端生效）
    const gain = Number(findRole(line.role)?.volume ?? 1);
    const gainPipe = attachAudioGain(audio, Number.isFinite(gain) && gain > 0 ? gain : 1);
    audioGainCleanup = gainPipe.cleanup;
    playingKey = key;
    setState(key, 'playing');
    // 台词小窗：优先取中文译文（兼容「日语」（中文）等双语写法；若按钮缺少译文属性则现场从前置节点补取）
    const rawBefore = line.translation || prevInlineText(button);
    const subText = looksChineseOnly(line.translation || '')
      ? unwrapQuote(line.translation || '')
      : extractSubtitleText(rawBefore, line.text);
    showSubtitleBar({
      role: line.role,
      text: subText,
      emotion: line.emotion,
      phase: 'playing',
      hasSession: false,
    });
    // 播这一句的时候，同步触发上一句到本句之间的音效/氛围音（照小手机 host-sounds.js，60 秒内同标签不重复）
    cueSoundsForButton(button);
    // 播这一句的时候，把下一句先做出来（§7-F6）
    prefetchNext(button);
    audio.onended = () => {
      played.add(key);
      stopAudio();
    };
    audio.onerror = () => stopAudio();
    setAmbienceDuck(true);
    await gainPipe.prepare();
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
let bedMesid = -1;
let bedBaseVolume = 0.8;
let bedDucked = false;
let bedFadeTimer: ReturnType<typeof setInterval> | null = null;
let dotTimer: ReturnType<typeof setTimeout> | null = null;

/** 人物说话时把氛围音平滑压低到原音量的 32%，说完/暂停/停止后再平滑恢复（Ducking） */
const AMBIENCE_DUCK_FACTOR = 0.32;

function setAmbienceDuck(duck: boolean): void {
  if (bedDucked === duck && !bedFadeTimer) return;
  bedDucked = duck;
  if (!bedAudio) return;
  if (bedFadeTimer) {
    clearInterval(bedFadeTimer);
    bedFadeTimer = null;
  }
  const track = bedAudio;
  const from = track.volume;
  const target = Math.min(1, Math.max(0, bedBaseVolume * (duck ? AMBIENCE_DUCK_FACTOR : 1)));
  const duration = duck ? 220 : 450;
  const start = Date.now();
  bedFadeTimer = setInterval(() => {
    if (bedAudio !== track) {
      if (bedFadeTimer) clearInterval(bedFadeTimer);
      bedFadeTimer = null;
      return;
    }
    const t = Math.min(1, (Date.now() - start) / duration);
    track.volume = Math.min(1, Math.max(0, from + (target - from) * t));
    if (t >= 1) {
      if (bedFadeTimer) clearInterval(bedFadeTimer);
      bedFadeTimer = null;
    }
  }, 30);
}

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

async function playSfx(name: string, kind: 'sfx' | 'ambience' = 'sfx', strength: '' | '轻' | '重' = '', mesid = -1): Promise<void> {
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
    const blob = await resolveSoundBlob(picked);
    const url = URL.createObjectURL(blob);
    const track = new Audio(url);
    track.playbackRate = rate;
    const baseVol = Math.min(1, Math.max(0, gain * (Number.isFinite(busGain) ? busGain : 0.8)));
    track.volume = kind === 'ambience' && bedDucked ? baseVol * AMBIENCE_DUCK_FACTOR : baseVol;
    track.onended = () => URL.revokeObjectURL(url);
    track.onerror = () => URL.revokeObjectURL(url);
    if (kind === 'ambience') {
      // 同名氛围音正在播时无缝继续（不重启打断）；只有手动再点氛围音按钮才切换停止
      if (bedAudio && !bedAudio.paused && bedName === picked.name) {
        URL.revokeObjectURL(url);
        return;
      }
      if (bedAudio) stopAmbience(300);
      bedAudio = track;
      bedUrl = url;
      bedName = picked.name;
      bedMesid = mesid;
      bedBaseVolume = baseVol;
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
          const ambVol = Number(getSettings().general.ambienceVolume);
          const bus = Number.isFinite(ambVol) ? ambVol : 0.8;
          const blob = await resolveSoundBlob(pick);
          const url = URL.createObjectURL(blob);
          const track = new Audio(url);
          track.playbackRate = rate;
          const duckMul = bedDucked ? AMBIENCE_DUCK_FACTOR : 1;
          track.volume = Math.min(1, Math.max(0, gain * 0.9 * bus * duckMul));
          track.onended = () => URL.revokeObjectURL(url);
          track.onerror = () => URL.revokeObjectURL(url);
          void track.play().catch(() => URL.revokeObjectURL(url));
        }
      } catch {
        /* 放不出来就算了，别打断底子 */
      }
      scheduleDots();
    })();
  }, delay);
}

/** 照小手机 host-sounds.js：同楼同标签 60 秒内不重复自动触发（手动点芯片不受限制） */
const SOUND_COOLDOWN = 60000;
const soundFiredAt = new Map<string, number>();

function canFireSoundOnce(mesid: number, tagIndex: number): boolean {
  const key = `${mesid}:${tagIndex}`;
  const now = Date.now();
  const prev = soundFiredAt.get(key);
  if (prev !== undefined && now - prev < SOUND_COOLDOWN) return false;
  soundFiredAt.set(key, now);
  if (soundFiredAt.size > 200) {
    const oldest = soundFiredAt.keys().next().value;
    if (oldest !== undefined) soundFiredAt.delete(oldest);
  }
  return true;
}

/** 点单句声波时，把「上一句结束 → 本句开始」之间的音效/氛围音自动播出来（照小手机 voice() 逻辑） */
function cueSoundsForButton(button: HTMLElement): void {
  const mes = button.closest<HTMLElement>('.mes[mesid]');
  if (!mes) return;
  const mesid = Number(mes.getAttribute('mesid'));
  if (!Number.isInteger(mesid) || mesid < 0) return;
  const raw = String(ctxOf()?.chat?.[mesid]?.mes || '');
  if (!raw || !/<(?:sfx|ambience)\b/i.test(raw)) return;
  const lines = parseWithKnownFormats(raw, activeDialogueFormat());
  if (!lines.length) return;
  const allBtns = [...mes.querySelectorAll<HTMLElement>('[data-vv-play="1"]')];
  const idx = allBtns.indexOf(button);
  if (idx < 0 || idx >= lines.length) return;
  const from = idx > 0 ? lines[idx - 1].end : 0;
  const to = lines[idx].start;
  const tags = parseSounds(raw);
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i];
    if (tag.index >= from && tag.index < to && canFireSoundOnce(mesid, i)) {
      void playSoundTag(tag, mesid);
    }
  }
}

/** 停氛围音（带一点淡出，别硬切） */
function stopAmbience(fadeMs = 800): void {
  if (bedFadeTimer) {
    clearInterval(bedFadeTimer);
    bedFadeTimer = null;
  }
  if (dotTimer) {
    clearTimeout(dotTimer);
    dotTimer = null;
  }
  const track = bedAudio;
  const url = bedUrl;
  bedAudio = null;
  bedUrl = '';
  bedName = '';
  bedMesid = -1;
  if (!track) {
    if (url) URL.revokeObjectURL(url);
    return;
  }
  if (fadeMs <= 0) {
    try {
      track.pause();
    } catch {
      /* ignore */
    }
    if (url) URL.revokeObjectURL(url);
    return;
  }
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
      if (url) URL.revokeObjectURL(url);
    }
  }, 60);
}

function onClick(event: MouseEvent): void {
  if (!enabled()) return;
  const target = event.target as HTMLElement | null;
  if (!target?.closest) return;

  // 楼层尾部的「整楼」按钮已经去掉：播放入口在「更多」里的 CC 悬浮卡上。

  // 音效小按钮 → 从音效库里播（氛围音循环 + 点缀）
  const sfx = target.closest('[data-vv-sfx]') as HTMLElement | null;
  if (sfx) {
    event.preventDefault();
    event.stopPropagation();
    if (sfx.dataset.vvSfxStop === '1') {
      stopAmbience();
      report('info', '氛围音停了');
      return;
    }
    const kind = sfx.dataset.vvSfxKind === 'ambience' ? 'ambience' : 'sfx';
    const name = sfx.dataset.vvSfx || '';
    // 手动再点正在播的氛围音按钮 → 直接停掉（照小手机 tap()）
    if (kind === 'ambience' && bedAudio && bedName === name) {
      stopAmbience(500);
      report('info', `已暂停氛围音：${bedName || name}`);
      return;
    }
    const strength = (sfx.dataset.vvSfxStrength || '') as '' | '轻' | '重';
    const mesEl = sfx.closest<HTMLElement>('.mes[mesid]');
    const sfxMesid = mesEl ? Number(mesEl.getAttribute('mesid')) : -1;
    void playSfx(name, kind, strength, Number.isInteger(sfxMesid) ? sfxMesid : -1);
    return;
  }

  const button = target.closest('[data-vv-play="1"]') as HTMLElement | null;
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
let hookOffs: Array<() => void> = [];
let lastEnabled = false;
/** 上一次生效的台词格式：格式变了也要重画（原来只有开关翻转才重画） */
let lastFormat = '';

/* ── 两段式无痕标记（照抄 ST-iPhonie/core/protocol.js 的 markDialogue + waveMarks）──
   为什么必须分两段：
   1. 酒馆在 BEFORE_REGEX → 正则 → Markdown → DOMPurify → AFTER_MARKDOWN 的链路里，
      如果只在 AFTER_MARKDOWN 找 `<tts>`，Markdown 和 DOMPurify 早已把 `<tts>` 剥掉、转义或用 <q>/<em> 拆碎，
      导致正文里残留标签或干脆画不出声波；
   2. 如果在 BEFORE_REGEX 直接插 `<button>`，又会把角色卡的正则/隐藏块打断；
   3. 所以 BEFORE_REGEX 只把 `<tts>` / `<sfx>` / `<ambience>` 换成**不可见纯文本私有区字符**（零 HTML 标签，
      不干扰任何正则、隐藏块和 Markdown），等正则和 Markdown 全跑完，AFTER_MARKDOWN 再把存活下来的标记
      换成真正的声波 / 音效按钮！ */
const MARK_OPEN = '\uE000';
const MARK_MID = '\uE001';
const MARK_CLOSE = '\uE002';
const SFX_OPEN = '\uE003';
const SFX_CLOSE = '\uE004';
const MARK_BASE = 0xE100;
const DIALOGUE_MARK_RE = /\uE000([\uE100-\uE8FF])\uE001([\s\S]*?)\uE002/g;
const SFX_MARK_RE = /\uE003([\uE100-\uE8FF])\uE004/g;
const MARK_LEFTOVER_RE = /\uE000[\uE100-\uE8FF]?\uE001?|\uE002|\uE003[\uE100-\uE8FF]?|\uE004/g;
const FRAMED_BLOCK_RE = /```[\s\S]*?(?:```|$)|<(?:!doctype\s+html|html)\b[\s\S]*?(?:<\/html\s*>|$)/gi;

interface PendingMarks {
  lines: DialogueLine[];
  sounds: SoundTag[];
}

const pendingMarks = new Map<string, PendingMarks>();

function markKeyOf(meta: any): string {
  const id = Number(meta?.messageId);
  return Number.isInteger(id) && id >= 0 ? String(id) : '__last__';
}

function savePendingMarks(key: string, data: PendingMarks): void {
  pendingMarks.set(key, data);
  if (pendingMarks.size > 120) {
    const oldest = pendingMarks.keys().next().value;
    if (oldest !== undefined) pendingMarks.delete(oldest);
  }
}

function stripSoundTags(text: string): string {
  return String(text || '').replace(/<(sfx|ambience)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
}

function unmarkAll(text: string): string {
  return String(text || '')
    .replace(DIALOGUE_MARK_RE, '$2')
    .replace(SFX_MARK_RE, '')
    .replace(MARK_LEFTOVER_RE, '');
}

/** 检测某段文本内部是否存在被正则拆开的不成对 HTML 标签（成对的 <q>/<em>/<strong> 放行） */
function cutIntoHtml(html: string): boolean {
  let t = String(html).replace(/<br\s*\/?>/gi, '');
  let before = '';
  do {
    before = t;
    t = t.replace(/<([A-Za-z][\w-]*)(?:\s[^<>]*)?>([^<]*)<\/\1\s*>/g, '$2');
  } while (t !== before);
  return /<\/?[A-Za-z]/.test(t);
}

/** 单趟把原文里的 `<tts>` / `<i-tts>` / `<sfx>` / `<ambience>` 替换成不可见私有区标记 */
function markMessageBeforeRegex(text: string, format: string, key: string): string {
  const lines = parseWithKnownFormats(text, format);
  const sounds = parseSounds(text);
  if (!lines.length && !sounds.length) return text;
  savePendingMarks(key, { lines, sounds });

  type Span = { start: number; end: number; replacement: string };
  const spans: Span[] = [];
  lines.forEach((line, index) => {
    if (index >= 2000) return;
    const prefix = text.slice(0, line.start);
    let visible = '';
    if (line.translationFromTag) {
      if (!translationShownBefore(prefix, line.translation)) visible = `“${line.translation}” `;
    } else if (!line.tagOnly && line.translation) {
      visible = line.innerMark ? line.translation : `“${line.translation}”`;
    }
    spans.push({
      start: line.start,
      end: line.end,
      replacement: `${MARK_OPEN}${String.fromCharCode(MARK_BASE + index)}${MARK_MID}${visible}${MARK_CLOSE}`,
    });
  });
  sounds.forEach((tag, index) => {
    if (index >= 2000) return;
    spans.push({
      start: tag.index,
      end: tag.index + tag.raw.length,
      replacement: `${SFX_OPEN}${String.fromCharCode(MARK_BASE + index)}${SFX_CLOSE}`,
    });
  });
  spans.sort((a, b) => a.start - b.start);

  let out = '';
  let at = 0;
  for (const span of spans) {
    if (span.start < at) continue;
    out += text.slice(at, span.start) + span.replacement;
    at = span.end;
  }
  return out + text.slice(at);
}

/** 正则 + Markdown 跑完后，把存活的不可见标记还原成真正的声波 / 音效按钮 */
function renderMarksAfterMarkdown(html: string, key: string): string {
  if (!html.includes(MARK_OPEN) && !html.includes(SFX_OPEN)) return html;
  if (!enabled()) return unmarkAll(html);
  const data = pendingMarks.get(key) || pendingMarks.get('__last__');
  if (!data) return unmarkAll(html);

  // 代码块或整页 <html> 里的标记清掉，不往里面插按钮
  let out = html.replace(FRAMED_BLOCK_RE, (block) => unmarkAll(block));
  out = out.replace(DIALOGUE_MARK_RE, (_m, ch: string, inner: string) => {
    if (cutIntoHtml(inner)) return inner;
    const line = data.lines[ch.charCodeAt(0) - MARK_BASE];
    if (!line) return inner;
    const subTrans = line.translationFromTag
      ? line.translation
      : extractSubtitleText(line.translation || '', line.text);
    return `${inner}${waveMarkup({ role: line.role, emotion: line.emotion, text: line.text, translation: subTrans })}`;
  });
  out = out.replace(SFX_MARK_RE, (_m, ch: string) => {
    const tag = data.sounds[ch.charCodeAt(0) - MARK_BASE];
    return tag ? soundMarkup(tag) : '';
  });
  return out.replace(MARK_LEFTOVER_RE, '');
}

/** messageFormatter 钩子：BEFORE_REGEX 无痕打标 + AFTER_MARKDOWN 还原按钮（完全不破正则，也不被 DOMPurify 吃标签） */
function attachFormatter(): void {
  const ctx = getSTContext();
  const formatter = (ctx as any)?.messageFormatter;
  if (!formatter?.addHook) return;
  const beforeStage = formatter.stage?.BEFORE_REGEX;
  const afterStage = formatter.stage?.AFTER_MARKDOWN ?? formatter.stage?.AFTER_REGEX;
  if (beforeStage === undefined || afterStage === undefined) return;
  try {
    const off1 = formatter.addHook(
      (text: string, meta: any) => {
        if (meta?.isUser || meta?.isReasoning) return text;
        const format = activeDialogueFormat();
        if (!enabled()) return stripSoundTags(plainDialogue(text, format));
        return markMessageBeforeRegex(text, format, markKeyOf(meta));
      },
      { stage: beforeStage, order: 100 },
    );
    const off2 = formatter.addHook(
      (text: string, meta: any) => {
        if (meta?.isUser || meta?.isReasoning) return text;
        return renderMarksAfterMarkdown(text, markKeyOf(meta));
      },
      { stage: afterStage, order: 100 },
    );
    if (typeof off1 === 'function') hookOffs.push(off1);
    if (typeof off2 === 'function') hookOffs.push(off2);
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
    // 隐藏 / 取消隐藏之后重新画一遍：这两步有的版本不触发 DOM 变更
    'MESSAGE_HIDDEN',
    'MESSAGE_UNHIDDEN',
  ];
  for (const name of names) {
    const value = types[name];
    if (typeof value !== 'string') continue;
    const handler = (): void => {
      if (name === 'CHAT_CHANGED') {
        // 换聊天：停播、停氛围音，状态灯从头再来
        closeFloorMenu();
        stopPlayback(true);
        clearSfx();
        stopAmbience(300);
        ready.clear();
        played.clear();
        generating.clear();
        floorGenState.clear();
        healedFloors.clear();
        soundFiredAt.clear();
        altReuseChoice.clear();
        healedFloors.clear();
        pendingMarks.clear();
        hostDocument.querySelectorAll('.mes_text').forEach((node) => {
          delete (node as HTMLElement).dataset.vvWarmed;
        });
      }
      if (name === 'MESSAGE_DELETED' || name === 'MESSAGE_SWIPED' || name === 'MESSAGE_EDITED') {
        // 如果触发当前氛围音的楼层被删掉或被改掉了，自动淡出停掉氛围音
        if (bedAudio && bedMesid >= 0) {
          const msg = ctxOf()?.chat?.[bedMesid];
          const rawMes = String(msg?.mes || '');
          const stillHasAmb = !!msg && /<ambience\b/i.test(rawMes) && (!bedName || rawMes.includes(bedName));
          if (!stillHasAmb) stopAmbience(400);
        }
      }
      queueRender(name === 'CHAT_CHANGED' ? 80 : 40);
      // 隐藏 / 取消隐藏：宿主可能异步重画，稍后再补一次
      if (name === 'MESSAGE_HIDDEN' || name === 'MESSAGE_UNHIDDEN') {
        setTimeout(() => {
          if (enabled()) decorateAll();
        }, 260);
      }
    };
    try {
      const off = source.on(value, handler);
      eventOff.push(typeof off === 'function' ? off : () => source.removeListener?.(value, handler));
    } catch {
      /* 这个版本没有这个事件，跳过 */
    }
  }
}

let floorButtonObserver: MutationObserver | null = null;
let floorButtonRetry: ReturnType<typeof setInterval> | null = null;

/** 独立监听 #chat DOM 变化，同步补齐/清理楼层 CC 按钮，不被正文解析节流或异常拖累 */
function bindFloorButtons(): void {
  if (floorButtonObserver || floorButtonRetry) return;
  const attach = (): boolean => {
    const chat = hostDocument.getElementById('chat');
    if (!chat) return false;
    const MO = hostWindow.MutationObserver || MutationObserver;
    floorButtonObserver = new MO(() => ensureMessageButtons());
    floorButtonObserver.observe(chat, { childList: true, subtree: true });
    ensureMessageButtons();
    return true;
  };
  if (!attach()) {
    let tries = 0;
    floorButtonRetry = setInterval(() => {
      if (attach() || ++tries > 40) {
        if (floorButtonRetry) clearInterval(floorButtonRetry);
        floorButtonRetry = null;
      }
    }, 500);
  }
}

function unbindFloorButtons(): void {
  floorButtonObserver?.disconnect();
  floorButtonObserver = null;
  if (floorButtonRetry) {
    clearInterval(floorButtonRetry);
    floorButtonRetry = null;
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
  const MO = hostWindow.MutationObserver || MutationObserver;
  observer = new MO(() => queueRender(40));
  observer.observe(hostDocument.body, { childList: true, subtree: true });
  bindFloorButtons();
  decorateAll();
  // 后台静默补齐一次默认音效目录（不阻塞启动，已初始化过直接跳过）
  void ensureBuiltinSounds();
}

export function detachStory(): void {
  hostDocument.removeEventListener('click', onClick, true);
  hostDocument.getElementById(FLOAT_TOAST_ID)?.remove();
  removeSubtitleBar();
  stopPlayback(true);
  stopAudio();
  clearSfx();
  stopAmbience(0);
  unbindFloorButtons();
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
  for (const off of hookOffs.splice(0)) {
    try {
      off();
    } catch {
      /* ignore */
    }
  }
  pendingMarks.clear();
  healedFloors.clear();
  hooked = false;
  closeFloorMenu();
  cancelBatch();
  for (const timer of progressTimers.values()) clearTimeout(timer);
  progressTimers.clear();
  stopPlayback(true);
  stopAudio();
  clearSfx();
  stopAmbience(0);
  // 热更新时旧实例的 CC 监听指向已经卸载的 Vue / 旧闭包：连按钮一起清掉，新实例会重新挂
  hostDocument.querySelectorAll('.vv-floor-btn, .vv-mes-voice, .vv-mes-play, .vv-mes-lint, .vv-mes-progress').forEach((node) => node.remove());
}

/** 让酒馆按 message.mes 重画每一楼（切开关、换格式之后要重来一遍才干净；隐藏楼走同步假渲染） */
function rerenderChat(): boolean {
  const ctx = ctxOf();
  if (typeof ctx?.updateMessageBlock !== 'function') return false;
  const chat: any[] = Array.isArray(ctx?.chat) ? ctx.chat : [];
  chat.forEach((message, mesid) => {
    if (!isAiMessage(mesid)) return;
    try {
      if (message?.is_system) {
        message.is_system = false;
        try {
          ctx.updateMessageBlock(mesid, message);
        } finally {
          message.is_system = true;
        }
      } else {
        ctx.updateMessageBlock(mesid, message);
      }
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
    delete (node as HTMLElement).dataset.vvForced;
  });
  if (!now) {
    removeLegacyFloorButtons();
    hostDocument.querySelectorAll('.vv-floor-btn').forEach((node) => node.remove());
    // 顶一下重画：有的版本 updateMessageBlock 是异步渲染
    if (flipped || formatChanged) {
      setTimeout(() => {
        if (!enabled()) restorePlain();
      }, 260);
    }
    return;
  }
  decorateAll();
  syncSubtitleBarSettings();
  // 只有开关/格式真的变了才需要补一遍（宿主那边是异步重画的）
  if (flipped || formatChanged) {
    setTimeout(() => {
      if (enabled()) decorateAll();
    }, 260);
  }
}

/** 兜底：把已经注入的按钮换回纯文字（正文看起来和原来一样） */
function restorePlain(): void {
  hostDocument.querySelectorAll('[data-vv-play="1"]').forEach((node) => {
    const el = node as HTMLElement;
    const span = hostDocument.createElement('span');
    span.textContent = el.dataset.vvText || '';
    el.replaceWith(span);
  });
  hostDocument.querySelectorAll('[data-vv-sfx]').forEach((node) => {
    const el = node as HTMLElement;
    const span = hostDocument.createElement('span');
    span.textContent = el.dataset.vvSfx || '';
    el.replaceWith(span);
  });
  hostDocument.querySelectorAll('.vv-mes-voice, .vv-mes-play, .vv-floor-btn').forEach((node) => node.remove());
  hostDocument.querySelectorAll('.mes_text').forEach((node) => {
    delete (node as HTMLElement).dataset.vvDone;
    delete (node as HTMLElement).dataset.vvSfxMark;
    delete (node as HTMLElement).dataset.vvForced;
  });
}

/** v0.4.0：楼层只留一个 CC 按钮，旧的「配音」「整楼」按钮要清掉（升级后残留在 DOM 里） */
function removeLegacyFloorButtons(): void {
  hostDocument.querySelectorAll('.vv-mes-voice, .vv-mes-play').forEach((node) => node.remove());
}

export function storyStatus(): { enabled: boolean; hooked: boolean; observing: boolean } {
  return { enabled: enabled(), hooked, observing: !!observer };
}

/** 给手机调试用：手动跑一次注入 */
export function decorateNow(): number {
  decorateAll();
  return hostDocument.querySelectorAll('[data-vv-play="1"]').length;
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
  translation?: string;
  kind: 'line' | 'narration';
  /** 这一句开始之前要放的音效（上一句结束到本句开始之间的标记） */
  sounds: SoundTag[];
}

interface Session {
  mesid: number;
  queue: QueueItem[];
  /** 最后一句台词之后的尾声效/氛围音（如结尾关门声或 <ambience>停</ambience>） */
  tailSounds: SoundTag[];
  index: number;
  phase: PlayPhase;
  token: number;
  waiters: Array<() => void>;
}

const NARRATOR = '旁白';
let session: Session | null = null;
let sessionToken = 0;
let sessionAudio: HTMLAudioElement | null = null;
let sessionRevoke: (() => void) | null = null;
let sessionGainCleanup: (() => void) | null = null;
let sessionResolve: ((ok: boolean) => void) | null = null;

function sessionAlive(token: number): boolean {
  return !!session && session.token === token;
}

function clearSessionAudio(finished = false): void {
  const resolve = sessionResolve;
  sessionResolve = null;
  if (sessionGainCleanup) {
    try {
      sessionGainCleanup();
    } catch {
      /* ignore */
    }
    sessionGainCleanup = null;
  }
  if (sessionAudio) {
    try {
      sessionAudio.onended = null;
      sessionAudio.onerror = null;
      sessionAudio.pause();
    } catch {
      /* ignore */
    }
    sessionAudio = null;
  }
  if (sessionRevoke) {
    sessionRevoke();
    sessionRevoke = null;
  }
  if (resolve) resolve(finished);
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
  return Number.isFinite(gain) && gain > 0 ? Math.min(2.5, gain) : 1;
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
    const beforeRaw = raw.slice(cursor, line.start);
    const subTrans = line.translationFromTag
      ? line.translation
      : extractSubtitleText(beforeRaw || line.translation || '', line.text);
    items.push({ role: line.role, emotion: line.emotion, text: line.text, translation: subTrans, kind: 'line', sounds });
    cursor = line.end;
  }
  if (narrationOn()) {
    for (const piece of narrationPieces(raw.slice(cursor))) items.push({ role: NARRATOR, emotion: '', text: piece, kind: 'narration', sounds: [] });
  }
  return items;
}

/** 这一楼末尾（最后一句台词之后）的尾声效/氛围音 */
function tailSoundsFor(mesid: number): SoundTag[] {
  const raw = String(ctxOf()?.chat?.[mesid]?.mes || '');
  if (!raw || !/<(?:sfx|ambience)\b/i.test(raw)) return [];
  const lines = parseWithKnownFormats(raw, activeDialogueFormat());
  const tail = lines.length ? raw.slice(lines[lines.length - 1].end) : raw;
  return parseSounds(tail);
}

/** 正在标注 / 生成配音的楼层：CC 按钮点开时直接拦住，别叠两次请求 */
const floorBusy = new Set<number>();

/** CC 按钮的默认提示（楼层里只留这一个按钮） */
const FLOOR_TITLE = '标注台词 / 标注音效 / 生成配音 / 整楼播放';

function updateSessionPhase(phase: PlayPhase): void {
  if (!session) return;
  session.phase = phase;
  syncPlayButton();
}

/** CC 按钮不写字，用 title / data-vv-playing 表示整楼播放状态 */
function syncPlayButton(): void {
  hostDocument.querySelectorAll<HTMLElement>('.vv-floor-btn').forEach((button) => {
    const mesid = Number(button.dataset.vvFloor);
    const current = session && session.mesid === mesid ? session : null;
    const phase: PlayPhase = current ? current.phase : 'idle';
    button.dataset.vvPlaying = phase;
    if (button.dataset.vvBusy === '1') return;
    button.title =
      phase === 'idle'
        ? button.dataset.vvTagged === '1'
          ? '这一楼已经标注过：点开可以重标 / 整楼播放'
          : FLOOR_TITLE
        : phase === 'paused'
          ? '整楼播放已暂停：点开可以继续'
          : phase === 'generating'
            ? '整楼播放：正在生成下一句…'
            : '整楼播放中：点开可以暂停';
  });
}

/** 放掉"这一句之前"的音效标记 */
function playItemSounds(item: QueueItem, mesid = -1): void {
  for (const tag of item.sounds) void playSoundTag(tag, mesid);
}

/** 一条音效标记：音效随手放，氛围音当底子循环 / "停"就停 */
async function playSoundTag(tag: SoundTag, mesid = -1): Promise<void> {
  if (tag.stop) {
    stopAmbience(500);
    return;
  }
  if (!tag.name) return;
  await playSfx(tag.name, tag.kind, tag.strength, mesid);
}

function playBlobInSession(blob: Blob, gain: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    clearSessionAudio(false);
    sessionResolve = resolve;
    const created = createHostAudio(blob);
    sessionRevoke = created.revoke;
    const track = created.audio;
    sessionAudio = track;
    const gainPipe = attachAudioGain(track, gain);
    sessionGainCleanup = gainPipe.cleanup;
    track.onended = () => {
      if (!audio) setAmbienceDuck(false);
      clearSessionAudio(true);
    };
    track.onerror = () => {
      if (!audio) setAmbienceDuck(false);
      clearSessionAudio(false);
    };
    setAmbienceDuck(true);
    void gainPipe
      .prepare()
      .then(() => track.play())
      .catch(() => {
        if (!audio) setAmbienceDuck(false);
        clearSessionAudio(false);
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
      utter.onend = () => {
        if (!audio && !sessionAudio) setAmbienceDuck(false);
        resolve(true);
      };
      utter.onerror = () => {
        if (!audio && !sessionAudio) setAmbienceDuck(false);
        resolve(false);
      };
      setAmbienceDuck(true);
      synth.cancel();
      synth.speak(utter);
    } catch {
      if (!audio && !sessionAudio) setAmbienceDuck(false);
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
    playItemSounds(item, current.mesid);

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
      const reused = await resolveAltBlob(item, () => sessionAlive(token));
      if (!sessionAlive(token)) {
        generating.delete(key);
        setState(key, played.has(key) ? 'played' : ready.has(key) ? 'ready' : 'ungenerated');
        return;
      }
      if (reused) {
        blob = reused;
      } else {
        const result = await synthesize({ role: item.role, text: item.text, emotion: item.emotion, priority: 10 });
        blob = result.blob;
      }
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
    if (!sessionAlive(token)) {
      setState(key, played.has(key) ? 'played' : 'ready');
      return;
    }
    await waitIfPaused(token);
    if (!sessionAlive(token)) {
      setState(key, played.has(key) ? 'played' : 'ready');
      return;
    }
    updateSessionPhase('playing');
    playingKey = key;
    setState(key, 'playing');
    showSubtitleBar({
      role: item.role,
      text: item.translation || item.text,
      emotion: item.emotion,
      phase: 'playing',
      hasSession: true,
    });
    const finished = await playBlobInSession(blob, roleGain(item.role));
    if (playingKey === key) playingKey = '';
    if (!sessionAlive(token)) {
      setState(key, played.has(key) ? 'played' : 'ready');
      return;
    }
    if (finished) played.add(key);
    setState(key, played.has(key) ? 'played' : 'ready');
    current.index += 1;
  }
  if (session && session.token === token) {
    // 整楼播完最后一句后，顺手放掉最后一句之后的尾声效 / <ambience>停</ambience>
    for (const tag of session.tailSounds) void playSoundTag(tag, session.mesid);
    stopPlayback(false);
    report('success', '整楼念完了');
  }
}

/** 开始 / 暂停 / 继续 / 停止（同一个按钮） */
export function togglePlayback(mesid: number): void {
  if (!enabled()) return;
  if (session && session.mesid === mesid) {
    const synth = (hostWindow as any).speechSynthesis;
    if (session.phase === 'playing' || session.phase === 'generating') {
      if (sessionAudio) sessionAudio.pause();
      else if (synth?.speaking) synth.pause?.();
      if (!audio) setAmbienceDuck(false);
      updateSessionPhase('paused');
      updateSubtitlePhase('paused');
      return;
    }
    if (session.phase === 'paused') {
      const resumedSystem = !sessionAudio && synth?.paused;
      updateSessionPhase(sessionAudio || resumedSystem ? 'playing' : 'generating');
      updateSubtitlePhase('playing');
      const waiters = session.waiters.splice(0);
      for (const wake of waiters) wake();
      if (sessionAudio) {
        setAmbienceDuck(true);
        void sessionAudio.play().catch(() => undefined);
      } else if (resumedSystem) {
        setAmbienceDuck(true);
        synth.resume?.();
      }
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
  session = { mesid, queue, tailSounds: tailSoundsFor(mesid), index: 0, phase: 'generating', token: ++sessionToken, waiters: [] };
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
  if (!audio) setAmbienceDuck(false);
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

export interface FloorAudioInfo {
  mesid: number;
  hasVoice: boolean;
  hasSound: boolean;
  hasAudio: boolean;
  lines: number;
  sfx: number;
  ambience: number;
}

/** 扫描整篇聊天（含未渲染的隐藏楼），返回所有带有配音台词或音效/氛围音的楼层 mesid 列表（给目录脚本等第三方快速定位用） */
export function voicedFloors(): number[] {
  const chat = ctxOf()?.chat;
  if (!Array.isArray(chat)) return [];
  const fmt = activeDialogueFormat();
  const out: number[] = [];
  for (let i = 0; i < chat.length; i += 1) {
    const raw = String(chat[i]?.mes || '');
    if (!raw) continue;
    const maybeVoice = HAS_TAG.test(raw);
    const maybeSound = /<(?:sfx|ambience)\b/i.test(raw);
    if (!maybeVoice && !maybeSound) continue;
    if ((maybeVoice && parseWithKnownFormats(raw, fmt).length > 0) || (maybeSound && parseSounds(raw).length > 0)) {
      out.push(i);
    }
  }
  return out;
}

/** 查询某一楼的台词 / 音效统计（给目录脚本、第三方插件做精确徽章或筛选用） */
export function floorAudioInfo(mesid: number): FloorAudioInfo {
  const raw = String(ctxOf()?.chat?.[mesid]?.mes || '');
  const lines = raw && HAS_TAG.test(raw) ? parseWithKnownFormats(raw, activeDialogueFormat()).length : 0;
  const sounds = raw && /<(?:sfx|ambience)\b/i.test(raw) ? parseSounds(raw) : [];
  let sfx = 0;
  let ambience = 0;
  for (const tag of sounds) {
    if (tag.kind === 'ambience') ambience += 1;
    else sfx += 1;
  }
  return {
    mesid,
    hasVoice: lines > 0,
    hasSound: sounds.length > 0,
    hasAudio: lines > 0 || sounds.length > 0,
    lines,
    sfx,
    ambience,
  };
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

/** 把标注过的标记按模式去掉，还原成模型当初看到的正文（重标用） */
function stripTags(text: string, mode: 'both' | 'voice' | 'sound' = 'both'): string {
  let out = String(text || '');
  if (mode === 'both' || mode === 'voice') {
    out = out.replace(/<(?:i-)?tts\b[^>]*>[\s\S]*?<\/(?:i-)?tts>/gi, '');
  }
  if (mode === 'both' || mode === 'sound') {
    out = out.replace(/<(sfx|ambience)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  }
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function messageButton(mesid: number): HTMLElement | null {
  return hostDocument.querySelector<HTMLElement>(`.vv-floor-btn[data-vv-floor="${mesid}"]`);
}

/* ── 楼层「更多」里的配音入口 + 悬浮菜单（v0.3.0，用户 2026-12-12 要的） ─────
   为什么放「更多」里：楼层按钮那一排已经够挤了，配音是低频但重要的动作，
   塞进 ⋯ 展开的 extraMesButtons 里最合适；图标故意用"声波 + 笔"的组合，不走大众化的喇叭。
   点开是一块跟着按钮走的悬浮卡：标注台词 / 标注音效 / 标注台词并生成配音 / 整楼播放。 */

const FLOOR_MENU_ID = 'vv-floor-menu';

const FLOOR_ICONS: Record<string, string> = {
  annotate: '<i class="fa-solid fa-closed-captioning" aria-hidden="true"></i>',
  'annotate-both': '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>',
  'annotate-voice': '<i class="fa-solid fa-closed-captioning" aria-hidden="true"></i>',
  'annotate-sound': '<i class="fa-solid fa-volume-low" aria-hidden="true"></i>',
  'annotate-play': '<i class="fa-solid fa-volume-high" aria-hidden="true"></i>',
  play: '<i class="fa-solid fa-play" aria-hidden="true"></i>',
  'stop-ambience': '<i class="fa-solid fa-circle-pause" aria-hidden="true"></i>',
};

let closeMenuOutside: ((event: Event) => void) | null = null;
let closeMenuScroll: (() => void) | null = null;

function closeFloorMenu(): void {
  hostDocument.getElementById(FLOOR_MENU_ID)?.remove();
  if (closeMenuOutside) {
    hostDocument.removeEventListener('pointerdown', closeMenuOutside, true);
    closeMenuOutside = null;
  }
  if (closeMenuScroll) {
    hostWindow.removeEventListener('scroll', closeMenuScroll, true);
    closeMenuScroll = null;
  }
}

/** 悬浮卡：跟着「更多」里那颗按钮走，出了屏幕就翻到里面 */
function openFloorMenu(mesid: number, anchor: HTMLElement): void {
  closeFloorMenu();
  const raw = String(ctxOf()?.chat?.[mesid]?.mes || '');
  const lines = parseWithKnownFormats(raw, activeDialogueFormat());
  const sounds = parseSounds(raw);
  const voiceTagged = lines.length > 0;
  const soundTagged = sounds.length > 0;
  const anyTagged = voiceTagged || soundTagged;
  const isBusy = floorBusy.has(mesid);
  const gen = floorGenState.get(mesid);
  const readyCount = lines.filter((l) => ready.has(keyOf({ role: l.role, emotion: l.emotion, text: l.text }))).length;
  const curPlay = session && session.mesid === mesid ? session : null;

  const headStatus = isBusy
    ? gen && gen.total > 0
      ? `正在生成配音（${gen.done}/${gen.total} 句）`
      : '正在标注中…'
    : anyTagged
      ? `本楼已标注（${lines.length} 句${soundTagged ? ` · ${sounds.length} 音效` : ''}）`
      : '本楼尚未标注';

  const genSuffix =
    gen && gen.running && gen.total > 0
      ? `（已生成 ${gen.done}/${gen.total} 句）`
      : lines.length > 0
        ? `（已生成 ${readyCount}/${lines.length} 句）`
        : '';

  const playTitle = curPlay
    ? `整楼播放（第 ${Math.min(curPlay.index + 1, curPlay.queue.length)}/${curPlay.queue.length} 句 · ${curPlay.phase === 'paused' ? '已暂停' : '播放中'}）`
    : lines.length > 0
      ? `整楼播放（已生成 ${readyCount}/${lines.length} 句）`
      : '整楼播放';

  const playHint = curPlay
    ? curPlay.phase === 'paused'
      ? '点一下继续往下播放'
      : '点一下暂停整楼播放'
    : '从头一句一句往下播放（含音效 / 氛围音 / 旁白）';

  const box = hostDocument.createElement('div');
  box.id = FLOOR_MENU_ID;
  box.className = 'vv-floor-menu';
  box.dataset.vvTheme = theme.mode;
  const item = (act: string, title: string, hint: string, disabled = false): string =>
    `<button type="button" class="vv-floor-item" data-vv-floor-act="${act}"${disabled ? ' disabled style="opacity:0.5;cursor:not-allowed"' : ''}>` +
    `<span class="vv-floor-ico">${FLOOR_ICONS[act] || ''}</span>` +
    `<span class="vv-floor-text"><b>${title}</b><small>${hint}</small></span>` +
    `</button>`;
  const menuCfg = getSettings().general.floorMenuItems;
  const rows: string[] = [];
  if (menuCfg.annotateBoth) {
    rows.push(
      item(
        'annotate-both',
        '标注台词和音效',
        anyTagged ? '本楼已标注，点击会重新标注台词、音效与氛围音' : '同时标注本楼台词、音效与氛围音',
        isBusy,
      ),
    );
  }
  if (menuCfg.annotateVoice) {
    rows.push(
      item(
        'annotate-voice',
        '标注台词',
        voiceTagged ? '本楼已标注台词，点击会重新标注台词' : '只标注台词，不标注音效',
        isBusy,
      ),
    );
  }
  if (menuCfg.annotateSound) {
    rows.push(
      item(
        'annotate-sound',
        '标注音效',
        soundTagged ? '本楼已标注音效，点击会重新标注音效与氛围音' : '只标注音效与氛围音，不标注台词',
        isBusy,
      ),
    );
  }
  if (menuCfg.annotatePlay) {
    rows.push(
      item(
        'annotate-play',
        `标注并生成配音${genSuffix}`,
        isBusy
          ? '本楼正在处理中，请稍候'
          : anyTagged
            ? '本楼已标注，点击会重新标注并立刻生成配音'
            : '标注台词与音效，标完立刻生成配音',
        isBusy,
      ),
    );
  }
  if (menuCfg.play) {
    rows.push(item('play', playTitle, playHint));
  }
  if (menuCfg.stopAmbience && bedAudio) {
    rows.push(item('stop-ambience', '暂停氛围音', `正在播放：${bedName || '氛围音'}，点一下停`));
  }
  if (!rows.length) {
    rows.push(`<div class="vv-floor-head" style="opacity:0.7">已在设置里隐藏全部菜单项</div>`);
  }
  box.innerHTML = `<div class="vv-floor-head">#${mesid} · ${headStatus}</div>` + rows.join('');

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
  closeMenuScroll = () => closeFloorMenu();
  hostWindow.addEventListener('scroll', closeMenuScroll, { once: true, capture: true });
}

/** 悬浮卡上的三个动作 */
async function runFloorAction(mesid: number, action: string): Promise<void> {
  if (action === 'stop-ambience') {
    stopAmbience(400);
    report('info', '已暂停氛围音');
    return;
  }
  if (!Number.isInteger(mesid) || mesid < 0) return;
  if (action === 'play') {
    togglePlayback(mesid);
    return;
  }
  if (floorBusy.has(mesid)) {
    report('info', `#${mesid} 正在标注中，请稍候…`);
    return;
  }

  const raw = String(ctxOf()?.chat?.[mesid]?.mes || '');
  const lines = parseWithKnownFormats(raw, activeDialogueFormat());
  const sounds = parseSounds(raw);
  const voiceTagged = lines.length > 0;
  const soundTagged = sounds.length > 0;
  const anyTagged = voiceTagged || soundTagged;

  if (action === 'annotate' || action === 'annotate-both') {
    if (anyTagged) {
      const ok = await showFloatConfirm(
        `重新标注 #${mesid}？`,
        `本楼已有 ${lines.length} 句台词${soundTagged ? ` · ${sounds.length} 个音效` : ''}，确定清除旧标记并重新标注吗？`,
      );
      if (!ok) return;
    }
    const wantTts = autoTtsOn();
    await annotateMessage(mesid, { prefetch: wantTts, progress: wantTts, mode: 'both', force: anyTagged });
    return;
  }
  if (action === 'annotate-voice') {
    if (voiceTagged) {
      const ok = await showFloatConfirm(
        `重新标注 #${mesid} 台词？`,
        `本楼已有 ${lines.length} 句台词标记，确定清除旧台词标记并重新标注吗？`,
      );
      if (!ok) return;
    }
    const wantTts = autoTtsOn();
    await annotateMessage(mesid, { prefetch: wantTts, progress: wantTts, mode: 'voice', force: voiceTagged });
    return;
  }
  if (action === 'annotate-sound') {
    if (soundTagged) {
      const ok = await showFloatConfirm(
        `重新标注 #${mesid} 音效？`,
        `本楼已有 ${sounds.length} 个音效/氛围音标记，确定清除旧音效标记并重新标注吗？`,
      );
      if (!ok) return;
    }
    await annotateMessage(mesid, { prefetch: false, mode: 'sound', force: soundTagged });
    return;
  }
  if (action === 'annotate-play') {
    if (anyTagged) {
      const ok = await showFloatConfirm(
        `重新标注并配音 #${mesid}？`,
        `本楼已有 ${lines.length} 句台词${soundTagged ? ` · ${sounds.length} 个音效` : ''}，确定清除旧标记重新标注并立刻生成配音吗？`,
        '重新标注并配音',
      );
      if (!ok) return;
    }
    await annotateMessage(mesid, { prefetch: true, progress: true, mode: 'both', force: anyTagged });
  }
}

/** 对外：第三方脚本也能调楼层动作（annotate / annotate-play / play） */
export function floorAction(mesid: number, action: string): Promise<void> {
  return runFloorAction(mesid, action);
}

/**
 * 隐藏楼的同步假渲染（照 stiphonie-patch/src/core/hidden.js）：
 * 临时把 m.is_system 设为 false → 同步调用 updateMessageBlock（完整走酒馆正则 + Markdown + AFTER_MARKDOWN 钩子）
 * → 立刻在 finally 里改回 true。不存盘、没有 await、绝不拿原始 mes 覆盖正则隐藏的内容。
 */
/**
 * 自愈重画：当脚本热更新/加载晚于聊天渲染，或隐藏楼/第三方美化重画丢了声波时，
 * 按原楼重走一次酒馆 `updateMessageBlock`（走两段式无痕钩子，完整保留正则与排版），每楼每份正文只触发一次防循环。
 */
const healedFloors = new Map<number, { raw: string; at: number }>();

function healFloor(mesid: number, raw: string): void {
  const ctx = ctxOf();
  const message = ctx?.chat?.[mesid];
  if (!message || typeof ctx?.updateMessageBlock !== 'function') return;
  const last = healedFloors.get(mesid);
  if (last && last.raw === raw && Date.now() - last.at < 3000) return;
  healedFloors.set(mesid, { raw, at: Date.now() });
  if (message.is_system) {
    message.is_system = false;
    try {
      ctx.updateMessageBlock(mesid, message);
    } catch {
      /* ignore */
    } finally {
      message.is_system = true;
    }
  } else {
    try {
      ctx.updateMessageBlock(mesid, message);
    } catch {
      /* ignore */
    }
  }
}

/** 遍历所有不重复的楼层 DOM 节点（跳过缺省 mesid 的占位节点） */
function forEachFloor(visitor: (element: HTMLElement, mesid: number, chat: any[]) => void): void {
  const chat: any[] = Array.isArray(ctxOf()?.chat) ? ctxOf().chat : [];
  const seen = new Set<number>();
  // 隐藏楼（/hide）可能不在 #chat 里面，或没有 .extraMesButtons；两种都兜一下
  const list = hostDocument.querySelectorAll<HTMLElement>('#chat .mes, .mes[is_system="true"], .mes.is_system');
  list.forEach((element) => {
    const mesidAttr = element.getAttribute('mesid');
    if (mesidAttr === null || mesidAttr.trim() === '') return;
    const mesid = Number(mesidAttr);
    if (!Number.isInteger(mesid) || mesid < 0 || seen.has(mesid)) return;
    seen.add(mesid);
    visitor(element, mesid, chat);
  });
}

/**
 * 每条 AI 楼尾部只挂**一个 CC 按钮**（v0.4.0，用户要求）。
 * 独立于正文装饰同步执行：只负责校验与补齐/清理楼层按钮，不触发整楼重绘。
 */
function ensureMessageButtons(): void {
  if (!enabled()) return;
  removeLegacyFloorButtons();
  forEachFloor((element, mesid, chat) => {
    const wanted = isAiMessage(mesid);
    const isHiddenFloor =
      element.getAttribute('is_system') === 'true' ||
      element.classList.contains('is_system') ||
      chat[mesid]?.is_system === true;
    const extra = element.querySelector('.extraMesButtons');
    const visibleBar = element.querySelector('.mes_buttons');
    // 普通楼固定只挂 .extraMesButtons（与相册/柏宝绘一致）；隐藏楼优先挂 .mes_buttons（否则 .extraMesButtons 默认被酒馆隐藏）
    const desiredHolder = isHiddenFloor ? visibleBar || extra : extra;
    let floorBtn = element.querySelector('.vv-floor-btn') as HTMLElement | null;

    if (!wanted) {
      if (floorBtn && floorBtn.dataset.vvBusy !== '1') floorBtn.remove();
      return;
    }
    if (!desiredHolder) return;

    if (floorBtn && floorBtn.parentElement !== desiredHolder) {
      desiredHolder.appendChild(floorBtn);
    }
    if (!floorBtn) {
      floorBtn = hostDocument.createElement('div');
      // 与 ST 原生按钮及相册脚本一致：直接在 .mes_button 上挂 fa-solid fa-closed-captioning，避免子元素 <i> 样式被主题吞掉
      floorBtn.className = 'mes_button fa-solid fa-closed-captioning vv-floor-btn';
      floorBtn.dataset.vvFloor = String(mesid);
      floorBtn.title = FLOOR_TITLE;
      floorBtn.setAttribute('role', 'button');
      floorBtn.setAttribute('tabindex', '0');
      const activate = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        if (floorBusy.has(mesid)) {
          report('info', `#${mesid} 正在标注中，请稍候…`);
          return;
        }
        openFloorMenu(mesid, floorBtn!);
      };
      floorBtn.addEventListener('click', activate);
      floorBtn.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') activate(event);
      });
      desiredHolder.appendChild(floorBtn);
    }

    const raw = String(chat[mesid]?.mes || '');
    const tagged = hasTags(raw);
    const busy = floorBusy.has(mesid);
    floorBtn.dataset.vvTagged = tagged ? '1' : '';
    floorBtn.dataset.vvBusy = busy ? '1' : '';
    if (busy) {
      floorBtn.setAttribute('aria-disabled', 'true');
      floorBtn.style.opacity = '0.45';
      floorBtn.style.cursor = 'not-allowed';
    } else {
      floorBtn.removeAttribute('aria-disabled');
      floorBtn.style.opacity = '';
      floorBtn.style.cursor = '';
      floorBtn.title = tagged
        ? '这一楼已经标注过：点开可以重标 / 整楼播放'
        : FLOOR_TITLE;
    }
  });
}

/** 正文自愈重画与标签语法错误提示（与按钮注入解耦，避免重绘冲掉刚挂上的按钮） */
function healAndLintFloors(): void {
  if (!enabled()) return;
  forEachFloor((element, mesid, chat) => {
    if (!isAiMessage(mesid)) return;
    const host = element.querySelector<HTMLElement>('.mes_text');
    if (!host) return;
    const raw = String(chat[mesid]?.mes || '');
    const tagged = hasTags(raw);

    // 自愈：正文里确实有合法台词/音效标签，但当前 DOM 里一颗声波/音效按钮都没画出来（常见于加载/热更新晚于聊天渲染、或隐藏楼、或标签被 Markdown 拆开）
    const hasSoundRaw = /<(?:sfx|ambience)\b/i.test(raw);
    if (
      (tagged || hasSoundRaw) &&
      hooked &&
      !element.querySelector('.edit_textarea, #curEditTextarea') &&
      !host.querySelector('[data-vv-play="1"], [data-vv-sfx]')
    ) {
      const validVoice = tagged && parseWithKnownFormats(raw, activeDialogueFormat()).length > 0;
      const validSound = hasSoundRaw && parseSounds(raw).length > 0;
      if (validVoice || validSound) healFloor(mesid, raw);
    }

    // 标签写歪了就在楼层尾上挂一句原因（手机上 title 看不见，所以要有可见的字）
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
    if (message.is_system) {
      // 隐藏楼：临时取消隐藏做同步重画再立刻恢复，完整走酒馆正则
      message.is_system = false;
      try {
        ctx.updateMessageBlock?.(mesid, message);
      } finally {
        message.is_system = true;
      }
    } else {
      ctx.updateMessageBlock?.(mesid, message);
    }
  } catch {
    /* 有的版本签名不同，忽略 */
  }
}

function refreshFloorDom(mesid: number, _text: string): HTMLElement | null {
  const host = hostDocument.querySelector<HTMLElement>(`.mes[mesid="${mesid}"] .mes_text`);
  if (!host) return null;
  // 绝不用原始 mes 覆盖 host.textContent（那样会绕过酒馆正则、把被正则屏蔽/隐藏的内容全部暴露出来）
  delete host.dataset.vvDone;
  delete host.dataset.vvSfxMark;
  delete host.dataset.vvForced;
  decorateNode(host);
  decorateSounds(host);
  return host;
}

/* ── 标注后补角色 / 自动挑音色（v0.4.0） ─────────────────────────────── */

/** 现有角色里最常用的引擎（新角色默认用它） */
function mostUsedEngine(): string {
  const count = new Map<string, number>();
  for (const role of getSettings().roles) {
    const engine = String(role.engine || '').trim();
    if (engine) count.set(engine, (count.get(engine) || 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'fish';
}

function setRoleById(rows: RoleBinding[], id: string, patch: Partial<RoleBinding>): void {
  const index = rows.findIndex((row) => row.id === id);
  if (index >= 0) rows[index] = { ...rows[index], ...patch };
}

function speakerProfile(name: string, lines: DialogueLine[], story: string): string {
  const said = lines.filter((line) => line.role === name).map((line) => line.text).slice(-6);
  const mentions = String(story || '')
    .split(/[。！？!?\n]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 2 && part.includes(name))
    .slice(-6);
  const parts = [`名字：${name}`];
  if (said.length) parts.push(`TA 说过的话：\n${said.map((line) => `- ${line}`).join('\n').slice(0, 800)}`);
  if (mentions.length) parts.push(`剧情里提到 TA 的地方：\n${mentions.map((line) => `- ${line}`).join('\n').slice(0, 1200)}`);
  return parts.join('\n\n');
}

/** 自动挑音色：把本楼所有缺音色的角色合并成**一次** AI 请求统一挑完并写回 */
async function autoPickRoles(
  names: string[],
  lines: DialogueLine[],
  story: string,
  channel: StoryChannel,
): Promise<{ picked: string[]; note: string }> {
  if (!names.length) return { picked: [], note: '' };
  let favorites: FavoriteVoice[] = [];
  try {
    favorites = await listFavorites();
  } catch {
    favorites = [];
  }
  if (!favorites.length) return { picked: [], note: '音色库是空的：先去音色页收藏几个音色，再开自动挑' };

  const targets = names
    .map((name) => ({ name, route: findRole(name) }))
    .filter((item): item is { name: string; route: RoleBinding } => !!item.route && !item.route.voice);
  if (!targets.length) return { picked: [], note: '' };

  const targetNameSet = new Set(targets.map((t) => t.name));
  const pool = favorites.filter((voice) => !voice.exclusiveTo || targetNameSet.has(voice.exclusiveTo)).slice(0, 60);
  if (!pool.length) return { picked: [], note: '音色库里没有可用候选（都被其他角色独占了）' };

  const candidates = pool.map((voice) => ({
    label: [
      `[${voice.engine}]`,
      voice.name || voice.voice,
      voice.lang,
      genderLabel(voice.gender),
      ageLabel(voice.age),
      voice.tags.join('、'),
      voice.note,
    ]
      .filter(Boolean)
      .join(' · '),
  }));

  try {
    const { pickVoicesBatchWithAI } = await import('./model');
    const roleInputs = targets.map((t) => ({
      name: t.name,
      profile: `${speakerProfile(t.name, lines, story)}\n台词语言：${t.route.language || getSettings().general.defaultLanguage || 'zh'}`,
    }));
    const choices = await pickVoicesBatchWithAI(roleInputs, candidates, { channel });
    const picked: string[] = [];
    const settings = getSettings();
    const rows = [...settings.roles];
    for (const target of targets) {
      const choice = choices.get(target.name);
      if (!choice) continue;
      const voice = pool[choice.index];
      if (!voice) continue;
      const current = findRole(target.name);
      if (!current) continue;
      setRoleById(rows, current.id, {
        engine: voice.engine,
        voice: voice.voice,
        voiceName: voice.name || '',
        model: '',
        autoVoice: true,
        autoReason: `自动挑音色：${voice.name || voice.voice}${choice.reason ? `（${choice.reason}）` : ''}`,
        needsVoice: false,
      });
      picked.push(target.name);
    }
    if (picked.length) updateSettings({ roles: rows });
    return { picked, note: '' };
  } catch (error) {
    return { picked: [], note: `自动挑音色失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * 标注后把说话但没登记的人补进配音页：
 * - 没有角色 → 建一条（缺音色，标 `待配音` 提醒）；
 * - 有角色但没音色 → 也标 `待配音`；
 * - 开了「自动挑音色」→ 再调一次 AI，从收藏库里挑一个写回去。
 */
async function ensureSpeakerRoles(
  speakers: string[],
  lines: DialogueLine[],
  story: string,
  channel: StoryChannel,
): Promise<{ created: number; missing: string[]; picked: string[]; note: string }> {
  const names = [...new Set(speakers.map((name) => String(name || '').trim()).filter((name) => name && !name.includes('{{')))];
  if (!names.length) return { created: 0, missing: [], picked: [], note: '' };
  const settings = getSettings();
  const rows = [...settings.roles];
  const engine = mostUsedEngine();
  const chatId = currentChatId();
  const cardId = currentCardId();
  const scope: RoleBinding['scope'] = chatId ? 'chat' : cardId ? 'role' : 'global';
  let created = 0;
  const missing: string[] = [];
  for (const name of names) {
    const route = findRole(name);
    if (!route) {
      rows.push({
        id: `role_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        name,
        alias: '',
        scope,
        cardId: scope === 'role' ? cardId : '',
        chatId: scope === 'chat' ? chatId : '',
        engine,
        model: '',
        voice: '',
        language: settings.general.defaultLanguage || 'zh',
        volume: 1,
        speed: 1,
        testLine: '',
        testEmotion: '',
        useTestLine: false,
        needsVoice: true,
      });
      created += 1;
      missing.push(name);
    } else if (!route.voice) {
      setRoleById(rows, route.id, { needsVoice: true });
      missing.push(name);
    }
  }
  if (created || missing.length) updateSettings({ roles: rows });
  let picked: string[] = [];
  let note = '';
  if (missing.length && settings.general.autoVoice === true) {
    const result = await autoPickRoles(missing, lines, story, channel);
    picked = result.picked;
    note = result.note;
  }
  return { created, missing, picked, note };
}

/* ── 生成配音进度（楼层尾部一行字，不是按钮） ───────────────────────── */

const progressTimers = new Map<number, ReturnType<typeof setTimeout>>();
const floorGenState = new Map<number, { done: number; total: number; running: boolean }>();

function progressNode(mesid: number): HTMLElement | null {
  return hostDocument.querySelector<HTMLElement>(`.vv-mes-progress[data-vv-progress="${mesid}"]`);
}

function setGenProgress(mesid: number, done: number, total: number, finished = false): void {
  floorGenState.set(mesid, { done, total, running: !finished });
  const host = hostDocument.querySelector<HTMLElement>(`.mes[mesid="${mesid}"] .mes_text`);
  let chip = progressNode(mesid);
  if (!host) return;
  if (!chip) {
    chip = hostDocument.createElement('span');
    chip.className = 'vv-mes-progress';
    chip.dataset.vvProgress = String(mesid);
    host.parentElement?.insertBefore(chip, host.nextSibling);
  }
  chip.textContent = finished ? `生成配音完成（${done}/${total}）` : `生成配音（${done}/${total}）`;
  const old = progressTimers.get(mesid);
  if (old) clearTimeout(old);
  if (finished) {
    progressTimers.set(mesid, setTimeout(() => {
      progressNode(mesid)?.remove();
      progressTimers.delete(mesid);
      floorGenState.delete(mesid);
    }, 5000));
  }
}

function clearGenProgress(mesid: number): void {
  const timer = progressTimers.get(mesid);
  if (timer) clearTimeout(timer);
  progressTimers.delete(mesid);
  progressNode(mesid)?.remove();
}


async function annotateMessage(
  mesid: number,
  options: { auto?: boolean; force?: boolean; prefetch?: boolean; progress?: boolean; mode?: 'voice' | 'sound' | 'both' } = {},
): Promise<boolean> {
  const ctx = ctxOf();
  const message = ctx?.chat?.[mesid];
  if (!message) {
    console.warn('[voice] 找不到这一楼', mesid);
    return false;
  }
  const raw = String(message.mes || '');
  if (!raw.trim()) return false;
  const mode = options.mode || 'both';
  if (hasTags(raw) && !options.force && mode !== 'sound') {
    // 已经标过台词：不再重复花模型调用；如果用户点的是「标注台词并生成配音」，补跑一遍生成配音
    if (!options.auto) decorateAll();
    if (options.prefetch && !options.auto) {
      const parsed = parseWithKnownFormats(raw, activeDialogueFormat());
      const refs: LineRef[] = parsed.map((line) => ({ role: line.role, emotion: line.emotion, text: line.text }));
      const readyCount = refs.filter((line) => voiceStatus(line.role).ready).length;
      if (options.progress && readyCount) {
        clearGenProgress(mesid);
        setGenProgress(mesid, 0, readyCount);
        await prefetchLines(refs, (done, total) => setGenProgress(mesid, done, total), true);
        setGenProgress(mesid, readyCount, readyCount, true);
      } else if (refs.length) {
        void prefetchLines(refs, undefined, true);
      }
    }
    return true;
  }
  if (floorBusy.has(mesid)) return false;
  const storyText = options.force ? stripTags(raw, mode) : raw;
  if (!storyText.trim()) {
    report('warning', '这一楼去掉标注标记之后没有正文了，跳过');
    return false;
  }

  const channel: StoryChannel = getSettings().general.storyChannel;
  const modeText = mode === 'voice' ? '台词' : mode === 'sound' ? '音效' : '台词 / 音效';
  clearGenProgress(mesid);
  const button = messageButton(mesid);
  if (button) {
    button.dataset.vvBusy = '1';
    button.setAttribute('aria-disabled', 'true');
    button.style.opacity = '0.45';
    button.style.cursor = 'not-allowed';
    button.title = `正在标注${modeText}…`;
  }
  floorBusy.add(mesid);
  if (!options.auto && !batchQuiet) {
    report('info', options.prefetch ? `#${mesid}：正在标注台词…标完会生成配音` : `#${mesid}：正在标注${modeText}…`);
  }
  try {
    const { annotateReply } = await import('./model');
    const result = await annotateReply(storyText, { channel, format: activeDialogueFormat(), mode });
    await writeBack(ctx, mesid, message, result.text);
    const host = refreshFloorDom(mesid, result.text);
    const parsed = parseWithKnownFormats(result.text, activeDialogueFormat());
    const roles = mode === 'sound'
      ? { created: 0, missing: [] as string[], picked: [] as string[], note: '' }
      : await ensureSpeakerRoles(result.speakers, parsed, storyText, channel);
    // 补角色 / 自动挑音色写回后，立刻同步楼层里刚画出来的声波按钮（unbound → ungenerated）
    syncWaveBindings();
    const waves = parsed.filter((line) => !!line.role).length;
    const sfxCount = host ? host.querySelectorAll('[data-vv-sfx]').length : result.sounds;

    if (!batchQuiet) {
      const bits = [`#${mesid} 标注好了：${waves} 句台词${sfxCount ? ` · ${sfxCount} 个音效` : ''}`];
      if (roles.created) bits.push(`新建 ${roles.created} 个角色（待配音）`);
      if (roles.picked.length) bits.push(`自动挑好了 ${roles.picked.join('、')} 的音色`);
      else if (roles.missing.length && getSettings().general.autoVoice !== true) bits.push(`${roles.missing.join('、')} 还没音色，去配音页配一下`);
      report(roles.missing.length && !roles.picked.length ? 'warning' : 'success', bits.join(' · '));
      if (result.truncated) report('warning', `#${mesid} 模型输出达到上限被截断，后半段可能有漏标（建议换更大输出的模型或重试）`);
      if (result.unmatched) report('warning', `有 ${result.unmatched} 句没能在正文里精确找到，已跳过（原句必须一字不差）`);
      if (roles.note) report('warning', roles.note);
    }

    const shouldGenTts = mode !== 'sound' && parsed.length > 0 && (options.prefetch === true || (options.prefetch !== false && autoTtsOn()));
    if (shouldGenTts) {
      const refs: LineRef[] = parsed.map((line) => ({ role: line.role, emotion: line.emotion, text: line.text }));
      const readyCount = refs.filter((line) => voiceStatus(line.role).ready).length;
      if ((options.progress || autoTtsOn()) && readyCount) {
        clearGenProgress(mesid);
        setGenProgress(mesid, 0, readyCount);
        await prefetchLines(refs, (done, total) => setGenProgress(mesid, done, total), true);
        setGenProgress(mesid, readyCount, readyCount, true);
      } else if (readyCount) {
        void prefetchLines(refs, undefined, true);
      }
    }
    return true;
  } catch (error) {
    const message2 = error instanceof Error ? error.message : String(error);
    console.warn('[voice] 标注失败', message2);
    report('error', `标注失败：${message2}`);
    return false;
  } finally {
    floorBusy.delete(mesid);
    const liveBtn = messageButton(mesid) || button;
    if (liveBtn) {
      liveBtn.dataset.vvBusy = '';
      liveBtn.removeAttribute('aria-disabled');
      liveBtn.style.opacity = '';
      liveBtn.style.cursor = '';
      liveBtn.title = hasTags(String(message.mes || '')) ? '这一楼已经标注过：点开可以重标 / 整楼播放' : FLOOR_TITLE;
    }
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
    for (const eventName of [types.MESSAGE_RECEIVED, types.MESSAGE_SWIPED]) {
      if (typeof eventName !== 'string') continue;
      const off = ctx.eventSource.on(eventName, onChange);
      eventOff.push(typeof off === 'function' ? off : () => ctx.eventSource.removeListener?.(eventName, onChange));
    }
  } catch (error) {
    console.warn('[voice] 自动标注钩子挂不上', error);
  }
}

export function annotateNow(mesid: number): Promise<boolean> {
  return annotateMessage(mesid);
}

export { ensureMessageButtons, playSfx, refreshFloorDom };
