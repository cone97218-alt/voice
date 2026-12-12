import type { PageId } from '@/state/app';

/**
 * 切换卡里的页面（WORK.md §6.4 的页面总表）。
 * 顺序按使用逻辑排：使用 → 声音来源 → 场景声音 → 产出 → 配置。
 * soon = 这块还没做，卡片里显示「建设中」并禁用。
 *
 * 加一页：这里加一行，App.vue 的 VIEWS 里加一行，再在 ui/ 下加一个组件。
 */

export interface PageDef {
  id: PageId;
  label: string;
  icon: string;
  hint: string;
  soon?: boolean;
}

export const PAGES: PageDef[] = [
  { id: 'dub', label: '配音', icon: 'users', hint: '要配的人' },
  { id: 'voices', label: '音色', icon: 'mic', hint: '人的声音从哪来' },
  { id: 'sfx', label: '音效', icon: 'volume', hint: '场景的声音' },
  { id: 'audio', label: '音频', icon: 'disc', hint: '已经生成的东西' },
  { id: 'engines', label: '引擎', icon: 'plug', hint: '渠道与密钥' },
  { id: 'prompts', label: '提示词', icon: 'layers', hint: '正文怎么写、规则怎么发' },
];
