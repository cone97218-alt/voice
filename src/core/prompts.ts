import { getSTContext } from './env';
import { activeDialogueFormat, getSettings } from './settings';
import { fillPrompt, loadRules, type RuleId } from './promptRules';

/**
 * 提示词预设（WORK.md §9.9 / §7-D10，照小手机 `protocol.js: promptPlan` + `state.js` 的分块思路）。
 *
 * 小手机的提示词是**一块一块**的：每块有正文、有开关、有注入位置（聊天中 / 系统提示前）和深度、角色。
 * 这里先把最关键的几块落地，单独放一页（切换卡里的「提示词」），可改可关可按位置注入。
 *
 * 存 `localStorage['st-voice:prompts:v1']`，不进主设置文件（体积大、改得少）。
 */

export type InjectPosition = 'in_chat' | 'before_prompt';

export interface PromptBlock {
  id: string;
  title: string;
  text: string;
  enabled: boolean;
  position: InjectPosition;
  /** 注入深度（只在 in_chat 时生效） */
  depth: number;
  role: 'system' | 'user' | 'assistant';
}

const STORE_KEY = 'st-voice:prompts:v1';

/**
 * 出厂块：**文本照 `_refs/ST-iPhonie/core/protocol.js` 抄**（CONTRACT_PROMPT / KEEP_REPLY /
 * FREE_PROMPT / FREE_CONTRACT_PROMPT / DEFAULT_PROMPT），只把 {{格式}}、{{语言}} 换成我们的占位符。
 */
export const DEFAULT_BLOCKS: PromptBlock[] = [
  {
    id: 'contract',
    title: '对白输出硬性规则',
    enabled: true,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
    text: [
      '【对白输出硬性规则】',
      '每一次真正说出口的台词都必须使用这一完整格式：{{台词格式}}',
      '完整覆盖：问候、短答、感叹、打断、对白中的连续句子都要带标签；不要只给部分对白加标签。旁白、动作、环境和未说出口的心理活动保持普通正文。',
      '一一配对：一组中文译文紧接一个语音标签，二者对应同一个说话者的同一段连续发言。每句意思、事实、称呼、否定、提问和先后顺序都必须完整对应。译文不能只译开头、概括大意、截短或用省略号代替剩余内容；朗读文本不得增加译文中没有的句子、解释或情节。',
      '分段对应：长台词按句或短意群拆成多组，每组都保留完整中文译文及对应原语言文本。换说话者或中间插入动作/旁白时另起一组，不把多个人的发言塞进同一个标签。',
      '中文台词（最容易出错，务必遵守）：原语言就是中文时，译文和朗读文本写的是同一整句话，把整句完整写两遍（去掉引擎声音标签和停顿标记后，两边一字不差）。绝不能把一句话拆成两半——前半句放译文里、后半句只放朗读文本里。句子太长就拆成几组，每组译文和朗读文本各自完整。其他语言使用忠实、完整的自然中文翻译，不按字数比例机械删减。',
      '发声范围：语气词和停顿仅使用该角色引擎/模型支持的写法，不把动作或心理描写夹进朗读文本。角色字段填写实际姓名，不能照抄占位符。',
      '格式完整：每一组都填写译文、角色、情绪、文本，格式写完整（有成对的标签就要闭合）；字段内的特殊分隔符用 HTML 实体转义（例如 &quot;、&lt;、&gt;、&amp;），完整的一组不要写进代码块。',
      '输出前自行核对：每段发声是否都有完整格式；每组译文与朗读内容是否逐句对应且无漏译、无增写；所有标签是否闭合。在心里核对就好，不写出核对过程。',
      '{{朗读规则}}',
    ].join('\n'),
  },
  {
    id: 'keep',
    title: '保留预设要求',
    enabled: true,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
    text: '【以上是插件补充的写法】这些规则只管台词、插图、手机这些内容怎么写，不改变回复的其他部分：预设和角色卡要求的思考过程、状态栏、选项、变量更新等内容，照常按它们原来的要求完整输出，不要省略。',
  },
  {
    id: 'default',
    title: '正常续写（正文里带标签）',
    enabled: false,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
    text: '正常续写正文与叙事，不要改变角色人设或写作风格。每一次角色真正说出口的台词，都必须完整写成 {{台词格式}}，不得留下没有语音标签的对白。标签前的译文是完整、自然的中文；标签内的文本是同一句台词的完整原语言版本，逐句对应、语义与信息完全一致，不概括、不漏译、不额外扩写。角色、情绪、译文和文本都必须填写实际内容。台词语言遵循该角色的台词语言设置。不把旁白、动作和未说出口的心理活动放进配音标签，不输出规则解释或代码块。\n{{朗读规则}}',
  },
  {
    id: 'free',
    title: '自由正文模式',
    enabled: false,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
    text: '正文显示与配音标签分开：保留正文原来的语言、引号、翻译括号与排版，不为插件强制改成中文。每段发言之后附一个 {{台词格式}}，角色、情绪和朗读原文完整填写，内容与对应的发言一致。换说话者另起标签。台词外的叙述继续照常输出，不写进 tts 标签。不要在朗读原文里重复显示用的译文。\n{{朗读规则}}',
  },
  {
    id: 'effects',
    title: '心声与电话',
    enabled: false,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
    text: '心声用括号包住整句；电话/语音消息在情绪字段前面加 `电话:` 前缀。两者都要能被配音念出来，并按对应引擎的写法标情绪。',
  },
  {
    id: 'sounds',
    title: '音效标记',
    enabled: false,
    position: 'in_chat',
    depth: 2,
    role: 'system',
    text: '需要音效时写 <sfx>名字|轻重</sfx>，需要氛围时写 <ambience>场景</ambience>；名字从已有音效里挑，别自造。',
  },
];
export function loadBlocks(): PromptBlock[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return DEFAULT_BLOCKS.map((block) => ({ ...block }));
    const parsed = JSON.parse(raw) as PromptBlock[];
    if (!Array.isArray(parsed) || !parsed.length) return DEFAULT_BLOCKS.map((block) => ({ ...block }));
    return parsed.map((block) => ({
      id: String(block?.id || `p_${Math.random().toString(36).slice(2, 7)}`),
      title: String(block?.title || '未命名'),
      text: String(block?.text || ''),
      enabled: block?.enabled !== false,
      position: block?.position === 'in_chat' ? 'in_chat' : 'before_prompt',
      depth: Math.max(0, Math.round(Number(block?.depth) || 0)),
      role: block?.role === 'user' || block?.role === 'assistant' ? block.role : 'system',
    }));
  } catch {
    return DEFAULT_BLOCKS.map((block) => ({ ...block }));
  }
}

