import { hostWindow } from './env';

/**
 * 朗读规则与提示词（WORK.md §8.1 / §7-D7/D8/D9，对照小手机
 * `core/prompt-rule-defaults.js` 的 `voice-rules` 块 + `core/prompt-rules.js` 的模板引擎）。
 *
 * 小手机那份是 102KB / 37 块的完整提示词库；这里先落**最值钱的 8 段朗读规则** +
 * 模板引擎 + 「只发给在场角色」的拼装逻辑，界面在设置 → 正文配音里可看可改。
 *
 * 规则文本是给**文字模型**看的，不是给语音引擎的，所以写清楚"这部分只管台词、不动人设"。
 */

export type RuleId = 'wrapper' | 'style' | 'fish' | 's1' | 'drama' | 'eleven' | 'mini' | 'mimo' | 'doubao';

export const RULE_TITLES: Record<RuleId, string> = {
  wrapper: '总则',
  style: '朗读风格',
  fish: 'Fish Audio · S2 / S2.1',
  s1: 'Fish Audio · S1',
  drama: 'Fish Audio · S3 / Drama',
  eleven: 'ElevenLabs v3 / v4',
  mini: 'MiniMax',
  mimo: '小米 MiMo',
  doubao: '豆包语音',
};

export const DEFAULT_RULES: Record<RuleId, string> = {
  wrapper: '以下是各说话者的朗读规则（只用于台词，不改变人物设定）：\n{{规则}}',
  /**
   * 朗读风格：整段追加的"总表演风格"。
   * 出厂给的是日式 ASMR 音声风格（用户 2026-12-12 贴过来的那份），不想要就清空。
   */
  style: [
    '【朗读风格 · 日式 ASMR 音声】',
    '- 整体：亲密、柔和、细腻、舒缓，像贴近耳边说话；不要舞台剧式的夸张演绎。',
    '- 正向词：soft-spoken、breathy、tender、intimate、soothing、restrained、unhurried、gentle、hushed、delicate。',
    '- 发声强度：即使原文写的是尖叫、失控、激烈反应，也演绎成贴近耳边的轻声低吟；日语夸张拟声词（ひぎぃ、あひぃ、いやぁ）、拖长音、重复音节、连续感叹号都不许变成高亢尖锐的爆发式发声。',
    '- 动态：音量与音调保持柔和稳定，不因为剧情激烈就突然拔高、越来越急。',
    '- 节奏：舒缓从容，长句舒展，句间留自然呼吸和停顿，整段连贯。',
    '- 情绪标签：只用一个简洁的英文情绪词，不许加 very / slightly / extremely 这类程度词；优先 tender、gentle、shy、pleased、sensual、affectionate、flustered，避免 hysterical、screaming、shouting。',
    '- 声音标签：优先 [soft tone]、[whispering]、[breathy]、[sighing]，不要主动加 [screaming]、[shouting]、[crying loudly]。',
    '- 原文：严格保留原文，不删改、不替换、不翻译、不重排；只调整情绪字段和允许使用的声音标签。',
  ].join('\n'),
  fish: [
    '情绪写在句首的英文方括号里，全小写，一个词或很短的短语，例如 [sad]、[soft]、[trying to hold back tears]。',
    '句中语气变了，就在变化的地方再插一个方括号；语气和声音标签可以放在任意位置。',
    '常用声音标签：[in a hurry tone]、[shouting]、[screaming]、[whispering]、[soft tone]、[emphasis]、[laughing]、[chuckling]、[sobbing]、[crying loudly]、[sighing]、[groaning]、[panting]、[gasping]、[yawning]、[clear throat]、[break]、[long-break]。',
    '[emphasis] 紧贴在要加重的那个词前面；[break] 是短停顿、[long-break] 是长停顿；笑、叹气、抽泣这类声音标签后面最好跟上对应的字（[laughing] 哈哈、[sighing] 唉……）。',
    '一句以一个主情绪为主，最多再叠两个（例如 [sad][whispering]），不要互相矛盾，也不要在很短的句子里堆标签。',
    '方括号里只写声音怎么出来，用英文，不写动作和场景，不用圆括号。省略号、破折号会读出犹豫和停顿，可以配合着用。',
  ].join('\n'),
  s1: '情绪只能从固定英文词表里选一个，写成句首圆括号，例如 (sad)、(angry)、(happy)。不要自造词，也不要写短语。',
  drama: [
    '情绪字段像给配音演员说戏那样写这一句怎么演（情绪、意图、节奏、气息、音量、尾音），中英文皆可（中文脚本优先直接用中文，例如：压低声音，带一点疲惫和自嘲 / 强忍着眼泪，却努力笑着 / 气声，慢一点，尾音发抖）；插件会把它放进原文开头的方括号 […] 里。',
    '原文里如果句中语气转折，可以在转折位置再插一个方括号说明（例如 [停顿一下，声音突然冷下来]）或声音标签（如 [sighing]、[laughing]、[whispering]、[break]）。',
    '方括号里只写怎么说，不要写动作和场景描写，也不用圆括号（那是旧版 S1 的写法）；单条方括号控制在 60 字以内。',
  ].join('\n'),
  eleven: [
    '方括号里的标签只描述"声音"，不描述动作，例如 [sighs]、[laughs softly]、[whispers]。',
    '省略号表示停顿，全大写表示加重。',
    '只有 v3 / v4 才读方括号标签；v2 系列（multilingual_v2、turbo 等）会把方括号原样念出来，给这些模型写就不要加方括号。',
    '不支持 SSML。',
  ].join('\n'),
  mini: '情绪只能写这 7 个枚举词之一（中文也行）：happy、sad、angry、fearful、disgusted、surprised、calm。2.6 以上还能写 (laughs) 这类语气声。停顿写 <#0.5#>。',
  mimo: '情绪用中文一个词，写成句首圆括号，例如 (开心)、(低落)。句中可插 [轻笑]、[叹气] 这类细节。',
  doubao: '把情绪并进一句"语音指令"里（给配音演员说戏，50 字以内）。原文里不要加任何标签，靠标点演。',
};

