import { currentCardId, currentChatId, hostWindow } from './env';
import { activeDialogueFormat, getSettings, parseAliases, visibleRoles, type RoleBinding } from './settings';
import { DEFAULT_RULES, fillPrompt, loadRules, rulesFor } from './promptRules';
import { formatExample } from './protocol';
import { listSounds } from './sounds';

/**
 * 配音标注提示词（WORK.md §7-D10）。
 *
 * **v0.3.0 大改**（用户 2026-12-12 定案）：
 * - 我们**不再让聊天模型在正文里写标签**（"随正文输出"整个方案作废），
 *   所以也不再往酒馆的「角色前 / 世界书前」塞任何东西——那些块全部删掉了。
 * - 这份提示词只有**一个用处**：用户点「标注台词」时，把它作为 system，
 *   把这一楼正文作为 user，发给文字模型（走柏宝绘的 generateText），
 *   让它回一份"带配音标记的同一楼正文"，我们再插回楼层变成声波。
 * - 因此这里的「预览」必须是**真正发出去的那段话**（变量全部替换掉），
 *   不是模板原文——否则预览毫无意义（用户原话）。
 *
 * 存 `localStorage['st-voice:prompts:v2']`，不进主设置文件（体积大、改得少）。
 */

export interface PromptBlock {
  id: string;
  title: string;
  text: string;
  enabled: boolean;
  /** 老版本留下的字段，只为了能读旧数据，不再使用 */
  position?: string;
  depth?: number;
  role?: string;
}

/** 兼容旧存储里的 key（v1 → v2 内容结构变了，读的时候直接升级） */
const STORE_KEY = 'st-voice:prompts:v3';
const LEGACY_KEY = 'st-voice:prompts:v2';
const PICK_STORE_KEY = 'st-voice:pick-prompt:v1';

/**
 * 正文插槽：用户把 `{{正文}}` 写在任意一块里，这一块**前面**的内容进 system，
 * 后面的内容接在正文之后（user 消息末尾）——"先正文、再强调"（用户 2026-12-13 要的）。
 */
export const STORY_SLOT = '{{正文}}';

export const DEFAULT_BLOCKS: PromptBlock[] = [
  {
    id: 'task',
    title: '任务',
    enabled: true,
    text: [
      '你是台词与音效标注器。用户发来一段故事正文，请找出其中的台词、心声、电话以及合适的音效和氛围音，按下方格式一行一条输出。',
      '不要输出标题、解释、代码块，不要改动原文的任何文字或标点。',
    ].join('\n'),
  },
  {
    id: 'cover',
    title: '哪些话要标',
    enabled: true,
    text: [
      '每一次说出口的台词都要标：问候、短答、单个语气词（“嗯”“啊？”）、被打断的半句、连续多句，一个不落。',
      '同一段里换人说话或中间插入旁白时另起一条，不要把两个人的话合在同一条里。',
      '心里想的话（如 `*…*` 或上下文明确的内心独白）同样要标，情绪开头写「心声·」（如 `心声·不安`）。',
      '隔着电话、听筒、广播传来的话同样要标，情绪开头写「电话·」（如 `电话·开心`）。',
      '纯旁白、动作和环境描写不标；判断不出说话人时宁可不标，不要硬派。',
    ].join('\n'),
  },
  {
    id: 'format',
    title: '台词格式',
    enabled: true,
    text: [
      '每句台词输出一行：正文原句 ⇒ {{台词格式}}',
      '例：今天天气真好 ⇒ {{示例}}',
      '- 左侧「正文原句」必须与正文一字不差（不带外层引号）。',
      '- `{角色}`：说话人名字，与角色表一致。',
      '- `{情绪}`：按下方引擎规则填写。',
      '- `{文本}`：这句台词要念出来的原文——正文原本是中文就放中文，原本是日文/英文等外语就放外语原文，逐字照抄（只允许按规则加声音标签），不要翻译、不要改写。',
      '长台词可按句或短意群拆成多条，每条各自完整闭合；字段内出现 `<` `>` `&` 时用 HTML 实体转义。',
    ].join('\n'),
  },
  {
    id: 'sfx',
    title: '音效与氛围音',
    enabled: true,
    text: [
      '【氛围音】用来铺场景底色，插在开头、结尾，或者地点转变、氛围变化等合适的位置：',
      '- 从本楼开头就响：直接写一行 `<ambience>名字</ambience>`',
      '- 途中切换场景/氛围：`正文原句 ⇒ <ambience>名字</ambience>`',
      '- 需要停掉当前氛围音：`正文原句 ⇒ <ambience>停</ambience>`',
      '',
      '【音效】用来配具体动作或突发声响，插在紧挨着那句话的后面：',
      '- `正文原句 ⇒ <sfx>名字|轻重</sfx>`（轻重写 `轻` 或 `重`，可省略）',
      '- 同一种声音连续出现只标一次，音效行和台词行可以指向同一句原话。',
      '',
      '名字只能从下方清单挑选，一字不改（括号内是用途说明，不要把括号写进标签）；清单里没有的声音不要标：',
      '{{音效清单}}',
    ].join('\n'),
  },
  {
    id: 'engine',
    title: '情绪与声音标签写法',
    enabled: true,
    text: ['{{朗读规则}}', '', '【在场角色】{{角色表}}'].join('\n'),
  },
  {
    id: 'style',
    title: '朗读风格',
    enabled: true,
    text: DEFAULT_RULES.style,
  },
  {
    id: 'slot',
    title: '正文插槽',
    enabled: true,
    text: STORY_SLOT,
  },
  {
    id: 'output',
    title: '输出要求',
    enabled: true,
    text: [
      '按正文先后顺序一行一条输出，不要输出正文以外的说明；左侧原句必须能在正文里一字不差找到。',
      '没有任何可标内容时只输出「无」。',
    ].join('\n'),
  },
];