export function saveBlocks(blocks: PromptBlock[]): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(blocks));
  } catch {
    /* ignore */
  }
}

/** 末尾那一句：插件加的规则只加不减（照小手机 KEEP_REPLY） */
export const KEEP_REPLY =
  '【以上是插件补充的写法】这些规则只管台词、插图这些内容怎么写，不改变回复的其他部分：预设和角色卡要求的思考过程、状态栏、选项、变量更新等内容，照常按它们原来的要求完整输出，不要省略。';

/**
 * 在场的人 + 各自的台词语言，拼成 `{{语言}}`：
 * `默认台词语言：zh；柏宝：zh；林晚：ja` —— 只写这场戏里真的会说话的人。
 */
function languageLine(): string {
  const general = getSettings().general;
  const roles = getSettings().roles.filter((role) => role.name && role.name.trim());
  const parts = [`默认台词语言：${general.defaultLanguage || 'zh'}`];
  for (const role of roles.slice(0, 24)) {
    parts.push(`${role.name}：${role.language || general.defaultLanguage || 'zh'}`);
  }
  return parts.join('；');
}

/** 把 `{{朗读规则}}` / `{{台词格式}}` / `{{语言}}` 填成真正的规则（只填在**启用**的块里） */
export function renderBlock(block: PromptBlock, rules?: Record<RuleId, string>): string {
  const table = rules || loadRules();
  const rulesText = [
    table.fish && `【Fish S2】${table.fish}`,
    table.s1 && `【Fish S1】${table.s1}`,
    table.drama && `【Fish Drama】${table.drama}`,
    table.mini && `【MiniMax】${table.mini}`,
    table.eleven && `【ElevenLabs】${table.eleven}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return fillPrompt(block.text, {
    朗读规则: rulesText,
    台词格式: activeDialogueFormat(),
    语言: languageLine(),
  });
}

export interface PlannedPrompt {
  key: string;
  text: string;
  position: number;
  depth: number;
  role: number;
}

const POSITION_CODE: Record<InjectPosition, number> = { in_chat: 1, before_prompt: 2 };
const ROLE_CODE: Record<PromptBlock['role'], number> = { system: 0, user: 1, assistant: 2 };

/** 拼成「要注入的提示词计划」（和酒馆 setExtensionPrompt 的参数对齐） */
export function planPrompts(blocks: PromptBlock[]): PlannedPrompt[] {
  const plan = blocks
    .filter((block) => block.enabled && block.text.trim())
    .map((block, index) => ({
      key: `stvoice.prompt.${String(index).padStart(4, '0')}`,
      text: renderBlock(block),
      position: POSITION_CODE[block.position] as number,
      depth: block.position === 'in_chat' ? block.depth : 0,
      role: ROLE_CODE[block.role] as number,
    }));
  // 末尾跟一句"规则只加不减"（照小手机的 KEEP_REPLY）：别把预设/角色卡要的状态栏、选项、思考过程挤掉
  if (plan.length) {
    const last = plan[plan.length - 1];
    if (!last.text.includes('插件补充的写法')) last.text = `${last.text}\n\n${KEEP_REPLY}`;
  } else {
    plan.push({ key: 'stvoice.prompt.0000', text: KEEP_REPLY, position: 2, depth: 0, role: 0 });
  }
  return plan;
}

/** 清掉我们自己的插槽（position = -1 才是"删掉"，用空串会留一堆空条目） */
function clearPrompts(ctx: any, count: number): void {
  for (let index = 0; index < count; index++) {
    const key = `stvoice.prompt.${String(index).padStart(4, '0')}`;
    try {
      ctx.setExtensionPrompt(key, '', -1, 0);
    } catch {
      break;
    }
  }
}

/**
 * 推到酒馆的提示词插槽（`ctx.setExtensionPrompt`）。
 * 签名是 6 个参数：`(key, value, position, depth, scan, role)` ——
 * 少写一个 `scan` 会让 role 落进 scan 槽位，注入块的角色永远是 system。
 * 返回推了几条；酒馆不支持时返回 -1（界面照常能编辑，只是不生效）。
 */
export function pushPrompts(blocks: PromptBlock[]): number {
  const ctx = getSTContext() as any;
  if (!ctx?.setExtensionPrompt) return -1;
  const plan = planPrompts(blocks);
  // 先清掉上一轮的（块数变少时，多出来的那几条会残留）
  clearPrompts(ctx, Math.max(plan.length, 40));
  for (const item of plan) {
    try {
      ctx.setExtensionPrompt(item.key, item.text, item.position, item.depth, false, item.role);
    } catch (error) {
      console.warn('[voice] 提示词注入失败', error);
      return -1;
    }
  }
  return plan.length;
}

let offPush: (() => void) | null = null;

/**
 * 每轮生成前把提示词推一遍（照小手机的 `GENERATION_AFTER_COMMANDS`）：
 * 用户在提示词页改完就生效，不用记着再点一次「推送」。酒馆没这个事件就算了。
 */
export function attachPrompts(): void {
  if (offPush) return;
  const ctx = getSTContext() as any;
  const name = ctx?.eventTypes?.GENERATION_AFTER_COMMANDS;
  if (!ctx?.eventSource?.on || typeof ctx.eventSource.removeListener !== 'function' || typeof name !== 'string') return;
  const handler = (): void => {
    try {
      pushPrompts(loadBlocks());
    } catch (error) {
      console.warn('[voice] 自动推送提示词失败', error);
    }
  };
  try {
    ctx.eventSource.on(name, handler);
    offPush = () => ctx.eventSource.removeListener(name, handler);
  } catch {
    offPush = null;
  }
}

export function detachPrompts(): void {
  offPush?.();
  offPush = null;
}

/** 提示词预览：最终会发出去的样子（给界面上"看一眼"用） */
export function previewPrompts(blocks: PromptBlock[]): string {
  return planPrompts(blocks)
    .map((item) => {
      const where = item.position === 1 ? `聊天中 · 深度 ${item.depth}` : '系统提示前';
      return `── ${where} ──\n${item.text}`;
    })
    .join('\n\n');
}