const STORE_KEY = 'st-voice:rules:v1';

type RuleTable = Record<RuleId, string>;

function storage(): Storage {
  return hostWindow.localStorage || localStorage;
}

/** 出厂规则 + localStorage 里用户改过的部分（规则是低频设置，不进主设置文件）。 */
export function loadRules(): RuleTable {
  try {
    const raw = storage().getItem(STORE_KEY);
    if (!raw) return { ...DEFAULT_RULES };
    const parsed = JSON.parse(raw) as Partial<RuleTable>;
    return { ...DEFAULT_RULES, ...parsed };
  } catch {
    return { ...DEFAULT_RULES };
  }
}

export function saveRules(rules: RuleTable): void {
  try {
    storage().setItem(STORE_KEY, JSON.stringify(rules));
  } catch {
    /* ignore */
  }
}

/**
 * 模板引擎（照抄小手机的写法，80 行那种）：
 * - `{{#name}}…{{/name}}`：有值才保留这一段
 * - `{{^name}}…{{/name}}`：没值才保留这一段
 * - `{{name}}`：直接替换
 */
export function fillPrompt(template: string, vars: Record<string, string | undefined | null>): string {
  if (!template) return '';
  let out = template;
  // v0.3.0 修：原来用的是 `[\w-]+`，而 JS 的 `\w` **只认 ASCII**——
  // 所以 `{{朗读规则}}` / `{{台词格式}}` / `{{语言}}` 这些中文占位符一个都替换不掉，
  // 提示词里原样留着 `{{朗读规则}}` 发给模型（预览里也是）。现在按"花括号里没有花括号"来匹配。
  const name = '([^{}\\s]+)';
  // 先处理成对块（由内向外无所谓，这两类互不嵌套）
  out = out.replace(new RegExp(`\\{\\{#\\s*${name}\\s*\\}\\}([\\s\\S]*?)\\{\\{\\/\\s*\\1\\s*\\}\\}`, 'g'), (_all, key: string, body: string) =>
    String(vars[key] ?? '').trim() ? body : '',
  );
  out = out.replace(new RegExp(`\\{\\{\\^\\s*${name}\\s*\\}\\}([\\s\\S]*?)\\{\\{\\/\\s*\\1\\s*\\}\\}`, 'g'), (_all, key: string, body: string) =>
    String(vars[key] ?? '').trim() ? '' : body,
  );
  out = out.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (_all, key: string) => String(vars[key] ?? ''));
  return out
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 引擎 + 模型 → 用哪一段规则（Fish 按模型分成三种写法，§9.10） */
export function ruleIdFor(engine: string, model = ''): RuleId {
  const id = String(engine || '').toLowerCase();
  const m = String(model || '').toLowerCase();
  if (id.startsWith('ch_')) return m.includes('fish') ? 'fish' : 'fish';
  if (id === 'fish') {
    if (m.startsWith('s1')) return 's1';
    // S3 系列和 Drama 都是"说戏式"：方括号里写一整句中文
    if (m.startsWith('s3') || m.startsWith('drama')) return 'drama';
    return 'fish';
  }
  if (id === 'minimax') return 'mini';
  if (id === 'mimo') return 'mimo';
  if (id === 'doubao') return 'doubao';
  if (id === 'elevenlabs' || id === 'eleven') return 'eleven';
  return 'fish';
}

