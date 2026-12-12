/**
 * 自绘下拉（SheetSelect）的选项类型。
 *
 * 单独放一个文件是因为 `<script setup>` 里不能写 `export`，
 * 而别的组件（引擎页、设置页）也要构造这个结构。
 */
export interface PickOption {
  value: string;
  label: string;
  /** 副标题：一句说明（官方 / 自定义之类的归属就写这里） */
  hint?: string;
  /** 右侧小徽章：建设中、当前在用… */
  badge?: string;
  disabled?: boolean;
}
