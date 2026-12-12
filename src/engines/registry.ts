import type { EngineDef } from './types';
import { defaultsOf } from './types';
import { registerConnectionFactory } from '../core/settings';

/**
 * 引擎注册表。
 *
 * 内置引擎在 index.ts 里注册；第三方脚本也可以注册自己的：
 *   window.STVoice.engines.register({ id: 'mine', ... })
 * 注册后设置界面会自动出现这张卡片，它的默认配置也会进入设置，不需要改任何 UI 代码。
 */

const registry = new Map<string, EngineDef<any>>();

export function registerEngine(def: EngineDef<any>): void {
  if (!def?.id) throw new Error('引擎缺少 id');
  if (!def.build) throw new Error(`引擎 ${def.id} 缺少 build()`);
  registry.set(def.id, def);
  // 默认配置登记到设置层：读旧设置时缺这家引擎的字段会自动补齐
  registerConnectionFactory(def.id, () => defaultsOf(def) as Record<string, any>);
}

/** 删掉一家引擎（自定义渠道被删时用）。设置里的连接配置会留着，但不影响任何逻辑。 */
export function unregisterEngine(id: string): void {
  registry.delete(String(id || ''));
}

export function getEngine(id: string): EngineDef<any> | null {
  return registry.get(String(id || '')) || null;
}

export function listEngines(): EngineDef<any>[] {
  return [...registry.values()];
}

export function requireEngine(id: string): EngineDef<any> {
  const found = getEngine(id);
  if (!found) throw new Error(`没有这个引擎：${id}`);
  return found;
}