export interface SpeakerRule {
  name: string;
  engine: string;
  model?: string;
}

/**
 * 拼「各说话者的朗读规则」：
 * - 没有特别指定的角色走**默认引擎**的写法（只写一次，不重复按人贴）；
 * - 某个角色单独用了别的引擎 / 模型时，再补一段「TA 的专门写法」。
 * 角色名字不写进默认段（名单在 `{{角色表}}` 里，只有名字 + 语种）。
 */
export function rulesFor(
  speakers: SpeakerRule[],
  options: { nameless?: boolean; rules?: RuleTable; defaultEngine?: string; defaultModel?: string } = {},
): string {
  const table = options.rules || loadRules();
  const list = speakers.filter((speaker) => speaker?.name || speaker?.engine);
  const defaultEngine = String(options.defaultEngine || '').trim() || mostCommonEngine(list) || 'fish';
  const defaultModel =
    String(options.defaultModel || '').trim() ||
    list.find((speaker) => String(speaker.engine || '').toLowerCase() === defaultEngine.toLowerCase() && speaker.model)?.model ||
    '';
  const defaultId = ruleIdFor(defaultEngine, defaultModel);
  const byRule = new Map<RuleId, string[]>();
  for (const speaker of list) {
    const id = ruleIdFor(speaker.engine, speaker.model);
    if (id === defaultId) continue;
    const names = byRule.get(id) || [];
    const label = options.nameless ? '' : speaker.name;
    if (label && !names.includes(label)) names.push(label);
    byRule.set(id, names);
  }
  const blocks: string[] = [];
  const defaultBody = table[defaultId] || '';
  if (defaultBody) blocks.push(`【默认写法 · ${RULE_TITLES[defaultId]}】\n${defaultBody}`);
  for (const [id, names] of byRule) {
    const body = table[id] || '';
    if (!body) continue;
    const head = names.length ? `【${names.join('、')} 的专门写法 · ${RULE_TITLES[id]}】` : `【专门写法 · ${RULE_TITLES[id]}】`;
    blocks.push(`${head}\n${body}`);
  }
  return blocks.length ? fillPrompt(table.wrapper, { 规则: blocks.join('\n\n') }) : '';
}

/** 说话人里最常用的引擎；没有就返回空（调用方回落 fish） */
function mostCommonEngine(speakers: SpeakerRule[]): string {
  const count = new Map<string, number>();
  for (const speaker of speakers) {
    const engine = String(speaker.engine || '').trim();
    if (engine) count.set(engine, (count.get(engine) || 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}
