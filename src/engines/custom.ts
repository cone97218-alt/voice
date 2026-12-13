import type { CustomChannel } from '../core/settings';
import type { EngineDef } from './types';

/**
 * 自定义渠道（WORK.md §6.5）：用户自己加的中转 / 反代 / 第三方兼容站。
 *
 * 和小手机一致的做法：**不写死每一家，只认两种接口形态**
 * - `openai`：`POST {base}/v1/audio/speech`，body `{ model, input, voice, response_format }`
 *   —— OpenAI 兼容站点（绝大多数中转、Fish 的 OpenAI 中转、Kokoro、openai-edge-tts 都吃这个）
 * - `fish`：`POST {base}/v1/tts`，body `{ text, reference_id, format }`
 *   —— Fish 官方接口（或自带服务端）
 *
 * 每加一个渠道就是往设置里塞一条记录 + 在这里生成一个 EngineDef 注册进注册表，
 * 引擎页 / 角色页 / 缓存 / 账本 / 密钥轮换全部自动生效（不用改 UI）。
 */

function trimBase(base: string): string {
  return String(base || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '');
}

export function makeCustomEngine(channel: CustomChannel): EngineDef<Record<string, any>> {
  const openai = channel.api !== 'fish';
  const model = String(channel.model || '').trim() || (openai ? 'tts-1' : 's2.1-pro');

  return {
    id: channel.id,
    name: channel.name || '自定义渠道',
    docs: '',
    models: model ? [model] : ['tts-1'],
    defaultModel: model,
    needsKey: true,
    groups: [
      {
        id: 'common',
        title: '常用设置',
        fields: [{ key: 'speed', label: '语速', type: 'number', value: 1, min: 0.5, max: 2, step: 0.05, help: '1 = 原始；接口不认这一项时会被忽略' }],
      },
    ],
    defaults: () => ({ model, relay: channel.base, relayApi: openai ? 'openai' : 'fish', params: { speed: 1 } }),
    build(conn, req, key) {
      const base = trimBase(String(conn?.relay || channel.base || ''));
      if (!base) throw new Error('这个自定义渠道还没填接口地址');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (key) headers.Authorization = `Bearer ${key}`;
      const speed = Number(conn?.params?.speed);
      if (openai) {
        const body: Record<string, unknown> = {
          model: req.model || model,
          input: req.text,
          voice: req.voice || 'alloy',
          response_format: 'mp3',
        };
        if (Number.isFinite(speed) && speed !== 1) body.speed = speed;
        return {
          url: `${base}/v1/audio/speech`,
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          format: 'mp3',
        };
      }
      const body: Record<string, unknown> = {
        text: req.text,
        reference_id: req.voice || '',
        format: 'mp3',
      };
      if (Number.isFinite(speed) && speed !== 1) body.prosody = { speed };
      return {
        url: `${base}/v1/tts`,
        method: 'POST',
        headers: { ...headers, model: String(req.model || model) },
        body: JSON.stringify(body),
        format: 'mp3',
      };
    },
    async decode(response) {
      return new Uint8Array(await response.arrayBuffer());
    },
    validate(conn) {
      if (!trimBase(String(conn?.relay || channel.base || ''))) return '还没填接口地址';
      return '';
    },
  };
}