export const DEFAULT_PICK_PROMPT = [
  '你在给故事里的角色挑配音音色。',
  '按每个角色的性别、年龄、身份、性格和说话方式挑。性别和大致年龄必须对得上（小孩不用成年人的声音，男性不用女声）；其次看气质和语气；不同角色尽量挑不同音色。',
  '只能从候选列表里选，选最接近的一个；都对不上就写「无」，不要硬选。',
  '每个角色输出一行：角色名｜编号｜一句话理由（例如「林晚｜3｜少女音，清亮活泼，和她的性格对得上」；都不合适写「林晚｜无」）。不要输出别的。',
].join('\n');

export function loadPickPrompt(): string {
  try {
    const raw = storage().getItem(PICK_STORE_KEY);
    return raw && raw.trim() ? raw : DEFAULT_PICK_PROMPT;
  } catch {
    return DEFAULT_PICK_PROMPT;
  }
}

export function savePickPrompt(text: string): void {
  try {
    storage().setItem(PICK_STORE_KEY, String(text || '').trim() || DEFAULT_PICK_PROMPT);
  } catch {
    /* ignore */
  }
}

/** 按标注模式动态过滤不相关的槽位（同一套提示词，只标台词不发音效块，只标音效不发台词块） */
export function blocksForMode(blocks: PromptBlock[], mode: 'voice' | 'sound' | 'both' = 'both'): PromptBlock[] {
  if (mode === 'voice') return blocks.filter((b) => b.id !== 'sfx');
  if (mode === 'sound') return blocks.filter((b) => !['cover', 'format', 'mind', 'engine', 'style'].includes(b.id));
  return blocks;
}

function normalize(block: any, index: number): PromptBlock {
  return {
    id: String(block?.id || `p_${index}_${Math.random().toString(36).slice(2, 6)}`),
    title: String(block?.title || '未命名'),
    text: String(block?.text || ''),
    enabled: block?.enabled !== false,
  };
}

/**
 * 出厂内容升级：只在**用户没改过这块**（还带着旧出厂句子）时替换。
 * v0.4.0 把「输出整楼正文」改成「只输出台词行 / 音效行」——旧的出厂块如果照旧，
 * 模型会继续重写正文，所以这几块必须换掉；用户自己写的内容不动。
 */
const LEGACY_MARKERS: Record<string, string[]> = {
  task: ['原样返回整楼正文', '【铁律 · 不写正文】'],
  format: ['每一组台词写成：', '四个字段到底是什么意思'],
  sfx: ['在"读到这里应该听见"的地方插标记', '一楼最多 3 处'],
  slot: ['然后按输出要求交付', '下面是这一楼的正文'],
  output: ['第一个字就是正文的第一个字', '标注后的整楼正文', '输出前在心里核对'],
};

function migrateFactoryBlock(block: PromptBlock): PromptBlock {
  // v0.4.4：朗读风格不再用 {{朗读风格}} 宏，直接把文本展开进普通提示词块里供用户开关和改写
  if (block.id === 'style' && block.text.trim() === '{{朗读风格}}') {
    return { ...block, text: loadRules().style || DEFAULT_RULES.style };
  }
  const def = DEFAULT_BLOCKS.find((item) => item.id === block.id);
  const markers = LEGACY_MARKERS[block.id];
  if (!def || !markers) return block;
  return markers.some((marker) => block.text.includes(marker)) ? { ...def } : block;
}

