import { registerEngine } from './registry';
import { fishEngine } from './fish';
import { minimaxEngine } from './minimax';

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
}

export { getEngine, listEngines, registerEngine } from './registry';
export type { Balance, BuiltRequest, EngineDef, EngineContext, Field, FieldGroup, SynthRequest, VoiceItem } from './types';
export { defaultsOf } from './types';
