import { currentCardId, currentChatId, hostWindow } from './env';
import { activeDialogueFormat, getSettings, parseAliases, visibleRoles, type RoleBinding } from './settings';
import { fillPrompt, loadRules, rulesFor } from './promptRules';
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
const STORE_KEY = 'st-voice:prompts:v2';
const LEGACY_KEY = 'st-voice:prompts:v1';

/**
 * 正文插槽：用户把 `{{正文}}` 写在任意一块里，这一块**前面**的内容进 system，
 * 后面的内容接在正文之后（user 消息末尾）——"先正文、再强调"（用户 2026-12-13 要的）。
 */
export const STORY_SLOT = '{{正文}}';

export const DEFAULT_BLOCKS: PromptBlock[] = [
  {
    id: 'task',
    title: '任务与铁律',
    enabled: true,
    text: [
      '【任务】你是「台词标注器」，不是作者。用户给你一楼已经写好的正文，你的唯一工作是从里面找出对白、心声、电话和音效，按下面的行格式**一行一句**输出。',
      '',
      '【铁律 · 不写正文】不要复述、改写、续写、翻译正文，也不要输出标题 / 解释 / 代码块。你输出的每一行都必须长这样：正文里的原句 ⇒ 标签。原句必须和正文一字不差（不带引号），我们靠它把标签插回原位。',
      '',
      '【可以有的二次加工】只在这三处：①给台词挑一个准确的情绪词；②给台词挑 0–2 个声音/气息标签（受下方规则限制）；③决定音效插在什么位置。台词本身的文字，一个标点都不能动。',
    ].join('\n'),
  },
  {
    id: 'cover',
    title: '哪些话要标',
    enabled: true,
    text: [
      '【必须覆盖】每一次真正说出口的台词都要标：问候、短答、单个语气词（"嗯""啊？"）、被打断的半句、连续几句、一段里的多句，全都一个不落。',
      '同一段里换人说话，就要另起一组；中间插入旁白或动作，也另起一组。绝不要把两个人的发言塞进同一个标记。',
      '旁白、动作描写、环境描写、还没说出口的叙述，一律不加标记。',
    ].join('\n'),
  },
  {
    id: 'format',
    title: '台词格式',
    enabled: true,
    text: [
      '【格式】每一句台词输出一行：**正文里的原句 ⇒ {{台词格式}}**',
      '例：今天天气真好 ⇒ {{示例}}',
      '四个字段到底是什么意思（最容易搞混，按这里理解）：',
      '- `{角色}`：说话人的名字，和角色表里的写法一致，不要原样抄占位符。',
      '- `{情绪}`：这一句的情绪，按下方"情绪与声音标签写法"的引擎规则来；一个英文情绪词，可带很短的短语，不写 very / slightly 这类程度词。',
      '- `{文本}`：**要念出来的那句原文**——这一组台词的完整原语言台词，逐字照抄，只允许追加引擎认可的声音标签。',
      '- `{译文}`：**给人看的那句中文**，不是念出来的。原语言本来就是中文时，译文和文本是同一整句：两边都写完整，去掉标签和停顿时两边一字不差；是外语时，译文是这句原文的完整、自然的中文翻译（不概括、不漏译、不用省略号代替后半句）。',
      '长台词按句或短意群拆成多组，每组各自完整；换说话者或中间插入旁白时另起一组。',
      '标签里面两种写法都认：三段 `角色|情绪|原文`；需要单独给出译文时写四段 `角色|情绪|译文|原文`。同一楼里保持同一种写法。',
      '字段里出现 `"` `<` `>` `&` 这类字符，用 HTML 实体转义（&quot; &lt; &gt; &amp;）；标签必须成对闭合，不要把整组标记写进代码块。',
    ].join('\n'),
  },
  {
    id: 'mind',
    title: '心声与电话',
    enabled: true,
    text: [
      '【心声】正文里被星号 `*…*` 包住的是心里想的话，这些同样要标，不能漏。照样标一组，情绪字段开头写「心声·」，例如 `心声·不安`。',
      '有的心声用括号或引号包住，有的干脆没有标点（自由间接引语）：只要上下文能看出"这个人在心里说话"、且这段话有可念的内容，就按心声标。纯叙述、纯描写仍然不标。',
      '',
      '【电话】隔着电话、听筒、广播传来的话，情绪字段开头写「电话·」，例如 `电话·开心`。',
      '电话不一定被写成某个固定格式：可能是「」空心直角引号、【】中文黑方括号、""双引号，也可能是"电话那头传来……"这种转述。只要剧情里是以引号 / 括号包住的对话，或明确是电话里在说话，就按台词标。',
      '',
      '【宁缺毋滥】说话人明确才标。上下文根本判断不出是谁在说时，宁可不标，也不要硬派给某个角色——标错人比不标更糟。',
    ].join('\n'),
  },
  {
    id: 'sfx',
    title: '音效标记',
    enabled: true,
    text: [
      '【音效】音效也单独一行，用**正文里紧挨着的那句原话**做锚点：**原句 ⇒ <sfx>名字|轻重</sfx>**（轻重写 轻 或 重，可省略）。',
      '氛围 / 环境底噪同理：**原句 ⇒ <ambience>名字</ambience>**；想让它从这一楼开头就响，也可以直接写一行 <ambience>名字</ambience>。',
      '名字**只能**从下面这个清单里挑，一个字都不许改（包括不要加书名号、不要翻译）；清单里没有的声音就不要标，更不要自己起名字：',
      '{{音效清单}}',
      '',
      '一楼最多 3 处，宁可少不要多。只标具体的声音（关门、脚步、雨声、玻璃碎、心跳），不标抽象情绪；同一种声音连续出现只标一次。音效行和台词行可以指向同一句原话。',
    ].join('\n'),
  },
  {
    id: 'engine',
    title: '情绪与声音标签写法',
    enabled: true,
    text: ['各说话者一般用同一个引擎：先按下面的**默认写法**。某个角色单独用了别的引擎 / 模型时，下面会再给一段「TA 的专门写法」，按那一份写。', '', '{{朗读规则}}', '', '【在场角色】{{角色表}}'].join('\n'),
  },
  {
    id: 'style',
    title: '朗读风格',
    enabled: true,
    text: '{{朗读风格}}',
  },
  {
    id: 'slot',
    title: '正文插槽',
    enabled: true,
    text: [
      '下面是这一楼的正文。只在正文里找台词和音效，按上面的行格式输出；不要重写正文。',
      '',
      STORY_SLOT,
    ].join('\n'),
  },
  {
    id: 'output',
    title: '输出要求',
    enabled: true,
    text: [
      '【输出】只输出标注行，一行一句，按正文里的先后顺序：',
      '· 台词：正文原句 ⇒ {{台词格式}}',
      '· 音效：正文原句 ⇒ <sfx>名字|轻重</sfx>（或 <ambience>名字</ambience>）',
      '不要输出整楼正文，不要标题、解释、代码块；左侧原句必须和正文一字不差，不带引号。',
      '正文里没有任何台词和音效就只输出「无」。',
      '输出前在心里核对：每句台词是否都有对应行；左侧原句是否都能在正文里原样找到；所有标签是否闭合；音效名字是否都在清单里；心声和电话有没有漏。核对过程不要写出来。',
    ].join('\n'),
  },
  {
    id: 'free',
    title: '自由正文模式',
    enabled: false,
    text: [
      '【自由正文标注】正文显示与配音标签分开：保留正文原来的语言、引号、翻译括号与排版，不为插件强制改成中文，也不强制写中文译文。',
      '每句台词单独一行：正文里的原句 ⇒ {{台词格式}}，角色、情绪和朗读原文完整填写，内容与对应的发言一致。长台词可按情绪拆成多行，但每行左侧都写正文里的整句原话。',
      '台词外的叙述继续照常输出，不写进台词标签；不要在朗读原文里重复显示用的那句中文。',
    ].join('\n'),
  },
];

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
  task: ['原样返回整楼正文'],
  format: ['每一组台词写成：'],
  sfx: ['在"读到这里应该听见"的地方插标记'],
  slot: ['然后按输出要求交付'],
  output: ['第一个字就是正文的第一个字', '标注后的整楼正文'],
  free: ['每段发言之后附一个'],
};