function storage(): Storage {
  return hostWindow.localStorage || localStorage;
}

export function loadBlocks(): PromptBlock[] {
  try {
    const raw = storage().getItem(STORE_KEY) || storage().getItem(LEGACY_KEY);
    if (!raw) return DEFAULT_BLOCKS.map((block) => ({ ...block }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) return DEFAULT_BLOCKS.map((block) => ({ ...block }));
    // v1 的数据没有这些块（id 对不上、也没有 {{音效清单}} 之类），直接换出厂内容
    const ids = new Set(DEFAULT_BLOCKS.map((block) => block.id));
    if (parsed.filter((block: any) => ids.has(String(block?.id))).length < 4) return DEFAULT_BLOCKS.map((block) => ({ ...block }));
    return parsed.map(normalize).map(migrateFactoryBlock);
  } catch {
    return DEFAULT_BLOCKS.map((block) => ({ ...block }));
  }
}

export function saveBlocks(blocks: PromptBlock[]): void {
  try {
    storage().setItem(
      STORE_KEY,
      JSON.stringify(blocks.map(({ id, title, text, enabled }) => ({ id, title, text, enabled }))),
    );
  } catch {
    /* ignore */
  }
}

/* ── 变量 ────────────────────────────────────────────────────────────── */

export interface PromptVars {
  台词格式: string;
  /** 按当前格式填好的示例（给提示词里的「例：… ⇒ …」用） */
  示例: string;
  朗读规则: string;
  朗读风格: string;
  音效清单: string;
  角色表: string;
  /** 正文插槽本身：fillPrompt 不认识它的话会被替换成空串，插槽就永远找不到 */
  正文: string;
}

/** 音效清单：分「氛围音 / 音效」并按分组列出，带备注说明，供模型挑选 */
function soundList(rows: Array<{ name: string; kind?: string; describe?: string; group?: string }>): string {
  const formatKind = (kind: 'ambience' | 'sfx', title: string): string => {
    const byGroup = new Map<string, string[]>();
    const seen = new Set<string>();
    for (const row of rows) {
      const rowKind = row.kind === 'ambience' ? 'ambience' : 'sfx';
      if (rowKind !== kind) continue;
      const name = String(row.name || '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const group = String(row.group || '').trim() || (kind === 'ambience' ? '氛围音' : '未分组');
      const desc = String(row.describe || '').trim();
      const item = desc ? `${name}（${desc}）` : name;
      const list = byGroup.get(group) || [];
      list.push(item);
      byGroup.set(group, list);
    }
    if (!byGroup.size) return '';
    const lines = [`【${title}】`];
    for (const [group, items] of byGroup) {
      lines.push(`- ${group}：${items.join('、')}`);
    }
    return lines.join('\n');
  };
  const sections = [formatKind('ambience', '可用氛围音'), formatKind('sfx', '可用音效')].filter(Boolean);
  return sections.length ? sections.join('\n') : '（音效库还是空的：本次不要输出音效或氛围音。）';
}

/**
 * 这一楼真正在场的人：名字或别名在正文里出现过的角色。
 * 一个都没命中时（比如正文只用「他 / 她」）退回全部已登记角色，
 * 免得规则段整段空掉——空规则比多给几个人更糟。
 */
export function speakersIn(story: string | undefined, roles: RoleBinding[]): RoleBinding[] {
  const list = roles.filter((role) => String(role.name || '').trim());
  const text = String(story || '');
  if (!text.trim() || !list.length) return list;
  const hit = list.filter((role) => {
    const names = [role.name, ...parseAliases(role.alias)];
    return names.some((name) => !!name && text.includes(name));
  });
  const picked = hit.length ? hit : list;
  // 同名多档作用域只留第一条（解析优先级交给 resolveRole 的地方）
  const seen = new Set<string>();
  return picked.filter((role) => {
    if (seen.has(role.name)) return false;
    seen.add(role.name);
    return true;
  });
}

/** 在场角色表：**只写名字 + 语种**，不写引擎 / 模型（用户 2026-12-13 明确要求） */
function roleTable(speakers: RoleBinding[]): string {
  const settings = getSettings();
  const rows = speakers.map((role) => `${role.name}：${role.language || settings.general.defaultLanguage || 'zh'}`);
  return rows.length ? rows.join('；') : '（还没有登记角色：按默认引擎的写法来）';
}

/** 拼出这一次要用的全部变量。音效清单要读 IndexedDB，所以是 async。 */
export async function promptVars(story?: string): Promise<PromptVars> {
  const settings = getSettings();
  const table = loadRules();
  let sounds: Array<{ name: string; kind?: string; describe?: string; group?: string }> = [];
  try {
    sounds = await listSounds();
  } catch {
    sounds = [];
  }
  const scoped = visibleRoles({ cardId: currentCardId(), chatId: currentChatId() }, settings.roles);
  const speakers = speakersIn(story, scoped);
  const format = activeDialogueFormat();
  const engineModel = (engine: string, ownModel?: string): string => {
    const m = String(ownModel || '').trim();
    if (m) return m;
    const conn = (settings.connections as Record<string, any>)[engine];
    return String(conn?.model || '').trim();
  };
  const speakerRules = speakers.map((role) => ({
    name: role.name,
    engine: role.engine,
    model: engineModel(role.engine, role.model),
  }));
  const fallbackEngine = speakerRules[0]?.engine || 'fish';
  return {
    台词格式: format,
    示例: formatExample(format, {
      译文: '今天天气真好',
      角色: '郁森',
      情绪: '开心',
      文本: '今天天气真好',
    }),
    朗读规则: rulesFor(speakerRules, {
      rules: table,
      defaultEngine: fallbackEngine,
      defaultModel: engineModel(fallbackEngine),
    }),
    朗读风格: String(table.style || '').trim(),
    音效清单: soundList(sounds),
    角色表: roleTable(speakers),
    正文: STORY_SLOT,
  };
}

/** 把一块里的变量替换掉 */
export function renderBlock(block: PromptBlock, vars: PromptVars): string {
  return fillPrompt(block.text, vars as unknown as Record<string, string>);
}

/**
 * 拼出最终的两段：
 * - `system`：正文**之前**要发给文字模型的所有块
 * - `afterStory`：插槽那一块（以及它后面所有块）里**正文之后**的内容，接在正文末尾一起当 user 发出去
 *
 * 哪一块写了 `{{正文}}`，插槽就落在哪里；没有任何块写插槽时，正文自己独占 user 消息。
 */
export function annotationParts(blocks: PromptBlock[], vars: PromptVars): { system: string; afterStory: string } {
  const before: string[] = [];
  const after: string[] = [];
  let suffix = false;
  for (const block of blocks) {
    if (!block.enabled) continue;
    const text = renderBlock(block, vars).trim();
    if (!text) continue;
    const at = text.indexOf(STORY_SLOT);
    if (at < 0) {
      // 插槽之后的所有块，一律排到正文后面去（"先正文、再强调"）
      (suffix ? after : before).push(text);
      continue;
    }
    suffix = true;
    const head = text.slice(0, at).trim();
    const tail = text.slice(at + STORY_SLOT.length).trim();
    if (head) before.push(head);
    if (tail) after.push(tail);
  }
  return { system: before.join('\n\n'), afterStory: after.join('\n\n') };
}

/** 兼容旧调用：只要 system 部分 */
export function annotationSystem(blocks: PromptBlock[], vars: PromptVars): string {
  return annotationParts(blocks, vars).system;
}

/**
 * 不随提示词页改的硬性输出契约（v0.4.0）。
 * 用户可能在提示词页把「输出要求」改回旧写法，或者自定义块里又写「原样返回整楼正文」；
 * 只要这一段还挂在 system 最后，模型就知道**只输出台词行 / 音效行**。
 */
export const PLAN_CONTRACT = [
  '【输出格式 · 必须遵守】不要重写正文。',
  '只输出两种行，一行一句，按正文顺序：',
  '1. 台词：正文里的原句 ⇒ 配音格式（原句一字不差，不带引号）',
  '2. 音效：正文里的原句 ⇒ <sfx>名字|轻重</sfx>，或 <ambience>名字</ambience>',
  '没有台词和音效就只输出「无」。不要标题、解释、代码块，也不要把整楼正文再写一遍。',
].join('\n');

/** 预览：system（正文前）+ user（正文 + 正文后） */
/** 预览：system（正文前）+ user（正文 + 正文后）。传 story 时放真实样文，方便看在场角色 */
export function previewAnnotation(blocks: PromptBlock[], vars: PromptVars, story = ''): { system: string; user: string } {
  const { system, afterStory } = annotationParts(blocks, vars);
  return {
    system: [system, PLAN_CONTRACT].filter(Boolean).join('\n\n'),
    user: `${story.trim() || '（这一楼正文原样放在这里，作为 user 消息）'}${afterStory ? `\n\n${afterStory}` : ''}`,
  };
}
