import { activeDialogueFormat, getSettings } from './settings';
import { fillPrompt, loadRules, rulesFor } from './promptRules';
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
      '【任务】你是「台词标注器」，不是作者。用户给你一楼已经写好的正文，你的唯一工作是把里面的对白、心声、电话标成指定格式、按清单插音效标记，然后**原样返回整楼正文**。',
      '',
      '【铁律 · 原文不动】除了给对白加标记、插入音效标记之外，一个字都不许改：不删、不改写、不翻译、不调序、不合并、不拆分、不补写、不加解释 / 前言 / 标题 / 代码块。',
      '标完之后的正文里，每一句原文都必须还能**一字不差**地找到（标点是锚点）。对不上原文的标记等于白标——我们靠它在原文里定位、把声波插回那句话旁边，用户才能点着听。',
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
      '【格式】每一组台词写成：{{台词格式}}',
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
      '【音效】在"读到这里应该听见"的地方插标记：`<sfx>名字|轻重</sfx>`（轻重写 轻 或 重，可省略）；氛围 / 环境底噪用 `<ambience>名字</ambience>`。',
      '名字**只能**从下面这个清单里挑，一个字都不许改（包括不要加书名号、不要翻译）；清单里没有的声音就不要标，更不要自己起名字：',
      '{{音效清单}}',
      '',
      '一楼最多 3 处，宁可少不要多。只标具体的声音（关门、脚步、雨声、玻璃碎、心跳），不标抽象情绪；同一种声音连续出现只标一次。',
    ].join('\n'),
  },
  {
    id: 'engine',
    title: '情绪与声音标签写法',
    enabled: true,
    text: ['各说话者的引擎不一样，标法也不一样，按下面的规则写：', '', '{{朗读规则}}', '', '【在场角色】{{角色表}}'].join('\n'),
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
      '下面是这一楼的正文。请在它上面完成全部标注，然后在它后面按输出要求交付。',
      '',
      STORY_SLOT,
    ].join('\n'),
  },
  {
    id: 'output',
    title: '输出要求',
    enabled: true,
    text: [
      '【输出】只输出标注后的整楼正文：第一个字就是正文的第一个字，最后一个字就是正文的最后一个字。',
      '不要写"好的""以下是"这类开场白，不要加标题，不要用代码块包起来，不要额外解释你做了什么。',
      '输出前在心里过一遍：每句台词是否都有标记；每组译文与文本是否逐句对应、没有漏译也没有多写；所有标签是否闭合；音效名字是否都在清单里；心声和电话有没有漏。核对过程不要写出来。',
    ].join('\n'),
  },
  {
    id: 'free',
    title: '自由正文模式',
    enabled: false,
    text: [
      '【自由正文标注】正文显示与配音标签分开：保留正文原来的语言、引号、翻译括号与排版，不为插件强制改成中文，也不强制写中文译文。',
      '每段发言之后附一个 {{台词格式}}，角色、情绪和朗读原文完整填写，内容与对应的发言一致。长台词可按情绪拆成 1–3 段，换说话者另起标签。',
      '台词外的叙述继续照常输出，不写进配音标签；不要在朗读原文里重复显示用的那句中文。',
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

export function loadBlocks(): PromptBlock[] {
  try {
    const raw = localStorage.getItem(STORE_KEY) || localStorage.getItem(LEGACY_KEY);
    if (!raw) return DEFAULT_BLOCKS.map((block) => ({ ...block }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) return DEFAULT_BLOCKS.map((block) => ({ ...block }));
    // v1 的数据没有这些块（id 对不上、也没有 {{音效清单}} 之类），直接换出厂内容
    const ids = new Set(DEFAULT_BLOCKS.map((block) => block.id));
    if (parsed.filter((block: any) => ids.has(String(block?.id))).length < 4) return DEFAULT_BLOCKS.map((block) => ({ ...block }));
    return parsed.map(normalize);
  } catch {
    return DEFAULT_BLOCKS.map((block) => ({ ...block }));
  }
}

export function saveBlocks(blocks: PromptBlock[]): void {
  try {
    localStorage.setItem(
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
  朗读规则: string;
  朗读风格: string;
  音效清单: string;
  角色表: string;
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

/** 在场角色表：名字 → 引擎 / 模型 / 台词语言 */
function roleTable(): string {
  const settings = getSettings();
  const rows = settings.roles
    .filter((role) => String(role.name || '').trim())
    .map((role) => `${role.name}：${role.engine || '?'}${role.model ? ` ${role.model}` : ''} · ${role.language || settings.general.defaultLanguage || 'zh'}`);
  return rows.length ? rows.join('；') : '（还没有登记角色：情绪按 Fish S3 的写法来）';
}

/** 拼出这一次要用的全部变量。音效清单要读 IndexedDB，所以是 async。 */
export async function promptVars(): Promise<PromptVars> {
  const settings = getSettings();
  const table = loadRules();
  let sounds: Array<{ name: string; note?: string; group?: string }> = [];
  try {
    sounds = await listSounds();
  } catch {
    sounds = [];
  }
  return {
    台词格式: activeDialogueFormat(),
    朗读规则: rulesFor(
      settings.roles.map((role) => ({ name: role.name, engine: role.engine, model: role.model })),
      { rules: table },
    ),
    朗读风格: String(table.style || '').trim(),
    音效清单: soundList(sounds),
    角色表: roleTable(),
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

/** 预览：system（正文前）+ user（正文 + 正文后） */
export function previewAnnotation(blocks: PromptBlock[], vars: PromptVars): { system: string; user: string } {
  const { system, afterStory } = annotationParts(blocks, vars);
  return {
    system,
    user: `（这一楼正文原样放在这里，作为 user 消息）${afterStory ? `\n\n${afterStory}` : ''}`,
  };
}