function migrateFactoryBlock(block: PromptBlock): PromptBlock {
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

/** 音效清单：名字（备注 / 分组）——名字是模型唯一能用的东西，备注和分组帮它判断什么时候用 */
function soundList(rows: Array<{ name: string; note?: string; group?: string }>): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const row of rows) {
    const name = String(row.name || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const extra = [String(row.note || '').trim(), String(row.group || '').trim()].filter(Boolean).join(' · ');
    lines.push(extra ? `- ${name}（${extra}）` : `- ${name}`);
  }
  return lines.length ? lines.join('\n') : '（音效库还是空的：这一楼不要加任何音效标记。）';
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
  let sounds: Array<{ name: string; note?: string; group?: string }> = [];
  try {
    sounds = await listSounds();
  } catch {
    sounds = [];
  }
  const scoped = visibleRoles({ cardId: currentCardId(), chatId: currentChatId() }, settings.roles);
  const speakers = speakersIn(story, scoped);
  const format = activeDialogueFormat();
  return {
    台词格式: format,
    示例: formatExample(format, {
      译文: '今天天气真好',
      角色: '郁森',
      情绪: '开心',
      文本: '今天天气真好',
    }),
    朗读规则: rulesFor(
      speakers.map((role) => ({ name: role.name, engine: role.engine, model: role.model })),
      { rules: table },
    ),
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
