/**
 * 朗读规则与提示词（WORK.md §8.1 / §7-D7/D8/D9，对照小手机
 * `core/prompt-rule-defaults.js` 的 `voice-rules` 块 + `core/prompt-rules.js` 的模板引擎）。
 *
 * 小手机那份是 102KB / 37 块的完整提示词库；这里先落**最值钱的 8 段朗读规则** +
 * 模板引擎 + 「只发给在场角色」的拼装逻辑，界面在设置 → 正文配音里可看可改。
 *
 * 规则文本是给**文字模型**看的，不是给语音引擎的，所以写清楚"这部分只管台词、不动人设"。
 */

export type RuleId = 'wrapper' | 'fish' | 's1' | 'drama' | 'eleven' | 'mini' | 'mimo' | 'doubao';

export const RULE_TITLES: Record<RuleId, string> = {
  wrapper: '总则（包在所有规则外面）',
  fish: 'Fish Audio · S2 / S2.1',
  s1: 'Fish Audio · S1（固定词表）',
  drama: 'Fish Audio · Drama 3（说戏式）',
  eleven: 'ElevenLabs v3 / v4',
  mini: 'MiniMax',
  mimo: '小米 MiMo',
  doubao: '豆包语音',
};

export const DEFAULT_RULES: Record<RuleId, string> = {
  wrapper: '以下是各说话者的朗读规则（只用于台词，不改变人物设定）：\n{{规则}}',
  fish: [
    '情绪写在句首的方括号里，用英文主情绪，可加强度或写成短语，例如 [sad]、[excited][soft]。',
    '句中还可以插语气/声音标签，例如 [whispering]、[laughing]；一句里不超过 3 个。',
    '停顿用 [break]（短停）或 [long-break]（长停）。',
    '要强调某个词，把 [emphasis] 贴在那个词前面。',
  ].join('\n'),
  s1: '情绪只能从固定英文词表里选一个，写成句首圆括号，例如 (sad)、(angry)、(happy)。不要自造词。',
  drama: [
    '像给配音演员说戏一样，用一整句话描述这段该怎么念（中英都可以），例如“压低声音，带一点疲惫和自嘲”。',
    '句中可插方括号补充，例如 [pause]、[sigh]。',
    '成对标签可用 <whisper>…</whisper>、<laugh>…</laugh> 包住那一句。',
  ].join('\n'),
  eleven: [
    '方括号里的标签只描述“声音”，不描述动作，例如 [sighs]、[laughs softly]、[whispers]。',
    '省略号 = 停顿，全大写 = 加重。',
    'v3 / v4 才读标签；v2 系列会把方括号当正文念出来，别写。',
    '不支持 SSML。',
  ].join('\n'),
  mini: '情绪只能写这 7 个枚举词之一（中文也行）：happy、sad、angry、fearful、disgusted、surprised、calm。2.6 以上还能写 (laughs) 这类语气声。停顿写 <#0.5#>。',
  mimo: '情绪用中文一个词，写成句首圆括号，例如 (开心)、(低落)。句中可插 [轻笑]、[叹气] 这类细节。',
  doubao: '把情绪并进一句“语音指令”里（给配音演员说戏，50 字以内）。原文里不要加任何标签，靠标点演。',
};

const STORE_KEY = 'st-voice:rules:v1';

type RuleTable = Record<RuleId, string>;

/** 出厂规则 + localStorage 里用户改过的部分（规则是低频设置，不进主设置文件）。 */
export function loadRules(): RuleTable {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { ...DEFAULT_RULES };
    const parsed = JSON.parse(raw) as Partial<RuleTable>;
    return { ...DEFAULT_RULES, ...parsed };
  } catch {
    return { ...DEFAULT_RULES };
  }
}

export function saveRules(rules: RuleTable): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(rules));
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
  // 先处理成对块（由内向外无所谓，这两类互不嵌套）
  out = out.replace(/\{\{#\s*([\w-]+)\s*\}\}([\s\S]*?)\{\{\/\s*\1\s*\}\}/g, (_all, name: string, body: string) =>
    String(vars[name] ?? '').trim() ? body : '',
  );
  out = out.replace(/\{\{\^\s*([\w-]+)\s*\}\}([\s\S]*?)\{\{\/\s*\1\s*\}\}/g, (_all, name: string, body: string) =>
    String(vars[name] ?? '').trim() ? '' : body,
  );
  out = out.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_all, name: string) => String(vars[name] ?? ''));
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
    if (m.startsWith('drama')) return 'drama';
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
 * 拼「各说话者的朗读规则」：**只发在场的角色**（§7-D9）。
 * 没登记的角色只写规则、不写名字（否则模型会把已登记但没出场的角色当演员）。
 */
export function rulesFor(speakers: SpeakerRule[], options: { nameless?: boolean; rules?: RuleTable } = {}): string {
  const table = options.rules || loadRules();
  if (!speakers.length) return '';
  const byRule = new Map<RuleId, string[]>();
  for (const speaker of speakers) {
    const id = ruleIdFor(speaker.engine, speaker.model);
    const list = byRule.get(id) || [];
    const label = options.nameless ? '' : speaker.name;
    if (label && !list.includes(label)) list.push(label);
    byRule.set(id, list);
  }
  const blocks: string[] = [];
  for (const [id, names] of byRule) {
    const body = table[id] || '';
    if (!body) continue;
    const head = names.length ? `【${names.join('、')}】` : '【未登记的角色】';
    blocks.push(`${head}\n${body}`);
  }
  return fillPrompt(table.wrapper, { 规则: blocks.join('\n\n') });
}
