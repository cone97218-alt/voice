import { getSTContext } from './env';
import { getSettings } from './settings';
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

/** 出厂块：契约 + 正文规则 + 自由模式 + 保留回复 + 心声电话 + 音效 */
export const DEFAULT_BLOCKS: PromptBlock[] = [
  {
    id: 'contract',
    title: '对白输出硬性规则',
    enabled: true,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
    text: [
      '输出正文时必须遵守：',
      '1. 台词写成固定格式，方便逐句配音；格式在下面「正文台词格式」里定义。',
      '2. 每句台词都要带角色名和情绪，情绪用下面朗读规则里对应引擎的写法。',
      '3. 旁白、动作、心理描写不进台词标签里。',
      '4. 心里核对格式是否完整，但**不要把核对过程写出来**。',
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
    text: '不要改变预设要求的思考过程、状态栏、选项和格式；配音标签只加在台词外面。',
  },
  {
    id: 'free',
    title: '自由正文模式',
    enabled: false,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
    text: '正文原样写，不要改动；只在每句台词后面紧跟 <tts>角色|情绪|台词</tts>，其它内容一个字都不要动。',
  },
  {
    id: 'effects',
    title: '心声与电话',
    enabled: false,
    position: 'before_prompt',
    depth: 0,
    role: 'system',
    text: '心声用括号包住，电话/语音消息在情绪字段前加 `电话:` 前缀，两者都要能被配音念出来。',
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

/** 把 `{{朗读规则}}` 填成真正的规则（只填在**启用**的块里） */
export function renderBlock(block: PromptBlock, rules?: Record<RuleId, string>): string {
  const table = rules || loadRules();
  const rulesText = [
    table.fish && `【Fish S2】${table.fish}`,
    table.s1 && `【Fish S1】${table.s1}`,
    table.drama && `【Fish Drama】${table.drama}`,
    table.mini && `【MiniMax】${table.mini}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return fillPrompt(block.text, { 朗读规则: rulesText, 台词格式: getSettings().general.dialogueFormat });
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
  return blocks
    .filter((block) => block.enabled && block.text.trim())
    .map((block, index) => ({
      key: `stvoice.prompt.${String(index).padStart(4, '0')}`,
      text: renderBlock(block),
      position: POSITION_CODE[block.position],
      depth: block.position === 'in_chat' ? block.depth : 0,
      role: ROLE_CODE[block.role],
    }));
}

/**
 * 推到酒馆的提示词插槽（`ctx.setExtensionPrompt`）。
 * 返回推了几条；酒馆不支持时返回 -1（界面照常能编辑，只是不生效）。
 */
export function pushPrompts(blocks: PromptBlock[]): number {
  const ctx = getSTContext() as any;
  if (!ctx?.setExtensionPrompt) return -1;
  const plan = planPrompts(blocks);
  // 先清掉上一轮的（key 是按序号的，块数变少时残留会被清空）
  for (let index = 0; index < Math.max(plan.length, 40); index++) {
    try {
      ctx.setExtensionPrompt(`stvoice.prompt.${String(index).padStart(4, '0')}`, '', 1, 0, 0);
    } catch {
      break;
    }
  }
  for (const item of plan) {
    try {
      ctx.setExtensionPrompt(item.key, item.text, item.position, item.depth, item.role);
    } catch (error) {
      console.warn('[voice] 提示词注入失败', error);
      return -1;
    }
  }
  return plan.length;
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
