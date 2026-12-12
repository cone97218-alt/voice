import { listEngines, registerEngine, unregisterEngine } from './registry';
import { fishEngine, primeFishCatalog } from './fish';
import { minimaxEngine } from './minimax';
import { makeCustomEngine } from './custom';
import { elevenEngine } from './elevenlabs';
import { mimoEngine } from './mimo';
import { doubaoEngine } from './doubao';
import { getSettings } from '../core/settings';

/**
 * 内置引擎在这里注册。
 * 加一家：写一个 engines/xxx.ts，然后在这里 registerEngine(xxxEngine) —— 只改这一行。
 */

let done = false;

export function bootstrapEngines(): void {
  if (done) return;
  done = true;
  registerEngine(fishEngine);
  registerEngine(minimaxEngine);
  registerEngine(elevenEngine);
  registerEngine(mimoEngine);
  registerEngine(doubaoEngine);
  // Fish 的通道分流靠官方模型目录（s2.1-pro 走 compat 才能直连）；后台拉一次，失败就用出厂集合
  void primeFishCatalog();
}

export { getEngine, listEngines, registerEngine, unregisterEngine } from './registry';
export type { Balance, BuiltRequest, EngineDef, EngineContext, Field, FieldGroup, SynthRequest, VoiceItem } from './types';
export { defaultsOf } from './types';

/**
 * 让注册表和设置里的「自定义渠道」对齐（§6.5）。
 * 加 / 改 / 删一个自定义渠道之后都要调一次：新增的注册进来，删掉的从注册表摘掉。
 */
export function syncCustomEngines(): void {
  const channels = getSettings().customChannels || [];
  const alive = new Set(channels.map((channel) => channel.id));
  for (const def of listEngines()) {
    if (def.id.startsWith('ch_') && !alive.has(def.id)) unregisterEngine(def.id);
  }
  for (const channel of channels) registerEngine(makeCustomEngine(channel));
}