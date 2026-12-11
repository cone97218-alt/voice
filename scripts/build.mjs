// 构建：vite 出 IIFE + 独立 CSS，再把 CSS 内联进 bundle，生成带 buildHash 的单文件。
// buildHash 同时写进 bundle 首行与 dist/version.json，热更新侧据此做完整性校验。
import { createHash } from 'node:crypto';
import { readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

function run(cmd, args) {
  execFileSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
}

await rm(dist, { recursive: true, force: true });
run(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vite', 'build', '--logLevel', 'warn']);

const jsPath = path.join(dist, 'st-baibai-voice.js');
const files = await readdir(dist);
const cssName = files.find((f) => f.endsWith('.css'));
const cssPath = cssName ? path.join(dist, cssName) : '';
let js = await readFile(jsPath, 'utf8');
const css = cssPath && existsSync(cssPath) ? await readFile(cssPath, 'utf8') : '';

const hash = createHash('sha256').update(js + css + pkg.version).digest('hex').slice(0, 16);
const iso = new Date().toISOString();

if (js.includes('__VOICE_BUILD_HASH__') || js.includes('__VOICE_VERSION__')) {
  js = js.replace(/__VOICE_BUILD_HASH__/g, hash).replace(/__VOICE_VERSION__/g, pkg.version);
}

// 运行期注入样式，避免依赖酒馆助手对脚本 <style> 的处理方式。
const styleInjection = `;(function(){var id='st-baibai-voice-style';var css=${JSON.stringify(css)};try{var d=(window.parent&&window.parent!==window?window.parent:window).document;var el=d.getElementById(id);if(!el){el=d.createElement('style');el.id=id;(d.head||d.documentElement).appendChild(el);}el.textContent=css;}catch(e){console.warn('[voice] style inject failed',e);}})();\n`;

const banner = `// ST-BaiBai-Voice Bundle | build ${hash} | v${pkg.version} | ${iso}\n`;
const out = `${banner}${styleInjection}${js}`;
await writeFile(jsPath, out, 'utf8');
await writeFile(path.join(dist, 'version.json'), JSON.stringify({ version: pkg.version, buildHash: hash, builtAt: iso }, null, 2));

if (cssPath && existsSync(cssPath)) await rm(cssPath);

// 同步生成「酒馆助手 → 导入脚本」用的 JSON（内容就是 loader，避免两处漂移）。
const loaderSrc = await readFile(path.join(root, 'loader', 'loader.js'), 'utf8');
const loaderJson = {
  type: 'script',
  enabled: true,
  name: 'voice（远程热更新）',
  id: 'st-baibai-voice-loader-v1',
  content: loaderSrc,
  info: `voice 远程加载器：本地缓存启动 + GitHub Commit SHA 精确热更新。当前 v${pkg.version} (${hash})`,
  button: { enabled: false, buttons: [] },
  data: {},
  export_with: { data: true, button: true },
};
await writeFile(path.join(root, 'loader', 'voice-loader.json'), JSON.stringify(loaderJson, null, 2), 'utf8');

console.log(`[voice] bundle ${(Buffer.byteLength(out) / 1024).toFixed(1)} KiB · build ${hash}`);
