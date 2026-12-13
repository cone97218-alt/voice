# voice · 唯一工作文档

> **这份文件是 voice 的唯一权威文档。**
> 2026-12-12 把散在五份文档里的内容逐点合并到这里，原文件已删除：
> `docs/DESIGN-RULES.md`、`docs/ARCHITECTURE.md`、`../TTS复刻清单.md`、`../TTS复刻清单-v1-备份.md`、`../01-准备工作.md`。
>
> ## ⚠ 以后所有内容都写在这里，并且要及时更新
>
> - **改了代码就改这里**，同一件事不要等"下次一起写"。文档和代码脱节过一次（导航做完了文档还写"没动手"），不再来第二次。
> - 新发现的问题写进 §13，新做的决定写进 §12，做完的条目把 `☐` 改成 `☑`。
> - 不要另开 `docs/xxx.md`。真的需要长附件（截图、外部协议原文）时放在 `_refs/` 并在本文留一行指针。
> - 版本号、构建产物、发布动作见 §3.6，别只提交 `src/`。
> - 第一次接手可以先看根目录 `HANDOFF.md`（只读快照，不替代本文；内容仍以本文为准）。

**目录**

- [0. 三分钟接手](#0-三分钟接手)
- [1. 工作区（三个仓库的关系）](#1-工作区三个仓库的关系)
- [2. voice 是什么](#2-voice-是什么)
- [3. 工程结构](#3-工程结构)
- [4. 数据长什么样](#4-数据长什么样)
- [5. 请求是怎么走完的](#5-请求是怎么走完的)
- [6. 设计准则（约束，不是建议）](#6-设计准则约束不是建议)
- [7. 复刻清单（A–K 全量）](#7-复刻清单ak-全量)
- [8. 要抄的数据资产](#8-要抄的数据资产)
- [9. 小手机独有的细节（v1 才有，别丢）](#9-小手机独有的细节v1-才有别丢)
- [10. 需求对照表（用户逐轮口述）](#10-需求对照表用户逐轮口述)
- [11. 分批计划与进度](#11-分批计划与进度)
- [12. 待确认 / 已定的决定](#12-待确认--已定的决定)
- [13. 已经踩过的坑](#13-已经踩过的坑)
- [14. 怎么加东西](#14-怎么加东西)
- [15. 测试与验证](#15-测试与验证)
- [16. 改之前先做](#16-改之前先做)

---

## 0. 三分钟接手

**它是什么**：一个酒馆助手（JS-Slash-Runner）全局脚本，把文字变成音频。内置多家 TTS 引擎、角色音色绑定、音频缓存、用量账本、密钥池、并发调度。相册的「留声」通过 `window.STVoice` 调它。

**现在能干什么**（2026-12-12 对照代码核过）：

- ✅ Fish Audio + MiniMax 两家引擎，密钥池、自动轮换、中转、余额、缓存、账本、并发调度、对外接口、加载器热更新，全部能跑
- ✅ 导航照相册做成相册式切换卡（顶栏小图标 → 居中切换卡），五页顺序：配音 / 音色 / 音效 / 音频 / 引擎；设置和用量是顶栏右侧图标打开的弹层；记住上次停在哪一页
- ✅ 手机端全屏（量宿主 `visualViewport`，不量 iframe）
- ◐ 配音页挂的还是旧 `Roles.vue`：字段能填，但没有作用域 / 别名 / 语速 / 折叠卡 / 试听体系
- ☐ 音色页、音效页是占位（切换卡里标「建设中」，点不进）
- ◐ 音频页只有缓存历史，没有收藏 / 批量导出
- ✅ 引擎页：渠道是一排**并列**的选项，用下拉选（不是一页上摊开折叠条）；官方 = Fish Audio，MiniMax 和「自定义渠道」只留壳子占位置；参数用**分段**切换（旧版三处和 §6.5 相反的问题已修）
- ✅ 设置弹层：主题色 / 圆角 / 密度 / 自定义 CSS 输入框四样已删；默认语言改成胶囊 + 手输；换外观改成**导入 css 文件**
- ✅ 台词解析：`<tts>` 和 `<i-tts>` 完全等价，标签内文 **3 段**（角色|情绪|原文）和 **4 段**（角色|情绪|译文|原文）都能读；读不出来的标签会在**楼层尾部**挂一句可见原因（不再只打控制台）
- ✅ 心声 / 电话：标注阶段情绪写「心声·」「电话·」；生成配音阶段剥掉前缀再送引擎，并对音频做处理——心声贴耳压低（放慢 + 降增益 + 静音垫），电话窄带（高通 / 低通 + 中频 + 轻微破音）
- ✅ 楼层按钮：每条 AI 楼只挂一个酒馆原生样式的 **CC**（`mes_button`），旧的「配音」「整楼」文字按钮全部删除；标注 / 标音效 / 标注并生成配音 / 整楼播放都在 CC 点开的悬浮卡里
- ✅ 标注方式：模型**不再重写整楼正文**，只输出「原句 ⇒ 配音格式」和「原句 ⇒ 音效」的行，代码按原句精确匹配插回；长楼按 3500 字切块
- ✅ 角色：标注后自动把没登记 / 没音色的说话人补进配音页并标「待配」；开「自动挑音色」时再调一次 AI，从收藏库里挑一个写回
- ✅ 生成配音进度：选「标注台词并生成配音」后楼层尾部显示 `生成配音 3/12`，完成显示 `完成 12/12`
- ✅ 所有下拉都是自绘的选择卡（`SheetSelect.vue`），没有原生 `<select>` 了

**接手顺序**：读 §6 准则 → 读 §7 清单里带 `◐` 的条目 → 读 §3.2 目录 → 动手。

**当前版本**：`0.4.7`（2026-12-14：内部代码去重与清理——删除零引用的死文件 `core/autoVoice.ts`、`ui/Placeholder.vue`；将 `core/zipread.ts` 合并入统一的 `core/zip.ts` 并补齐 Deflate 压缩包解压支持与 iframe 安全下载；统一复用 `env.ts` 的 `hostStorage()`、`protocol.ts` 的 `escapeHTML()` 与 `zip.ts` 的 `downloadBlob()`，降低长期维护成本）。

---

## 工作日志

> 每次改了代码就在这里加一条，最新的在最上面。只写「改了什么、为什么、落地在哪」，不写过程。

### 2026-12-14 · 跨音色缓存复用增加独立作品作用域 `scopeId`（v0.4.13）

- **留声按篇独立隔离**（`src/core/cache.ts`、`src/core/tts.ts`、`src/api.ts`）：`SynthOptions` / `CacheMeta` / `findAltCached()` 支持 `scopeId`；留声传入 `voice-work:<workId>`，跨音色复用仅在同一篇留声内部生效，不与正文或其他留声作品混用。

### 2026-12-14 · 跨音色缓存复用严格限定同角色卡与同聊天档（v0.4.12）

- **同卡同档隔离**（`src/core/cache.ts`、`src/core/tts.ts`）：`CacheMeta` 补存 `cardId` 与 `chatId`，`cacheFindByText()` 严格要求同角色名 + 同角色卡 + 同聊天档才提示复用；新开聊天档或切换角色卡时即使同角色同台词也会正常按当前音色重新生成。

### 2026-12-14 · 7 项运行时稳定性与逻辑缺口集中修复（v0.4.11）

- **跨音色复用精准匹配同名角色**（`src/core/cache.ts`、`src/core/tts.ts`）：`CacheMeta` 补存 `role` 字段，`cacheFindByText()` 优先匹配同名角色，旧无 `role` 缓存仅对 `≥ 4` 字台词兜底，彻底杜绝不同角色说「嗯。」「好的」误串音；并修正弹窗左右按钮说明文案、把整楼播放（`runSession`）也接入跨音色缓存复用。
- **切聊天与热更新完整清理**（`src/core/story.ts`）：`CHAT_CHANGED` 同步清空 `floorGenState` / `healedFloors` / `soundFiredAt` / `altReuseChoice`；`detachStory()` 卸载时立刻停掉语音、音效与循环氛围音，防止热更新残留幽灵音轨。
- **酒馆主题切换实时联动声波色**（`src/main.ts`）：新增轻量 `MutationObserver` 监听宿主 `html`/`body` 主题属性变化，切皮肤即刻重刷声波配色。
- **全量备份补齐**（`src/core/backup.ts`）：导出/导入 `.zip` 补上自动挑音色规则（`pickPrompt`）与缺失音效忽略名单（`ignoredMissingSounds`）。
- **非音频错误文本拦截**（`src/core/audio.ts`）：`toBlob()` 拦截中转以 HTTP 200 返回的 JSON/HTML 错误文本，避免把错误页当成坏音频缓存进 IDB。

### 2026-12-14 · 声波柱子配色继承修复、缺失音效忽略开关与跨音色缓存复用提示（v0.4.10）

- **声波 5 根柱子配色修复**（`src/styles/main.css`、`src/ui/SettingsView.vue`）：`[data-vv-bar]` 使用 `<i>` 标签被酒馆 `.mes_text i { color: ... }` 劫持，导致只有底部圆点变色；现强制 `color: inherit !important` 让整排声波与按钮颜色完全同步，并把原版蓝色 `#58a6ff` 内置到自定义快捷色块首位。
- **缺失音效支持忽略 / 恢复**（`src/ui/Sfx.vue`）：为缺失音效新增单条 `×` 忽略、顶部「全部忽略」与「恢复已忽略」，状态持久化在 `localStorage`。
- **跨音色同名缓存复用提示**（`src/core/cache.ts`、`src/core/tts.ts`、`src/api.ts`、`src/core/story.ts`）：新增 `cacheFindByText()` 与对外接口 `window.STVoice.findAltCached()`；角色切换音色后点击播放时，若检测到同句已有旧音色缓存，弹窗询问「用原缓存播」或「按新音色重生成」，并在当前会话内记住该组音色切换选择，避免逐句重复弹窗。

### 2026-12-14 · 声波配色修复、静默更新、隐藏楼 CC 按钮、CC 菜单项开关、顶层左上角提示、额外剥离对标注生效、`#楼层号` 与氛围音去重（v0.4.9）

- **声波配色修复**（`src/state/theme.ts`、`src/styles/main.css`、`src/ui/SettingsView.vue`）：声波颜色变量统一写到宿主 `:root`（不再被按钮本地变量或浏览器默认样式覆盖），跟随酒馆主题时直接读取宿主 SmartTheme 实时计算值，关闭跟随主题时立刻切换为自定义色并新增 6 个快捷色块。
- **启动静默更新**（`loader/loader.js`、`src/core/update.ts`）：开机自动更新与后台检查改为静默生效，不再弹出更新提示。
- **隐藏楼默认显示 CC 按钮**（`src/core/story.ts`、`src/styles/main.css`）：隐藏楼（`is_system="true"`）把 CC 按钮挂载到外层 `.mes_buttons` 并强制可见，不再藏进默认折叠的 `.extraMesButtons`。
- **CC 菜单显示项开关**（`src/core/settings.ts`、`src/ui/SettingsView.vue`、`src/core/story.ts`）：在设置中新增 `floorMenuItems`，可自由勾选/隐藏「标注台词和音效」「标注台词」「标注音效」「标注并生成配音」「整楼播放」「暂停氛围音」。
- **脚本自有顶层左上角提示与确认框**（`src/core/story.ts`、`src/styles/main.css`）：`report()` 与重标确认改用挂在顶层左上角（`z-index: 2147483647`）的磨砂玻璃自绘提示与确认卡，不再弹宿主 `toastr` 或浏览器原生 `confirm`。
- **额外剥离对标注模型生效**（`src/core/outgoing.ts`、`src/core/model.ts`、`src/ui/SettingsView.vue`）：发给标注模型前按 `stripExtra` 规则剥离指定标签/正则，插回时用占位符保护原文里的 `<details>` / 状态栏不被破坏。
- **楼层号统一对齐酒馆 `#0` 起**（`src/core/story.ts`）：所有提示、确认框与 CC 菜单标题统一显示 `#${mesid}`（不再自加 1 显示「第 X 楼」）。
- **氛围音开头重复去重**（`src/core/protocol.ts`、`src/core/prompts.ts`）：`applyPlan` 按位置排序后自动过滤连续重复的同名 `<ambience>` 标签，并在提示词中明确开头不重复写两条。

### 2026-12-14 · Eleven v4 Turbo WebSocket、氛围音自动压低（Ducking）、CC 菜单防呆与目录脚本接口（v0.4.8）

- **ElevenLabs `eleven_v4_turbo` WebSocket 支持**（`src/engines/types.ts`、`src/core/tts.ts`、`src/engines/elevenlabs.ts`）：为 `EngineDef` 增加可选 `send()` 自定义传输钩子；`eleven_v4_turbo` 按原版 `eleven-dialogue.js` 走 `wss://.../v1/text-to-dialogue/stream-input`，其余模型仍走 HTTP。
- **说话时自动压低氛围音（Ducking）**（`src/core/story.ts`）：单句播报、整楼播报、系统旁白朗读及暂停/继续期间，平滑把正在播放的氛围音（含点缀音）压低至 32%（220ms 淡下），语音结束/暂停/停止后平滑恢复（450ms 淡回）。
- **CC 楼层菜单防呆提示与忙碌锁**（`src/core/story.ts`）：本楼已标注时，点击标注类操作弹窗确认是否清除旧标记重标（按模式只清对应标签）；本楼正在标注时，楼层 CC 按钮置灰不可用（`aria-disabled="true"`），再次点击给出「正在标注中」提示，避免并发重标。
- **目录脚本楼层音频接口**（`src/core/story.ts`、`src/api.ts`）：暴露 `window.STVoice.getVoicedFloors()`、`story.voicedFloors()` 与 `story.floorAudio(mesid)`，扫描全聊（含隐藏楼）返回带配音/音效的楼层列表，并与目录脚本 `menunew` 对接。

### 2026-12-14 · 内部代码去重、清理死文件与统一基础工具（v0.4.7）

> 用户要求对内部代码做一轮冗余清理与去重，方便后续长期维护和拓展。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **清理零引用死文件** | 删除已被 `story.ts` + `model.ts` 取代的 `core/autoVoice.ts`（80 行）与所有页面落地后不再使用的 `ui/Placeholder.vue`（16 行），同步清理 `App.vue` 里的 `placeholderProps` 死分支。 | `core/autoVoice.ts`（删）、`ui/Placeholder.vue`（删）、`ui/App.vue` |
| 2 | **合并 ZIP 读写模块并升级解压能力** | 将 `core/zipread.ts` 合并进 `core/zip.ts`（删 `zipread.ts`），同时用 `DecompressionStream('deflate-raw')` 补齐标准 Deflate 压缩 `.zip` 音效包的解压支持；`downloadBlob()` 改为使用 `hostWindow` / `hostDocument`（iframe 安全），`SettingsView.vue` 直接复用它。 | `core/zip.ts`、`core/zipread.ts`（删）、`core/backup.ts`、`ui/Sfx.vue`、`ui/SettingsView.vue` |
| 3 | **统一高频基础工具** | `env.ts` 导出 `hostStorage()`，替换 `prompts.ts` 与 `promptRules.ts` 里重复定义的 `storage()`；`story.ts` 去掉自写的 `escapeHtml()`，直接复用 `protocol.ts` 的 `escapeHTML()`。 | `core/env.ts`、`core/prompts.ts`、`core/promptRules.ts`、`core/story.ts` |

构建：`npm.cmd run typecheck` 0 error；`npm.cmd run build` 通过（bundle 435.8 KiB，build `2b32446c546468c6`）；`node --check dist/st-voice.js` 通过。

### 2026-12-14 · 修 S3 Pro 提示词匹配 / 声波与音效联动播放 / CC 菜单状态与进度 / 角色音色名可读显示（v0.4.6）

> 用户反馈：①引擎选 S3 Pro Free 但发的仍是 S2/S1 规则，并要求核对 Fish S3 Pro 官方写法；②借鉴原版小手机，音效/氛围音与语音相近时自动联动播放；③CC 菜单需注明「本楼已标注/点击重标」及生成/播放括号进度；④配音页角色音色显示英文乱码 UUID，应优先用收藏名或引擎可读名；⑤确认外发聊天不被标签干扰。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **修复 S3 Pro 提示词未命中 + 按官方校准规则** | `prompts.ts` 原先直接把 `role.model`（跟随引擎时为空串）传给 `rulesFor()`，没读 `settings.connections[engine].model`，导致选 `s3-pro-free` 仍回落成 S2 规则；现改为解析有效引擎模型并传入 `defaultModel`。对照 Fish Audio 官方 S3 Pro / Drama 3 文档更新 `DEFAULT_RULES.drama`（原生支持中英文方括号说戏，句首与句中语气转折处均可用 `[...]`）。 | `core/prompts.ts`、`core/promptRules.ts` |
| 2 | **照原版 `host-sounds.js` 补全声波与音效联动** | ①点单句声波时自动触发「上一句结束 → 本句开始」之间的 `<sfx>`/`<ambience>`（60 秒同楼同标签防重复）；②整楼播放结束时自动触发最后一句之后的尾声效/`<ambience>停</ambience>`；③同名氛围音正在播时自动触发无缝续播不打断，手动再点氛围音按钮则切换停止。 | `core/story.ts` |
| 3 | **CC 菜单标注状态备注 + 括号进度** | 顶栏显示 `第 N 楼 · 本楼已标注（X 句 · Y 音效）/ 尚未标注`；标注项副标题明确区分「本楼已标注，点击会重新标注」；「标注并生成配音」与「整楼播放」旁加括号显示实时进度（如 `（已生成 3/12 句）`、`（第 2/12 句 · 播放中）`），处理中也允许打开菜单查看进度或停播。 | `core/story.ts` |
| 4 | **配音页音色显示可读名（告别英文 UUID）** | `RoleBinding` 新增 `voiceName?: string`；从收藏夹、引擎搜索、自动挑音色选中时同步记录可读名；`Roles.vue` 实时读取收藏夹名称表，按 `收藏夹名 > voiceName > 原始 ID` 展示并支持中文音色名搜索。 | `core/settings.ts`、`ui/RoleEditor.vue`、`ui/Roles.vue`、`core/story.ts` |
| 5 | **外发聊天剥离兜底** | `outgoing.ts` 的 `withoutVoice()` 末尾增加兜底正则清除任何写歪的 `<tts>`/`<i-tts>`，确保绝不漏给正文主模型。 | `core/outgoing.ts` |

构建：`npm.cmd run typecheck` 0 error；`npm.cmd run build` 通过（bundle 436.0 KiB，build `a1fc6e08e03085d6`）；`node --check dist/st-voice.js` 通过。

### 2026-12-14 · 两段式无痕钩子根治「有标签不显示声波条」+ 自愈重画（v0.4.5）

> 用户反馈：正文里能看到 `<tts>` 标签，但没有渲染出声波条。自查定位到根因：① v0.4.2 删掉 `BEFORE_REGEX` 只留 `AFTER_MARKDOWN` 后，酒馆 Markdown/DOMPurify 会抢先剥离、转义或用 `<q>`/`<em>` 拆碎 `<tts>`，导致 `AFTER_MARKDOWN` 匹配不到，且音效标签未进钩子；② DOM 兜底 `decorateNode()` 用了 `parseDialogue()` 而非 `parseWithKnownFormats()`，且 `decorateSounds()`/`restorePlain()` 仍查旧类名 `.vv-sfx`；③ 加载/热更新晚于聊天渲染时未触发楼层自愈重画。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **两段式无痕钩子（照抄原版 ST-iPhonie）** | `BEFORE_REGEX` 单趟把 `<tts>`/`<i-tts>`/`<sfx>`/`<ambience>` 替换成不可见 Unicode 私有区纯文本标记（零 HTML 标签，不干扰任何角色卡正则与隐藏块，且防止 Markdown/DOMPurify 吃掉或拆碎标签）；`AFTER_MARKDOWN` 再把存活的标记还原成声波与音效按钮（自动避开代码块、`<html>` 整页和被正则截断的半截标签）。 | `core/story.ts` |
| 2 | **自愈重画 + DOM 兜底补漏** | `ensureMessageButtons()` 增加 `healFloor()`：正文有合法台词/音效标签但当前 DOM 无按钮时自动按原楼重走一次 `updateMessageBlock`（含隐藏楼同步假渲染，3 秒防抖防循环）；`rerenderChat()` 补齐隐藏楼处理；`decorateNode()` 改用 `parseWithKnownFormats()`；`decorateSounds()` 与 `restorePlain()` 统一改查 `[data-vv-sfx]`。 | `core/story.ts` |
| 3 | **声波 CSS 优先级与兜底色** | 补充 `#chat .mes_text [data-vv-play='1']` 与 `#chat .mes_text [data-vv-sfx]` 选择器，并在 `color-mix` 前加 `color: var(--vv-wave-body) !important;` 兜底，兼容旧版 WebView。 | `styles/main.css` |

构建：`npm.cmd run typecheck` 0 error；`npm.cmd run build` 通过（bundle 432.8 KiB，build `8576da0170e47911`）；`node --check dist/st-voice.js` 通过。

### 2026-12-14 · 修声波小白条 / 外语+译文声波插位 / 单次批量自动挑音色 / 朗读风格去宏 / 音效分组折叠（v0.4.4）

> 用户反馈：①正文挂声波后出现带配音名字的小白条；②外语原文加括号译文时，声波应放在整句（译文）后面，不要夹在原文和译文中间；③多个缺音色角色自动挑音色会并发很多次请求，希望合并成一次；④「朗读风格」不必做成宏，直接当普通提示词开关/编辑即可；⑤「自动挑音色」页希望能看到角色简介、收藏音色与候选列表；⑥音效页筛选下拉框太窄只能看到两个字、平铺 + 「显示更多」不好找、氛围音缺明显标签。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **根治正文声波「小白条」** | 酒馆 DOMPurify 会给 `.mes_text` 内注入元素的 `class` 加上 `custom-` 前缀（`.vv-wave` → `.custom-vv-wave`），导致声波 CSS 全部失效、露出裸 `<button>` 白条。改为在 `data-vv-play="1"` / `data-vv-bars` / `data-vv-bar` / `data-vv-still` / `data-vv-sfx` 上写样式与事件查询，完全免疫 `custom-` 前缀改写。 | `styles/main.css`、`core/story.ts`、`core/protocol.ts` |
| 2 | **外语原文 + 译文声波插到译文后面** | 照抄原版 `voice-plan.js`：`findPhrase()` 增加 `extendParenTail`，自由格式 `applyPlan()` 命中外语原句后，若紧跟 `（译文）` / `(译文)` 则自动顺延到右括号之后再插 `<tts>`，不把声波插进原文和译文中间。 | `core/protocol.ts` |
| 3 | **自动挑音色合并为单次批量请求 + 预览** | 新增 `pickVoicesBatchWithAI()` 与 `formatPickBrief()`，同一楼里所有缺音色角色合并进**一次**文字模型请求，按「角色名｜编号｜一句话理由」逐行返回；提示词页「自动挑音色」Tab 新增「预览」按钮，实时展示 `system` 规则和 `user`（示例角色简介 + 你真实的收藏音色候选列表）。 | `core/model.ts`、`core/story.ts`、`core/prompts.ts`、`ui/Prompts.vue` |
| 4 | **「朗读风格」去宏** | `DEFAULT_BLOCKS` 的 `style` 块直接填入普通可编辑正文（不再用 `{{朗读风格}}` 宏），老用户存的 `{{朗读风格}}` 首次读取自动展开为实际文本；提示词页变量说明移除 `{{朗读风格}}`。 | `core/prompts.ts`、`ui/Prompts.vue` |
| 5 | **音效页分组折叠 + 宽下拉框 + 氛围音标签** | 搜索框独占一行，两个筛选下拉框放到第二行均分宽度（完整显示文字）；去掉 40 条分页与「显示更多」，改为按分组（场景）折叠卡片（带「全部展开/收起」，搜索或选分组时自动展开）；分组头、音效名头和明细行都醒目标注「氛围音（底子/点缀）」与「音效」徽标。 | `ui/Sfx.vue` |

构建：`npm.cmd run typecheck` 0 error；`npm.cmd run build` 通过（bundle 430.8 KiB，build `540b0a409f5d4de4`）；`node --check dist/st-voice.js` 通过。

### 2026-12-14 · 声波默认 0.65 / 精简异步提示词与双 Tab / GitHub 托管原版与 pjy 音效库（v0.4.3）

> 用户定案：①声波默认大小改 0.65；②提示词只讲当前异步任务需要知道的内容，不提模式对比、不搞双语译文（中文原文放中文、外语原文放外语），台词与音效共用一套按模式裁剪槽位，自动挑音色另切 Tab 可编辑；③氛围音插在开头/结尾/地点或氛围变化处，音效页去掉手动选氛围音卡片；④原版小手机 387 个 + pjy 115 个音效全部上传到本仓库 `sounds/` 托管（脱离 ST-iPhonie），按场景分组、保留备注、默认音效也可改备注与删除。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **声波默认 0.65** | `waveScale` 默认值改为 `0.65`（设置、CSS 变量兜底、界面提示同步）。 | `core/settings.ts`、`state/theme.ts`、`styles/main.css`、`ui/SettingsView.vue` |
| 2 | **精简提示词 + 按模式裁剪槽位 + 双 Tab** | 默认台词格式改 `FREE_FORMAT`（`<tts>{角色}|{情绪}|{文本}</tts>`）；重写 `DEFAULT_BLOCKS`（`st-voice:prompts:v3`），彻底去掉双语译文与多余模式对比，明确「中文放中文、外语放外语、氛围音插开头/结尾/地点或氛围变化处」；`blocksForMode()` 在只标台词时跳过 `sfx`、只标音效时跳过台词/朗读规则块；`soundList()` 按「氛围音 / 音效 → 分组」列出并带备注；提示词页新增「标注 / 自动挑音色」双 Tab，`pickVoiceWithAI()` 改为读取用户可编辑的 `loadPickPrompt()`。 | `core/prompts.ts`、`core/model.ts`、`ui/Prompts.vue`、`core/settings.ts` |
| 3 | **GitHub 托管原版 + pjy 音效库（560 条目录）** | 将原版 ST-iPhonie 387 个 mp3 与 `stiphonie-patch/packs/` 4 个 pjy 包 115 个 mp3 提取到 `sounds/base/`、`sounds/pjy/`，生成带场景分组与 `describe` 备注的 `sounds/catalog.json`；`ensureBuiltinSounds()` 首次静默写入 IDB 目录，`resolveSoundBlob()` 首次播放按需从 jsDelivr/raw 下载并缓存进 IDB；音效页去掉手动选氛围音底子卡片，新增「备注（给 AI 看）」编辑栏、「默认音效」补齐键，并支持导入 `.json` 音效包。 | `sounds/*`、`core/sounds.ts`、`core/story.ts`、`core/backup.ts`、`ui/Sfx.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm.cmd run build` 通过（bundle 422.0 KiB，build `f89d177c772e17fc`）；`node --check dist/st-voice.js` 通过。

### 2026-12-14 · 修掉正文与隐藏楼正则被破坏 / 声波尺寸与设置 / 楼层菜单补全（v0.4.2）

> 用户反馈：①打开正文声波后酒馆正则全乱、被正则隐藏的内容全部出现；②隐藏楼声波出现但正则隐藏失效；③声波再调小一点，设置里加大小、变化幅度、颜色开关；④楼层菜单补「标注台词和音效」与「暂停氛围音」。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **根治正文 & 隐藏楼正则被破坏** | ①`attachFormatter()` 改为严格挂 `{ stage: AFTER_MARKDOWN ?? AFTER_REGEX, order: 100 }`（之前未传 `stage` 默认 `BEFORE_REGEX`，在酒馆正则前就插入 `<button>` 破坏了正则匹配）；②删掉 `forceRawWaves()` 及 `refreshFloorDom()` 里的 `host.textContent = text`（之前直接拿未走正则的原始 `mes` 覆盖 `.mes_text`，导致被正则屏蔽的内容全部暴露）；③隐藏楼改用 `stiphonie-patch` 的同步假渲染（`m.is_system = false → updateMessageBlock → finally m.is_system = true`），完整走酒馆正则与排版。 | `core/story.ts` |
| 2 | **声波缩小 + 外观设置** | 默认 `waveScale = 0.7`（70%）；设置 → 正文配音新增：声波大小（45%–120%）、声波变化幅度（20%–150%）、声波颜色跟随酒馆主题开关（SmartTheme）与自定义颜色选择器；变量实时挂到宿主 `<html>` 立即生效。 | `core/settings.ts`、`state/theme.ts`、`ui/SettingsView.vue`、`styles/main.css`、`main.ts` |
| 3 | **楼层菜单新增两项** | CC 悬浮菜单新增「标注台词和音效」（`mode: 'both', prefetch: false`）与正在播氛围音时显示的「暂停氛围音」。 | `core/story.ts` |

构建：`npx vue-tsc --noEmit` 0 error；`npm.cmd run build` 通过（bundle 421.1 KiB，build `74e3313f1724b4e2`）；`node --check dist/st-voice.js` 通过。

### 2026-12-14 · 全量代码审查与对照小手机修 bug / 复刻原版声波按钮 / 隐藏楼原地替换（v0.4.1）

> 对照 `_refs/ST-iPhonie` 逐模块审查全部逻辑代码，修完 30+ 确认的逻辑 bug，并按用户确认补齐：声波按钮完全复刻小手机无外框 5 根形态并去掉说话人名字、隐藏楼原地替换 `<tts>`/`<sfx>` 元素保留排版与正则 + `<br>` 兜底、悬浮菜单同步音色与声波状态、热更新多节点竞速、纯 JS SHA-256 兜底等。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **修掉 `<i?-tts` 正则漏括号导致默认 `<tts>` 全线失效** | `/<i?-tts[\s>/]/i` 实际只认 `<i-tts` 和 `<-tts`，完全不认 `<tts>`；同步修正 `HAS_TAG`、`stripTags`、`refreshFloorDom` 为 `<(?:i-)?tts`。 | `core/story.ts` |
| 2 | **修掉 `decorateNode` 未转义 HTML 吃掉同行 `<sfx>`/`<ambience>`** | 拼装 `holder.innerHTML` 前对前后缀文本做 `escapeHtml()`，避免同段内音效标签被 DOM 吞掉或 HTML 注入。 | `core/story.ts` |
| 3 | **修掉 `http.ts` 直连第三方强带酒馆 CSRF 头** | 仅同源 `/proxy/` 附带酒馆头（GET 无 body 不塞 `Content-Type`）并走 `hostWindow.fetch` + 同上下文 `AbortController` + `credentials: 'same-origin'`；直连外部 `credentials: 'omit'`、绝不泄露 `X-CSRF-Token`。 | `core/http.ts` |
| 4 | **修掉多处引擎协议 bug（G711 / MiMo / Fish / 豆包 / MiniMax / ElevenLabs / 自定义）** | `elevenlabs.ts`+`audio.ts` 修 G711（`ulaw`/`alaw`）二次封 WAV / 丢弃解码结果；`mimo.ts` 修模型名拼写（补 `-tts-`）与 `voicedesign` 请求体；`fish.ts` 修 `s3-pro`/`drama-3` 中文说戏被 `toEnglish` 拦掉、OpenAI 中转 `pcm` 二次封头与清空 `relay` 误判；`doubao.ts` 让 `params.url` 生效；`minimax.ts` 修粤语 `Chinese,Yue`、固定情绪模型门控、PCM 禁发 `voice_modify`；`elevenlabs.ts` 统一走 `request()` 且语言码转小写；`custom.ts` `fish` 形态补传 `model` 头；`sfxGen.ts` 剥离中转尾部 `/v1`。 | `engines/*`、`core/audio.ts`、`core/sfxGen.ts` |
| 5 | **修掉合成 / 缓存 / 队列 / IDB 逻辑 bug** | `tts.ts`：豆包角色语速换算成 `speech_rate`（-50~100）、`peekKey` 补 `.trim()`、`soundOf` 剔除 `model/url/appid/voices`、全密钥冷却时清冷却重试不丢真实报错、记账用实际 `model`；`queue.ts` 统一 waiter 取消语义（单方取消不连坐 follower、运行中无人等待可中止）并修跨引擎队头阻塞；`idb.ts` 失败/断连清空 `opening` + `InvalidStateError` 重连重试 + 写事务等 `tx.oncomplete`；`audio.ts` `durationOf` `finally` 关 `AudioContext`；`voiceFx.ts` 剥离正则加 `g` 且同时清心声/电话词。 | `core/tts.ts`、`core/queue.ts`、`core/idb.ts`、`core/audio.ts`、`core/voiceFx.ts` |
| 6 | **修掉标注插回、发送前清理、音效与播放状态机 bug** | `protocol.ts`：`parsePlanRows` 保留前导译文与拆句多标签并兼容无箭头 `<ambience>`、`applyPlan` 去掉误删同行混合记录的过滤、`findPhrase` 检查 `taken`、标签大小写兼容；`outgoing.ts` 跳过 `role === 'system'`（防删预设 `<thinking>`/`<details>`）、修 `keepLatest` 角色判断与自定义格式；`sounds.ts` 修 `<ambience>停</ambience>` 判 `parts[0]` 与 `pickSound` 力度兜底；`model.ts` 防 `clean()` 误删首句台词、允许纯旁白返回「无」；`prompts.ts` 在场角色走 `visibleRoles`；`prompts.ts`/`promptRules.ts` 改用 `hostWindow.localStorage`；`story.ts` 修播放状态卡死、系统旁白暂停、氛围音淡出竞态、已标楼层允许标音效/补生成、`hookAuto` 与菜单/定时器卸载清理；`main.ts` 防同 build 复用重复挂监听并补 `removeCustomCss()`；`api.ts`/`settings.ts` 修 `setRole` 多作用域覆写与 `updateSettings` 浅合并 `general`。 | `core/protocol.ts`、`core/outgoing.ts`、`core/sounds.ts`、`core/model.ts`、`core/prompts.ts`、`core/promptRules.ts`、`core/story.ts`、`core/settings.ts`、`main.ts`、`api.ts` |
| 7 | **修掉备份 / ZIP / 翻译 / 热更新 / UI 逻辑 bug** | `backup.ts` 修小手机导入 4 处字段层级（`settings.sounds` 音量、`aliases`、`bindings[engine].speed`、`layer`）与全量合并导入音色去重/保留 MIME；`zip.ts` 补 UTF-8 标志位 `0x0800` 防中文名乱码；`translate.ts` 保留 `zh-TW`/`zh-HK`/`zh-Hant`；`update.ts` 升级 Commits API + jsDelivr 精确 SHA 多节点竞速 + 超时 + 先编译校验再卸载；`hash.ts` 补纯 JS SHA-256 兜底；UI 修 `Library.vue` 左滑冲突与补「显示更多」、`Sfx.vue` 分组/类型筛选失效与点缀清理、`Roles.vue` 动作卡 Teleport + `.vv-action-card` 样式 + 切聊天刷新、`RoleEditor.vue` 去残留 `app.voiceEdit` 并将别名/音色 ID/情绪改 `@input`、`Voices.vue` 冒号 ID 收藏/导入漏性别年龄/角色下拉去重、`SettingsView.vue`/`Prompts.vue` 草稿与设置同步、`Field.vue` `range` 转数字、`Usage.vue` 异常捕获。 | `core/backup.ts`、`core/zip.ts`、`core/translate.ts`、`core/update.ts`、`core/hash.ts`、`ui/*`、`styles/main.css` |
| 8 | **复刻小手机原版声波按钮 & 隐藏楼原地替换保留排版** | `story.ts`/`protocol.ts`/`main.css`：声波按钮改为 5 根无外框样式（`unbound` 5 点、`ungenerated` 半透明、`ready` 底部圆点、`generating` 呼吸、`playing` 跳动、`played` 底部短横线），去掉旁边说话人名字；`decorateNode`/`decorateSounds` 原地替换被浏览器解析成未知 HTML 元素的 `<tts>`/`<i-tts>`/`<sfx>`/`<ambience>`，保住隐藏楼 Markdown 与正则排版，兜底 `forceRawWaves` 把 `\n` 转 `<br>`；自动挑音色后 `syncWaveBindings()` 立即把 `unbound` 刷成 `ungenerated`；悬浮菜单改「标注并生成配音」并跟随 voice 手动明暗主题；`protocol.ts` `translationShownBefore` 忽略句末标点判重；`main.css` 去掉全局 `#toast-container` 覆盖并给手机顶栏补 `env(safe-area-inset-top)`。 | `core/story.ts`、`core/protocol.ts`、`styles/main.css` |

构建：`npx vue-tsc --noEmit` 0 error；`npm.cmd run build` 通过（bundle 417.0 KiB，build `227d27e10ed1c017`）；`node --check dist/st-voice.js` 通过。

### 2026-12-13 · 楼层只留 CC / 标注只输出台词行 / 在场角色与自动挑音色（v0.4.0）

> 用户这一轮：①楼层里只注入一个 CC 按钮，不要「整楼」等文字；CC 的颜色 / 深浅 / 高度 / 大小要和酒馆一致；②隐藏楼有标签但不出声波，找原因；③没音色的角色自动在配音页建出来并标记；④开「自动挑音色」时标注后再调 AI 挑音色写回；⑤提示词现在要求 AI 完整重写正文，改成只输出对白，代码按**完全一样的对白**匹配，音效也要跟着对白对上；⑥「朗读规则 / 朗读风格」不要做成红色，当成普通提示词块，可开关可改；⑦点「标注台词 / 标注音效」要有进行中的提示；「标注台词并生成配音」要有 0/N 进度；⑧点「标注台词」总报「正文改写但没有原样返回」，怀疑提示词和在场角色没发出去。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **楼层只留一个 CC** | 删除 `.vv-mes-voice` 和 `.vv-mes-play`（「配音」「整楼」文字按钮）的创建 / 点击 / 样式，升级后残留也会被清掉；CC 用酒馆原生 `.mes_button`，不再自己写 `24×24`、`opacity: .6`、圆角 7px（这就是颜色 / 深浅 / 高度和酒馆不一致的原因）。整楼播放状态改成 CC 的 `data-vv-playing` + `title`。 | `core/story.ts`、`styles/main.css` |
| 2 | **找到正文没发出去的根因** | 柏宝绘 `generateText({brief})` **只把 brief 填进预设里的 `{{request}}`**，不会自己追加 user 消息。我们之前只给预设塞了一条 system 规则、没有 `{{request}}`，所以**整楼正文根本没给模型**——模型只能瞎编，于是每次都报「正文被改写，没有原样返回」。现在预设固定两条：system = 标注规则，user = `{{request}}`（正文）；正文后的要求再一条 user。 | `core/model.ts` |
| 3 | **标注只输出台词行 / 音效行** | 提示词改成：`正文原句 ⇒ 配音格式`；音效单独一行：`正文原句 ⇒ <sfx>名字|轻</sfx>` / `<ambience>名字</ambience>`。**不再要求模型重写整楼正文**。代码 `parsePlanRows()` 解析行、`applyPlan()` 按原句**精确匹配**（先去引号 / 句末标点，再按整句引号内容唯一匹配），把配音标签插回原文；音效锚到同一句时插在该句 `</tts>` 之后，不会破坏标签。模型只回 `<tts>` 三段时，按当前台词格式自动补出 `{译文}`。 | `core/protocol.ts`、`core/prompts.ts`、`core/model.ts` |
| 4 | **长楼切块** | 柏宝绘 brief 上限 4000 字，按段落 / 句子切成 ≤3500 字多次请求，把每次的台词行拼起来再统一插回整楼；原文 24000 字以上直接提示拆楼。 | `core/model.ts` |
| 5 | **在场角色只写名字 + 语种** | `roleTable()` 不再写引擎 / 模型，只输出 `郁森：zh；林晚：ja`；`speakersIn()` 按正文里出现的角色名 / 别名筛人，一个都没命中才回退全部角色。 | `core/prompts.ts` |
| 6 | **规则按默认引擎 + 特殊引擎注入** | `rulesFor()`：先按在场角色里最常用的引擎写一份 `【默认写法 · …】`；只有某个角色单独用了别的引擎 / 模型时，才加 `【TA 的专门写法 · …】`。不再按人重复贴同一份规则。 | `core/promptRules.ts` |
| 7 | **没音色自动建角色** | 标注完（只标音效时不建）按 `result.speakers` 检查：没登记 → 在配音页新建一条（带 `needsVoice: true`）；已有但没音色 → 也标 `待配音`。配音页行上出现「待配」徽章，编辑页顶部有一句提醒；手动配上音色保存后标记自动消失。 | `core/story.ts`、`core/settings.ts`、`ui/Roles.vue`、`ui/RoleEditor.vue` |
| 8 | **自动挑音色（AI）** | 设置 → 正文配音新增「自动挑音色」开关。开着时，标注后对每个缺音色的角色再调一次 AI（独立文字预设 `voice 挑音色`）：从收藏库里按语种 / 性别 / 年龄 / 标签挑一个，输出 `编号｜理由`，代码写回角色的 `engine / voice`，标 `autoVoice` + `autoReason`，`待配` 清掉；选不出来就留着待配并提示。 | `core/model.ts`、`core/story.ts`、`core/settings.ts`、`ui/SettingsView.vue` |
| 9 | **标注 / 生成配音进度** | 点「标注台词」或「标注音效」→ toast「正在标注台词… / 正在标注音效…」；点「标注台词并生成配音」→ 标完在楼层尾显示 `生成配音 0/N`，每完成一句更新，完成显示 `生成配音完成 N/N`（5 秒后收起），不是按钮。 | `core/story.ts`、`styles/main.css` |
| 10 | **隐藏楼声波兜底** | 隐藏楼（`/hide`、`is_system`）可能不在 `#chat` 的可见列表里，或者渲染时**不走 messageFormatter**、`<tts>` 被当 HTML 元素吃掉，textContent 里没有标签，所以扫不到。现在：①`decorateAll()` 额外扫 `.mes[is_system]` / `.mes.is_system`；②订阅 `MESSAGE_HIDDEN / MESSAGE_UNHIDDEN`，事件后再补画一次；③仍没有声波时，按原始 `mes` 自己铺一遍（只对隐藏楼触发）。 | `core/story.ts` |
| 11 | **提示词插槽真修好** | `{{正文}}` 之前被 `fillPrompt` 当成未知变量替换成空串，`annotationParts()` 永远找不到插槽——这也是「提示词里看不到正文 / 角色」的一部分。现在 `PromptVars` 里带 `正文: '{{正文}}'`，插槽生效：它前面的块进 system，后面的（如输出要求）接到正文后的 user。 | `core/prompts.ts` |
| 12 | **硬性输出契约** | 不管用户在提示词页怎么改，system 最后都追加 `PLAN_CONTRACT`（只输出两种行、不重写正文）。旧出厂块（任务 / 台词格式 / 音效 / 插槽 / 输出 / 自由正文）按旧句子检测后自动换新，用户自己写的不动。 | `core/prompts.ts` |
| 13 | **规则 / 风格的展示** | 设置里只保留「朗读规则」编辑（不含朗读风格）；朗读规则 / 朗读风格本身仍然是可以开关、可以改的提示词块，不再给它们单独的错误态样式。提示词预览带一小段样文，能直接看到 system 里的在场角色和 user 里的正文都真的存在。 | `ui/Prompts.vue`、`ui/SettingsView.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 405.0 KiB，build `ece70ddd638120de`）。

### 2026-12-13 · 术语统一 / 3–4 段解析 / 心声电话音效 / 设置收口（v0.3.2–v0.3.9）

> 用户这一轮的口径：①`<tts>` 和 `<i-tts>` 都要能读 3 段（角色|情绪|文本）和 4 段（角色|情绪|译文|文本）；解析失败要在楼层尾给一句**看得见**的话，不能只在控制台打日志；②心声（`*…*` 或情绪以「心声·」开头）与电话（情绪以「电话·」开头）在**生成配音阶段**做特殊处理——心声贴耳压低、电话窄带，标注阶段仍用「心声·」「电话·」前缀；③提示词措辞回到 v0.3.0（保留 `{{正文}}` 插槽），去掉「保留预设要求」「正常续写」残留；④术语统一：标注阶段只说「标注台词 / 标注音效」，生成阶段只说「生成配音」，设置、悬浮卡、提示词、本文全对齐；⑤设置页「外观」一行、正文配音紧随其后、声波律动是挂声波按钮的二级、没有「朗读风格」；⑥每改一个文件先完整读，禁用脚本删 DOM 片段。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **3 段 / 4 段都读** | 新增 `splitVoiceFields()`：`角色|情绪|原文`（3 段）和 `角色|情绪|译文|原文`（4 段）都认，`｜` 全角也认。`exactLines` / `looseLines` / `freeLines` 三条路都接上；4 段时译文进 `translation`（`translationFromTag`），正文前面没有就把译文补显示出来，不会因为换了写法就丢一句给人看的中文。`<tts>` / `<i-tts>` 语义完全一致，**自定义台词格式也先归一短标签**。 | `core/protocol.ts` |
| 2 | **解析失败看得见** | 楼层尾部那条 lint 从「被 CSS 隐藏」改成**恢复显示**，文案改成 `⚠ 标注解析失败：N 处标签没认出来 · <第一个原因>`，手机上允许折行；`dialogueProblems()` 把 4 段算合法，>4 段 / 没闭合 / 占位符角色都给出人话原因。标注后一句都没读出来时，toast 也明说"格式可能对不上，楼层尾部有具体原因"。 | `core/protocol.ts`、`core/story.ts`、`styles/main.css` |
| 3 | **心声 / 电话在生成阶段处理** | 新增 `core/voiceFx.ts`：`voiceEffect()` 认出「心声 / 电话」并把前缀剥掉（只给引擎干净情绪，S3 不会把「心声·」念成说戏），`applyVoiceEffect()` 用 `OfflineAudioContext` 做——**心声**：0.93 倍速、低通 6.5kHz、增益 0.8、前面垫 50ms 静音 + 很近的短尾音；**电话**：380Hz 高通 ×2、1.7kHz 抬 6dB、轻微削波、3.3kHz 低通 ×2、增益 0.85。**正文用 `*…*` / `_…_` 包住的心声即使情绪没写前缀，解析时也补成「心声·」**。处理在 `synthesize()` 的队列任务里做，同 key 只处理一次；缓存 key 里带 `effect`（普通台词不带，旧缓存不失效）。 | `core/voiceFx.ts`（新）、`core/tts.ts`、`core/hash.ts`、`core/protocol.ts` |
| 4 | **术语统一** | 标注动作一律「标注台词 / 标注音效」：楼层悬浮卡「标注台词 / 标注音效 / 标注台词并生成配音 / 整楼播放」；生成动作一律「生成配音」：设置里「自动生成配音」、toast「开始生成配音」；「批量配音」改成「批量标注」。提示词里的「配音标注器」改成「台词标注器」，柏宝绘文字预设改名 `voice 台词标注`（老名字 `voice 配音标注` 仍能认出来并就地改名）。 | `core/story.ts`、`ui/SettingsView.vue`、`core/prompts.ts`、`core/model.ts`、`ui/Prompts.vue` |
| 5 | **设置页收口** | 「外观」= 一行（无大标题，标题就是字段名）；「正文配音」紧跟其后；「声波律动动画」加 `is-child` 挂在「在正文里挂声波按钮」下面；**去掉「朗读风格」**（它只在提示词页里改，设置里不再出现）；恢复 v0.3.5 误删的「自动标注」开关（和「自动生成配音」是两级、互不绑定）。 | `ui/SettingsView.vue`、`styles/main.css` |
| 6 | **提示词回到 v0.3.0 措辞** | 出厂块保持 v0.3.0 那 8 块 + `{{正文}}` 插槽；全文搜过「保留预设要求」「正常续写」，源码 / 构建产物都没有残留；旧 v1/v2 提示词块因为 id 对不上会被出厂内容整份替换（v0.3.2 起的迁移门槛）。台词格式块补一句「标签里 3 段 / 4 段都认，同一楼保持一种写法」。 | `core/prompts.ts`、`ui/Prompts.vue` |
| 7 | **顺带修掉的旧账** | ①`stripTags()` 的短标签正则 `<i?tts` 实际匹配不到 `<i-tts>`（会写成 `<itts`），「整篇重标」会漏删短标签——改成 `<i?-tts`；②`refreshFloorDom()` 判断「酒馆有没有原样吐出标签」也只认 `<tts>`，`<i-tts>` 楼层会被铺成纯文本——两种都认；③去掉设置里重复的一条 `.vv-set-row.is-child` 样式。 | `core/story.ts`、`styles/main.css` |
| 8 | **v0.3.2–v0.3.8 补记**（这几版当时只提交了代码，本文漏了日志） | v0.3.2 提示词块迁移门槛（旧块 <4 个已知 id 就换出厂）；v0.3.3 开关改名 + 宿主 toast 加宽到 380px；v0.3.4 设置里「额外剥离」（一行一条 `<tag>` 或 `/正则/gi`，只作用于发给正文模型的副本）+ 用 CSS 隐藏「已标注」按钮和 lint（lint 本轮恢复）；v0.3.5 设置顺序（外观 → 正文配音）、去掉「提前生成」和两个旧开关行（**误删了「自动标注」**，本轮恢复）；v0.3.6 去掉「保留最近一条做示范」行；v0.3.7 外观合并成一行、声波律动降为二级；v0.3.8 楼层悬浮卡文案定稿。 | 见上 |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 392.4 KiB，build `fa0c1a3ea330e060`）。

### 2026-12-12 · 批量配音 / 现场生成音效 / 下拉抽屉与回弹 / 白名单不截断（v0.2.21）

> 用户两条指令：① 音效白名单**不要把 80 个截断**，库里有几个就发几个；② 做"批量配音、ElevenLabs 现场生成缺失音效、长列表虚拟化 + 下拉抽屉/回弹"三件事，外加**自己去发现问题**。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | 音效白名单**不再截断** | `annotateMessage()` 取音效库名字时去掉 `slice(0, 80)`，去重后按名字排序全发。库里 300 个就发 300 个。 | `core/story.ts` |
| 2 | **批量配音** | `annotateRecent(count, onProgress, force)`：从最后一楼往上数 AI 楼（`count = 0` = 整篇），逐楼标完写回。已经标过的**跳过不花钱**；`force` 先 `stripTags()` 摘掉旧标记再重标（"整篇重标"）；跑的时候只留一条总结果，不刷屏；可中途叫停。设置 → 正文配音里一排按钮：最近 3 楼 / 最近 10 楼 / 整篇 / 整篇重标 / 停，下面一行实时进度。 | `core/story.ts`、`ui/SettingsView.vue` |
| 3 | **现场生成缺失音效（G7）** | 新模块 `core/sfxGen.ts`：ElevenLabs `POST /v1/sound-generation`（`xi-api-key`，走既有密钥池 + 中转 + 酒馆转发），失败 401/402/403/429 才换下一把钥匙；`chatSoundNames()` 扫正文里的 `<sfx>` / `<ambience>`，`missingSoundNames()` 减去库里已有的名字。音效页新增**「缺失音效」卡**（一行一个名字 + 星号按钮现场生成 / 全部生成）和**「现场生成音效」折叠卡**（名字 + 描述 + 时长 + 贴合度，做好直接入 `sounds` 表）。**只在点按钮时发请求，绝不自动烧钱。** | `core/sfxGen.ts`、`ui/Sfx.vue` |
| 4 | **长列表虚拟化** | `.vv-role-row` / `.vv-list-row` 加 `content-visibility: auto` + `contain-intrinsic-size: auto 52px`：屏幕外的行不参与布局和绘制，滚动条高度会记住上次量到的值，所以不跳。配合原有的分页 + 搜索防抖。 | `styles/main.css` |
| 5 | **下拉抽屉 + 回弹** | `.vv-body` 里裹了一层 `.vv-body-inner`，在列表**已经滚到顶**还继续往下拉时内容跟手走（阻尼 0.42、最多 96px），松手：过 56px 打开切换卡（等于从上往下拽出抽屉）+ 轻震动，没过就弹性回位（`cubic-bezier(0.22,1.12,0.36,1)`，带回弹过冲）。输入框 / 文本域 / 滑块 / 自绘下拉上不接管。 | `ui/App.vue`、`styles/main.css` |
| 6 | 〔自查修复〕**「配音」按钮压根没挂上** | `ensureMessageButtons()` 写好了却**没有任何地方调用**，`onClick` 也只认 `.vv-wave`：所以 v0.2.19/20 的手动配音入口是死的。现在 `decorateAll()` 每次都调它，`onClick` 分流 `.vv-mes-voice`（标这一楼）/ `.vv-sfx`（播库里的音效）/ `.vv-wave`（念台词）。 | `core/story.ts` |
| 7 | 〔自查修复〕音效标记只有刚标的那一楼会变成 ♪ | `decorateSounds()` 只在标完那一楼调过。现在 `decorateAll()` 对每楼都跑，并加 `data-vv-sfx-mark` 指纹，不会每帧重扫。 | 同上 |
| 8 | 〔自查修复〕`alert()` 弹失败原因 | 聊天界面里弹浏览器 `alert` 又丑又挡操作。换成：面板开着用自己的 toast，面板关着走宿主 toastr。 | 同上（`report()`） |
| 9 | 〔自查修复〕标注后那一楼的**斜体 / 引用被拍平** | 原来是直接 `textContent = 标注结果`。现在先让酒馆按 `message.mes` 重画：如果它把标记原样吐成文字，就保住它自己的排版再就地注入；只有标记被当 HTML 吃掉了才退回纯文本。 | 同上（`refreshFloorDom()`） |
| 10 | 〔自查修复〕同一楼左右滑一下标注就没了 | 只改 `message.mes` 不改 `message.swipes[swipe_id]`，酒馆一切 swipe 就回到没标注的正文。现在两处一起写。 | 同上（`writeBack()`） |
| 11 | 〔自查修复〕音效白名单改了但提示词不更新 | `ensurePreset()` 在拿不到 `getTextPreset` 的老版本里直接返回旧预设 id，规则永远是旧的。现在拿列表记录**整份写回**。 | `core/model.ts` |
| 12 | 〔自查修复〕提前生成改成并发 | 原来一句一句串行，二十句要等很久。现在按「每家引擎并发数」（上限 4）并行提交，去重靠 `generating` 集合，队列自己去排队；同时补上失败态回写。 | `core/story.ts` |
| 13 | 〔自查修复〕关掉开关后 ♪ 和「配音」按钮留在正文里 | 关开关时先让酒馆按原始 `mes` 重画，重画不了才退回"按钮换文字"的兜底；并把「配音」按钮一起摘掉。 | 同上（`refreshStory()` / `restorePlain()`） |
| 14 | 〔自查修复〕MutationObserver 每帧全量重扫 | 攒 120ms 再统一注入（几十条消息不再每改一点 DOM 就跑一遍 `querySelectorAll`）。 | 同上 |
| 15 | 〔自查修复〕聊天里的声波 / ♪ / 「配音」按钮**根本没有样式** | `.vv-wave` / `.vv-sfx` 用的是 `--vv-*`，那些变量只在 `.vv-root` 上定义；正文在 `.vv-root` 外面 → `var()` 全部未解析，`border` / `background` / `color` 整条失效，退化成"一行秃文字 + 四根透明小柱子"。现在给聊天作用域单独兜底一份最小变量集（currentColor + 一个强调色），五态在 `.mes_text` 里重写一遍，日夜主题都看得见；「配音」按钮也改成跟着正文颜色走（原来写死白色，浅色主题下几乎看不见）。 | `styles/main.css` |
| 16 | 对外接口补两块 | `STVoice.story`（annotate / annotateRecent / cancelBatch / decorate）和 `STVoice.sfx`（reason / generate / names / missing），第三方脚本可以自己做「配音」按钮或批量标。 | `api.ts` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 307.4 KiB，build `42b695bf69374668`）。
### 2026-12-13 · 正文插槽 / 删掉标签 / 隐藏楼装饰 / 图标改用 Font Awesome（v0.3.1）

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **正文插槽 `{{正文}}`** | 用户可以把 `{{正文}}` 写进任意一块：它**之前**的内容进 system，**之后**的内容接在正文末尾一起当 user 发（"先正文、再强调"）。出厂把插槽单独做成一块「正文插槽」，所以「输出要求」默认落在正文后面。 | `core/prompts.ts`、`core/model.ts` |
| 2 | **标题去掉括号** | 提示词块标题与朗读规则标题都改成"直接用标题"（任务与铁律 / 哪些话要标 / 台词格式 / 心声与电话 / 音效标记 / 情绪与声音标签写法 / 朗读风格 / 正文插槽 / 输出要求 / 自由正文模式）。 | `core/prompts.ts`、`core/promptRules.ts` |
| 3 | **台词格式解释清楚** | 新增一段"四个字段到底是什么意思"：`{角色}` / `{情绪}` / `{文本}`=念出来的原文 / `{译文}`=**给人看的中文**（中文台词时两者是同一整句，各写完整）。 | `core/prompts.ts` |
| 4 | **删掉标签** | 标签与"性别/年龄/分组"完全重叠：**移除标签**（编辑表单、筛选、行内展示全去掉），只留 性别 / 年龄（内置枚举、可筛）+ 分组（用户自由命名、只给自己看，不进提示词）。老数据里的 tags 仍留在库里，只是不再展示。 | `ui/Voices.vue`、`ui/RoleEditor.vue` |
| 5 | **隐藏楼也装饰** | 去掉 `is_system` 的拦截：隐藏楼里的台词也能变声波、也能点读、也能用楼层按钮标注。 | `core/story.ts` |
| 6 | **楼层图标改用 Font Awesome** | 自绘 SVG 换成 `fa-closed-captioning`（楼层按钮 / 标注）、`fa-volume-high`（标注并配音）、`fa-play`（整楼播放）：跟着宿主字号和颜色走，不再突兀。 | `core/story.ts` |
| 7 | **弹层再宽** | `.vv-sheet` 680 → 820px。 | `styles/main.css` |
| 8 | **示例名改掉** | 示例里的"柏宝 / 小柏 / 阿柏"统一改成 **郁森 / 小森 / 森森**（柏宝绘扩展本身的名字保留）。 | 多处 |
| 9 | **朗读规则对齐 s3-pro-free** | Fish S3/Drama 规则换成用户实证那一版：英文情绪词/短语、句中可再插方括号、常用声音标签表、[emphasis] 贴词前、[break]/[long-break]、声音标签后跟对应字、一句一个主情绪最多叠三个、不写动作。 | `core/promptRules.ts` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 386.7 KiB，build `3d116e209ab098c3`）。

### 2026-12-12 · 提示词重构（不再注入聊天）/ 楼层「更多」配音入口 / 试听走缓存（v0.3.0）

> 用户这一轮的反馈（原文要点）：①弹层再宽一点，别把提示语挤成两行；②音色库想要内置性别 / 年龄筛选，标签要固定、分组自己起；③收藏音色后能不能不关角色面板就地编辑；④同音色同台词点两次还在重新生成，缓存到底有没有做；⑤删标签时报 `Failed to execute 'put' on 'IDBObjectStore': could not be cloned`；⑥下拉会打开切换卡，这个交互没必要；⑦音效导入要支持压缩包、要能一次选多个；⑧提示词预览里朗读规则还是红的（没替换），"预览"没意义；⑨确认提示词走柏宝绘、是不是直接调 API；⑩提示词页里"正文输入规则 + 下面只读显示"重复；⑪梳理提示词结构；⑫不做随正文输出了，角色前 / 世界书前那些注入还有必要吗（system/user/system 要留）；⑬"随正文自动生成"和"手动生成"分别在哪勾；⑭手动生成要注册楼层「更多」按钮，点开是悬浮框（标注本楼台词 / 标注并配音 / 整楼播放），图标要特别；⑮隐藏楼层能不能配；⑯Fish 都 S3 了，提示词是不是落后；⑰心声 / 电话、音效清单要有提示词指引；⑱"二次加工 vs 原文准确"的度。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **修中文占位符替换不掉（预览"红色"的真因）** | `fillPrompt()` 原来用 `[\w-]+` 匹配变量名，而 JS 的 `\w` **只认 ASCII**：`{{朗读规则}}`、`{{台词格式}}`、`{{语言}}` 一个都替换不掉，提示词里原样把 `{{朗读规则}}` 发给模型（预览里也一样）。改成"花括号里没有花括号就算变量名"。 | `core/promptRules.ts` |
| 2 | **提示词页彻底改用途：标注提示词** | v0.3.0 起**不再往酒馆聊天提示词注入任何东西**（`pushPrompts` / `attachPrompts` / 位置 / 深度 / 角色 全部删除，`main.ts` 也不再推）。这份提示词只在用户点「标注本楼」时作为 **system**、楼里正文作为 **user**，发给文字模型。块的字段只剩 标题 / 正文 / 开关。 | `core/prompts.ts`、`ui/Prompts.vue`、`main.ts` |
| 3 | **预览 = 真正发出去的样子** | 预览把五个变量全部替换成真实内容（音效清单要读库，所以是异步的），分 `── system ──` / `── user ──` 两段显示，带「复制」。删掉每块下面那个重复的只读框（用户："下面还要弄一个只读的显示呢…没必要"）。页面顶部列出所有可用变量及其含义。 | `ui/Prompts.vue` |
| 4 | **出厂提示词重写（8 块）** | ①任务与铁律（原文一字不动 + 允许的二次加工只限情绪词 / 声音标签 / 音效位置）；②哪些话要标（覆盖要全、换人另起组）；③台词格式与字段要求；④心声 / 电话（电话可能是「」【】"" 或无引号转述，情绪加 `电话:` 前缀；心声可能没标点、是自由间接引语）；⑤音效（名字只能从 `{{音效清单}}` 挑，最多 3 处）；⑥情绪写法 `{{朗读规则}}` + `{{角色表}}`；⑦`{{朗读风格}}`；⑧输出要求（第一个字就是正文第一个字）。 | `core/prompts.ts` |
| 5 | **朗读规则更新到 S3 / v4** | Fish 拆成三种写法：**S3 / Drama = 中文方括号写一整句"说戏"**（`[压低声音，带一点疲惫]`）；S2 / S2.1 = 英文短标签 `[sad]`；S1 = 圆括号固定词表。ElevenLabs 明确 v3 / v4 才读方括号、v2 系列别写。`ruleIdFor('fish','s3-pro')` → drama 规则。另加一段**全局朗读风格**（出厂就是用户给的日式 ASMR 风格，可清空）。 | `core/promptRules.ts` |
| 6 | **音效清单带备注和分组** | `{{音效清单}}` 输出成 `- 名字（备注 · 分组）`，库里加新音效 / 备注 / 分组后，下次标注自动带上（每次标注都重新读库）。 | `core/prompts.ts` |
| 7 | **楼层「更多」里的配音入口 + 悬浮卡** | 每条 AI 楼的 `.extraMesButtons`（点 ⋯ 展开的那排）里挂一颗**声波 + 笔**的按钮（自己画的 SVG，不用喇叭那种大众图标）。点开是一块贴着按钮的悬浮卡：**标注本楼台词**（只让文字模型标格式，不生成语音）/ **标注并配音**（标完立刻把这楼台词生成出来）/ **整楼播放**（从头一句一句播）。点外面自动关，滚动也关。 | `core/story.ts`、`styles/main.css` |
| 8 | **试听走缓存** | `audition()` 原来故意不查也不落缓存 → 同一句同一音色每点一次都重新计费。现在和正文配音**用同一套 key**（engine/model/voice/language/emotion/text/参数），命中直接返回，生成成功也写进缓存。 | `core/tts.ts` |
| 9 | **修 IndexedDB 克隆报错** | `idbPut` 里先做 `toPlain()`：Vue 的响应式代理（以及代理里的数组）**不能被结构化克隆**，删标签时把 `tags` 代理写库就报 `could not be cloned`。现在递归拆掉 `__v_raw`，Blob / ArrayBuffer / Date 原样保留。所有表一起受益。 | `core/idb.ts` |
| 10 | **音色库：内置性别 / 年龄 + 固定标签 + 分组** | `FavoriteVoice` 加 `gender`（男/女/中性）和 `age`（儿童/少年/青年/中年/老年），筛选下拉直接用它们；**标签改成固定词表**（温柔/低沉/磁性…共 15 个，点一下勾上，不再自由输入）；**分组仍是用户自己起名**。筛选变成两行各三个下拉：引擎/语种/分组 + 性别/年龄/标签。 | `core/voices.ts`、`ui/Voices.vue` |
| 11 | **收藏后就在角色面板里改** | 角色编辑里点 ＋ 收藏 → **面板内就地展开音色卡**（名字 / 分组 / 性别 / 年龄 / 固定标签），改一下自动存库；不用先关角色再去音色页。 | `ui/RoleEditor.vue` |
| 12 | **音效导入支持压缩包 + 多选** | 一次可以选多个文件；`.zip` 里的音频会全部入库（子目录名当分组），扩展名按 mp3/wav/ogg/m4a/flac/webm 认，找不到音频会明说。 | `ui/Sfx.vue` |
| 13 | **删掉"下拉打开切换卡"** | 内容区下拉不再接管手势（不再位移、不再弹切换卡），下拉就是普通滚动。页面切换保留：顶栏图标 / 左右横滑。 | `ui/App.vue` |
| 14 | **弹层加宽** | `.vv-sheet` 560 → 680px（最高 680px），普通提示语不再被挤成两行。 | `styles/main.css` |

**提示词结构（v0.3.0 版，回答"我还是没看懂"）**

```
用户点「标注本楼」
   ├─ system = 提示词页里【启用的块】按顺序拼起来（变量已替换：台词格式 / 朗读规则 / 朗读风格 / 音效清单 / 角色表）
   ├─ user   = 这一楼正文原文（不预加工）
   └─ 走柏宝绘 STBaiBaiImage.generateText({ presetId, brief, channel: sub|main })
        · 我们把自己的规则写进一个**独立文字预设**「voice 配音标注」（不污染用户已有的预设）
        · 前后没有别的提示词：不经过酒馆的 chat completion，也不叠加预设/角色卡
   返回 → 只做三件事：去代码围栏 / 去掉"以下是"这类开场 / 用最长句做锚点校验"原文有没有被改写"
        → 写回 message.mes + 当前 swipe → decorate 成声波
```

**"随正文"自动生成 / 手动生成分别在哪勾**

- **自动**：设置 → 正文配音 →「回复完成后自动标注」（标这一楼）+「标完自动配音」（标完立刻生成台词音频）。这两个是"新回复一到就干活"。
- **手动**：楼层 ⋯ → 配音按钮 →「标注本楼台词」/「标注并配音」/「整楼播放」。批量仍可在设置里「最近 3 楼 / 最近 10 楼 / 整篇 / 整篇重标」。

**隐藏楼层**：装饰层只处理 `.mes_text` 里能看到的 AI 楼（`is_user` / system 消息跳过）。酒馆里用 `/sys`、`/hide` 生成的系统楼不是正文，不会配音；普通 AI 楼即使被折叠，只要它还在 DOM 里就能点声波。这条在 §11.9 留了"要不要支持隐藏楼"的待办。

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 387.9 KiB，build `07d5fac59fe6eb18`）。

### 2026-12-12 · 修「角色音色 → 添加」点了没反应（v0.2.31）

> 用户实机：**v0.2.30 之后在角色音色页点「添加」完全没有界面出来**。原因是我上一版加的 `<Teleport to=".vv-root">`。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **Teleport 目标找错了 document** | 整个 Vue 应用是挂到**宿主页面**上的（`main.ts` 把容器 append 到 `hostDocument.body`），而脚本本身跑在 iframe 里。`<Teleport to=".vv-root">` 走的字符串选择器解析用的是 **Vue 运行所在的那个 document（iframe 的）**，那儿根本没有 `.vv-root` → Vue 只打一条 warning，然后**整块不渲染**：按钮点了像没反应。改成 `hostDocument.querySelector('.vv-root')` 拿**真实元素**传给 `:to`（拿不到才退回 `hostDocument.body`）。 | `ui/RoleEditor.vue` |
| 2 | **补 `pointer-events: auto`** | 容器 `#st-voice-root` 是 `pointer-events: none`（只有 `.vv-panel` 自己 auto）。挪出来之后这层必须自己可点，否则弹窗"看得见、点不动"。 | `styles/main.css` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 376.7 KiB，build `ad1b4aaa86063a35`）。

### 2026-12-12 · 用量页渠道余额 / 角色编辑真的全屏 / 胶囊不截断（v0.2.30）

> 用户四条零散反馈：①用量界面要显示**各渠道余额**，但**只显示用过的渠道**（Fish 做语音 + ElevenLabs 做音效 → 两家都显示，没用过的不占位）；②音色界面的语种胶囊"太宽、上下被截断"；③角色建立界面**还是只有很短的一小节**（怀疑全屏代码没生效）；④角色编辑里不要「自动调音色」，手动建角色只要三件事：填/搜音色 ID、收藏、从收藏里挑。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **渠道余额（只列用过的）** | 新模块 `core/used.ts`：成功生成语音 / 试听 / 生成音效时各记一次（`markUsed(engine, 'voice' \| 'sfx')`，写宿主 localStorage 的 `st-voice:used-channels`，**不进设置**、不进备份）。用量页顶部新增「渠道余额」卡：只列 `用过的 ∪ 账本里出现过的`，再滤掉"这家引擎没有 `balance()`"的；每行 = 渠道名 + 做成过什么（语音 / 音效）+ 余额原话 + 档位 / 状态 / 下个周期重置时间；单家失败只影响那一行（Fish 缺 `billing:read` 就只报那一条）。有「刷新」键，打开页面自动查一遍。 | `core/used.ts`（新）、`core/tts.ts`、`core/sfxGen.ts`、`ui/Usage.vue` |
| 2 | **角色编辑真的铺满全屏** | 根因不是 `height: 100%` 写错，而是**包含块选错了**：页面内容裹在 `.vv-body-inner` 里，它有 `transform: translateY(0)`（下拉回弹用），于是 `position: fixed` 的包含块从"整块面板"变成"这一层滚动内容" → `100%` 只能拿到内容高度，Roles 页内容短，弹窗就只有一小节。修法：`RoleEditor.vue` 用 `<Teleport>` 挪到面板外层（**目标元素要从宿主 document 取**，见 v0.2.31 的修正），`.vv-modal-wrap.is-plain` 自己照 `.vv-panel` 那两套尺寸写（桌面 `inset:0; margin:auto; width:min(1120px, 100vw-56px); height:min(90vh,920px)`；手机 `top: var(--vv-vt); height: var(--vv-vh)`），`z-index: 100003` 盖在面板（100002）上面，内部 `.vv-modal` 100%/100%。仍无遮罩、无毛玻璃。 | `ui/RoleEditor.vue`、`styles/main.css` |
| 3 | **胶囊不再被截断** | `.vv-chip` 不再写死 `height: 26px`（字号被系统放大 / 行高偏大时会上下切字），改 `min-height: 24px` + `padding: 3px 8px` + `line-height: 1.25`；`.vv-scope` 同样补 `line-height: 1.2` + `display: inline-flex`；`.vv-root` 加 `-webkit-text-size-adjust: 100%`（禁掉手机浏览器的自动放大）。左右内边距 10→8，同样一行能多放一个。 | `styles/main.css` |
| 4 | **角色编辑去掉「自动调音色」** | 删掉 `autoPick()` 与那颗 ✨ 键：自动挑音色是**AI 生成时**给没绑音色的角色用的，手动建角色不该出现。手填区现在只剩四件事：音色 ID 输入、从引擎搜、＋ 收藏进库、◎ 从库里挑（外加试听）。`core/autoVoice.ts` 的 `pickVoice()` 留着，等 AI 侧自动挑音色接上再用。 | `ui/RoleEditor.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 376.6 KiB，build `954c26ccff10a96c`）。

### 2026-12-12 · 音色编辑改成"就地展开"（彻底去掉弹窗）+ 下拉控件打磨（v0.2.29）

> 用户反馈：音色编辑弹窗里"文字和选择框全部错位"；分组/标签/语种下拉不好看；角色弹窗虽然没有遮罩了，但宽高还是怪。并且提示"不一定非要弹窗"。**结论：音色编辑不再用弹窗，改成列表里就地展开的表单。**

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **删掉音色编辑弹窗** | 删除 `FavoriteEditor.vue` 与它的 `.vv-fav-wrap/.vv-fav-editor/...` 样式。原因：弹窗要自己算宽高、要盖遮罩、还容易和角色弹窗抢样式；手机上尤其别扭。 | `ui/FavoriteEditor.vue`（删除）、`styles/main.css` |
| 2 | **改成就地展开表单** | 音色库里点某行的「编辑」，就在**那一行下面**长出一块表单：所有字段都"标题在上、控件在下、占满整行"（`.vv-fav-field`），分组与语种并排成两列（`.vv-fav-grid`，窄屏自动变一列）。不会再出现左右错位。字段：名字 / 备注 / 分组 / 语种 / 标签（胶囊 + 已有标签下拉 + 新标签输入）/ 独占绑定 / 参考音频 / 删除（两次确认）/ 收起。 | `ui/Voices.vue`、`styles/main.css` |
| 3 | **收藏后自动带到编辑** | 「全部音色」点 + 收藏 → 自动切到「音色库」、清掉筛选、**展开这一行**并滚到它（`scrollIntoView` 用宿主 document，不是 iframe 的）。角色弹窗里顺手收藏 → 记下 id（`app.voiceEdit`），下次打开音色页时自动展开那一条，并提示去补标签。 | `ui/Voices.vue`、`ui/RoleEditor.vue`、`state/app.ts` |
| 4 | **下拉控件打磨** | `.vv-pick.is-compact`：高 32px、圆角 10px、底色 5% 墨、边框更淡；hover / 展开时用强调色底（`--vv-accent-soft`）。四个筛选下拉在一行时不再显得挤。 | `styles/main.css` |
| 5 | **角色编辑铺满面板** | `.vv-modal-wrap.is-plain` 去掉内边距；内部 `.vv-modal` 改成 `width/height: 100%` + `border: 0` + 面板圆角 —— 不再算 `min(960px, 100%-8px)` 那套，宽高在任何屏上都是"刚好铺满"。（仍无遮罩、无毛玻璃） | `styles/main.css` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 370.9 KiB，build `490e880aa1644d51`）。

### 2026-12-12 · 角色编辑弹窗与音色收藏卡分开（v0.2.28）

> 用户反馈：上一版之后**角色编辑弹窗变得很小、还多了一层毛玻璃遮罩**。要的是：高且宽（比原来再宽一点）、**底层不要遮罩**、直接盖在圆角面板上。怀疑我把两个弹窗混在一起了 —— 确实共用了一套 `.vv-modal-*`，现在拆开。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **角色编辑弹窗：更宽更高、没有遮罩** | 根节点加 `.is-plain`：`background: transparent`、`backdrop-filter: none`、`animation: none`（不再有那层毛玻璃和淡入）；尺寸从 `min(780px, 100%-20px) / min(97%,1040px)` 提到 **`min(960px, 100%-8px) / min(99%,1200px)`**，四周只留 4px，直接盖住圆角面板。 | `ui/RoleEditor.vue`、`styles/main.css` |
| 2 | **音色收藏卡用自己的弹层** | 不再借 `.vv-modal-wrap`：新类 `.vv-fav-wrap`（`z-index: 60`、自己的轻遮罩 `rgba(0,0,0,.3)` + 6px blur）+ `.vv-fav-editor`（520px，最高 88%）。两层 z-index 分开（角色 50 / 收藏 60），既不会互相改样式，也能明确"收藏卡叠在角色弹窗上面"。 | `ui/FavoriteEditor.vue`、`styles/main.css` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 373.1 KiB，build `bc968532fdeca22e`）。

### 2026-12-12 · 音色库改造（四个下拉筛选 / 默认不分组 / 收藏即弹编辑卡）+ Fish 403（v0.2.27）

> 用户对音色收藏库提了三条：①要有**按引擎筛选**和**自定义分组**；②筛选别用输入框，改下拉；③收藏的那一刻就弹出编辑框，别等进库以后再改。另外明确：**默认不分组**，只有选中某语种时才出现 `ZH` 那种表头。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **四个筛选下拉排在同一行** | 引擎 / 语种 / 标签 / 分组，全是下拉（选项来自库里真实存在的值），`.vv-chips.is-nowrap` + 每个 `flex: 1 1 0`，一行四个、长了省略号。搜索框单独一行在上面。 | `ui/Voices.vue`、`styles/main.css` |
| 2 | **默认不分组** | 去掉"默认按语种分组"的卡片堆：没筛选时就一列平铺。**只有选了筛选**，列表顶上才出现一条表头——选语种显示 `ZH`，选分组显示分组名，选标签显示 `# 标签`，选引擎显示引擎名。 | 同上 |
| 3 | **自定义分组** | `FavoriteVoice` 加 `group` 字段（老数据读出来是空串，= 不分组）；分组下拉的选项来自库里已有的分组，可以填不重复的。 | `core/voices.ts` |
| 4 | **收藏即弹编辑卡** | 新增 `ui/FavoriteEditor.vue`（弹窗）：名字 / 备注 / 分组 / 语种 / 标签 / 独占绑定 / 参考音频，**下拉为主**（语种、分组、已有标签、独占都是下拉；新建分组/自定义语种/新标签是"额外动作"），带删除（要点两次确认）。三个入口都用它：①「全部音色」点 + 收藏 → 立刻弹；②「音色库」点某行的编辑 → 弹；③**角色弹窗里顺手收藏** → 也立刻弹（叠在角色弹窗之上）。 | `ui/FavoriteEditor.vue`、`ui/Voices.vue`、`ui/RoleEditor.vue` |
| 5 | **收藏不再静默** | 原来点 + 只弹一句 toast、什么都没填；现在"已收藏 · 完善一下"的卡直接开在那儿，名字/分组/语种/标签一次填完再保存；已经在库里的音色再点 + 会提示"直接改就行"并打开同一张卡。 | 同上 |
| 6 | **Fish 403 说人话** | 用户实机：`403 Required scope: billing:read`。这版识别 403 + scope，直接说：**这把密钥没有 billing:read 权限，查不了余额，但不影响配音**；想查就去 Fish 后台勾上，不想加就忽略这个按钮（不再换三种写法白试）。 | `engines/fish.ts` |
| 7 | 音色库导出格式升到 v2 | 多带 `group`；导入时也读 `group`（v1 老文件照样能导，只是没有分组）。 | `ui/Voices.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 372.6 KiB，build `c7ce7aa8f5e0eea8`）。

### 2026-12-12 · UI 收口（版本号 / 下拉并排 / 无滚动条 / 组头单行）+ Fish 查余额（v0.2.26）

> 用户实机反馈四条：①顶栏版本号后面那一长串 build 不要；②Fish 测钱包不对、回 400；③音色库「全部语种 / 全部标签」要并排一行；④所有界面去掉滚动条，音效页「现场生成音效」那行的标题和小字挤成两行。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **只显示版本号** | 顶栏副标题 `v0.2.26`；设置 → 数据里也是 `v0.2.26`；检查更新的提示也不带 build 哈希。（`build` 仍留在 `/api` 的 `diag()`、`dist/version.json`、bundle 首行里，方便排查，只是界面不显示） | `ui/App.vue`、`ui/SettingsView.vue` |
| 2 | **下拉并排** | 根因：`.vv-chips > .vv-pick-field` 被写死 `flex: 1 1 auto; width: 100%`，在可换行的 `.vv-chips` 里每个下拉各占一整行。改成 `flex: 1 1 0; width: auto; max-width: 50%`，并让同一行的搜索框 `flex: 2 1 0`（音色页、音效页的筛选行都受益）。 | `styles/main.css` |
| 3 | **去掉所有滚动条** | `.vv-root` 及其所有后代 `scrollbar-width: none` + `::-webkit-scrollbar { width/height: 0; display: none }`；滚动功能不变，只是不画灰杠（面板、弹层、JSON 预览、列表都覆盖）。 | `styles/main.css` |
| 4 | **组头始终一行** | `.vv-group-head` 现在 `flex-wrap: nowrap; white-space: nowrap`：标题可缩可省略（`min-width:0 + ellipsis`），小字最多占 52% 且省略号，中间那条细线弹性 `min-width: 12px`。音效页「现场生成音效」的右侧小字从"完整原因"改成短标识（`ElevenLabs` / `需要配置`），完整原因仍在下面那行 `p.vv-hint` 里，并用 `title` 兜住。 | `styles/main.css`、`ui/Sfx.vue` |
| 5 | **Fish 查余额** | ①请求头只带 `Authorization` + `Accept`（照小手机，GET 上多带 `Content-Type` 有的网关会 400）；②依次试三种写法：`?check_free_credit=true` → 不带参数 → `?check_free_credit=false`（400/404/405/422 才换下一种）；③余额字段宽松解析（`credit / api_credit / credits / balance / remaining / amount`，字符串数字也认），显示成 `余额 X 积分（含免费额度）`；④全都失败时把**服务原话**带出来：`查余额失败：<status> · <打码后的响应体>`，不再只说"格式不符"。 | `engines/fish.ts` |
| 6 | **测通文案说清楚** | 测通故意用占位音色发空请求，服务器回 400/422 是**预期**（说明地址与鉴权链路活着）。文案改成明确说明这一点，避免把"400"当成故障。 | `ui/Engines.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 364.9 KiB，build `a30c706ace9ac1d5`）。

### 2026-12-12 · 小手机备份导入对齐真实字段（v0.2.25）

> 用户澄清：只要**音色、收藏音效、已经生成的音频**，密钥自己填。核对小手机 `core/backup.js` + `core/library.js` 后发现两处映射错了，改正。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **`favorites` 不是音色池，是"收藏的语音"（音频）** | 小手机 `library.js` 里 `favorites` 行是 `{id,requestKey,role,text,translation,engine,model,voice,blob,type,size,createdAt}`——收藏的是**生成出来的音频**。现在导入时用它重算**我们自己的**缓存 key（`peekKey({engine,model,voice,text,emotion,language})`），同一句、同一音色、同样的设置就能直接播、不再花钱；算不出 key 的用 `ip_<id>` 兜底，仍留在音频页里能听。原 key 记在 `meta.legacyKey` 备查。 | `core/backup.ts`、`core/cache.ts` |
| 2 | **参考音频（`references`）→ 音色收藏** | `settings` 部分会带 `references` 这个 media store（配音用的参考音频）。现在搬成我们的 `FavoriteVoice`（`source:'reference'`、带 `refAudio`）。 | 同上 |
| 3 | **收藏的音频不再被淘汰** | `trim()` 原来不认 `favorite` 标记（注释说保护、代码没做），现在真的跳过 `favorite === true` 的行——搬过来的收藏不会被"按最旧删"删掉。 | `core/cache.ts` |
| 4 | 导入结果说人话 | 报告搬了几条：角色音色 / 收藏的语音 / 音效 / 参考音频；一条都没搬时明确提示"导出时要勾「设置、预设和角色音色」「收藏的语音」「音效」"。 | `core/backup.ts`、`ui/SettingsView.vue` |

⚠ 小手机的备份**不包含"全部已生成音频"**（没有缓存部件），只包含你**点过收藏**的那些（`收藏的语音`）。要搬音频得先在旧设备上把它们收藏。

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 363.7 KiB，build `dd2cda06513a3a8b`）。

### 2026-12-12 · 整楼播放 / 旁白 / 音效跟读 / 注入事件 / 相册只接 voice / 小手机备份迁移（v0.2.24）

> 用户要求：把 §11.9 剩下的都写掉、一次给；并说明"相册和 voice 都是自己写的，把相册里原来接小手机的接口改成接我们的"；另外要迁移旧数据，字段得对得上。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **整楼播放器** | 楼层尾部新增「整楼」按钮：队列 = 台词（+可选旁白），一句播完自动下一句；再点一次 = **暂停**，暂停中再点 = **继续**（继续时如果这一句已经生成好就直接接着播，没生成好就等它生成完）；播完自动归位。单句点声波会先把整楼停下，不会两条音轨打架。 | `core/story.ts` |
| 2 | **旁白（整篇朗读的正文部分）** | 设置里可开「整楼播放时把正文也念出来」；台词之间的叙述按句末标点打包成 ≤220 字的小段，**只念正文不念标签**（图片/手机消息/代码块/音效标记都剔掉）。旁白可以用浏览器自带 `speechSynthesis`（免费、不落缓存），也可以走配音页里名叫「旁白」的那个人。 | `core/story.ts`、`ui/SettingsView.vue` |
| 3 | **音效跟读** | 每一句台词开始播之前，把"上一句结束 → 本句开始"之间的 `<sfx>` / `<ambience>` 标记放掉；氛围音当底子循环，`<ambience>停</ambience>` 立刻淡出。音效和台词**各走一条音轨**，不互相掐断。 | `core/story.ts` |
| 4 | **8 态 + 缓存现算** | 声波除了原来五态，补 `unbound`（没绑音色，点它会提示去选）、`paused`；`ready` 不再只看内存 Set：楼层渲染后用 `peekKey() + cacheHas()` 从**音频缓存**点亮（刷新页面、换聊天也认得出来），并且每层楼只查一次。 | `core/story.ts`、`core/cache.ts` |
| 5 | **注入改成事件驱动** | 订阅 `CHAT_CHANGED / MESSAGE_EDITED / MESSAGE_UPDATED / MESSAGE_DELETED / MESSAGE_SWIPED / GENERATION_ENDED / CHARACTER_MESSAGE_RENDERED`，统一 40ms 节流重画；换聊天会停播、停氛围音、清掉状态灯。 | `core/story.ts` |
| 6 | **多格式回退** | 读楼时按「当前格式 → 内置默认 → 自由正文 → 旧属性格式」逐个试，换过格式的老楼层也能读出来。 | `core/story.ts` |
| 7 | **标签写歪了看得见** | 楼层尾部挂一个红色小条：`⚠ N 处标签没认出来：<第一个原因>`（手机上 `title` 看不见，所以要有可见的字）；修好后自动消失。 | `core/story.ts`、`styles/main.css` |
| 8 | **提示词补齐** | `{{语言}}` 现在会填「默认台词语言 + 在场每个人各自的语言」；朗读规则把 ElevenLabs 那段也带上；末尾统一追加 **KEEP_REPLY**（"插件规则只加不减"，别把状态栏/选项/思考过程挤掉）。 | `core/prompts.ts` |
| 9 | **音量 / 律动** | 设置里加「音效音量」「氛围音音量」两根推子（播放端增益，不影响缓存）和「声波律动动画」开关。 | `core/settings.ts`、`ui/SettingsView.vue` |
| 10 | **密钥被拒可见** | 引擎页密钥池里，刚被服务拒过的钥匙标红写「被拒」（冷却 10 分钟自动恢复），不再只有"在用 / 不在用"两种。 | `core/tts.ts`、`ui/Engines.vue` |
| 11 | **相册只接 voice** | 相册（ST-BaiBai-Album v0.15.55）删掉 `window.stIphonie` 回退：留声的后端只认 `window.STVoice`；台本里「打开小手机」改成「去 voice 配角色」（`STVoice.open({tab:'dub'})`）；文案里的"小手机"全改成 voice。 | 相册仓库 `src/core/tts.ts`、`src/ui/VoiceView.vue` |
| 12 | **小手机备份能直接搬进来** | 设置 → 数据 → 「导入小手机备份」：读 ST-iPhonie 导出的 `.json`（`{app:'ST-iPhonie',kind:'backup',data:{…}}`，二进制是 `{"$blob":{type,data}}`），**宽容映射**成我们的数据结构：`routes → 角色绑定`（`mini→minimax`、`eleven→elevenlabs`）、`favorites → 音色收藏`、`sounds → 音效库`（`ambience|bed/dot → kind/layer`、`light/heavy|轻/重 → strength`、ElevenLabs 来源 → `source:'eleven'`）、`settings.general` 里能对上的开关（短标签/默认语言/音量/正文配音/去掉旧标签…）、旧预设的台词格式（编译得过才用）。密钥若是加密导出会明确说"需要重新填"，其余照搬。 | `core/backup.ts`、`ui/SettingsView.vue` |
| 13 | **对外接口补播放** | `STVoice.story` 新增 `play(mesid)` / `stop()` / `phase(mesid?)` / `queue(mesid)`，第三方（相册）也能驱动整楼播放。 | `api.ts` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 362.7 KiB，build `795787cfe77e45fc`）。相册 `0.15.55` 也已构建并推送（typecheck 0 error）。

### 2026-12-12 · 引擎层照小手机重写 + 热更新 + 全量备份迁移（v0.2.23）

> 用户要求：把剩下的一次解决，只做"对照小手机核实"，不用我测试；顺便加**热更新**开关，并问"能不能复用旧 iPhone 里的密钥/音色/音效/已生成音频"。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **Fish 双通道** | 读官方 `GET https://api.fish.audio/compat/v1/models`（30 分钟缓存，失败保留出厂集合 `s2.1-pro / s2.1-pro-free / s2-pro / s1`）决定走哪条：compat `/compat/v1/audio/speech`（浏览器可直连，body 是 `input/voice/response_format` + `provider.options['fish-audio']` 的点号参数）还是原生 `/v1/tts`（字段平铺 + `model` 请求头，`drama-3 / s3-pro` 走这条）。采样率按格式过滤（mp3 只 32k/44.1k、opus 只 48k），`normalize_loudness` 只给 s2 系列，`mp3_bitrate` 只给 mp3，并补了 `chunk_length / min_chunk_length / max_new_tokens / early_stop_threshold`。音色 info 加 ♥ 数。 | `engines/fish.ts` |
| 2 | **豆包改 v3 协议**（原来是 v1，等于没接对） | `/api/v3/tts/unidirectional`（默认走 `/proxy/` 前缀）+ `X-Api-Resource-Id / X-Api-Request-Id / X-Api-Key`（旧版 `X-Api-App-Id + X-Api-Access-Key`）+ `user/req_params`；情绪进 `additions.context_texts`（≤6 字且不像说戏就补成"用…的语气说"），只在合成 2.0 / 复刻 2.0 表现力版下发；`post_process.pitch`；回答是**连续 JSON 帧**（`code 0 / 20000000`，base64），自己写状态机解析（字符串里的括号不算、断流报"没有完成标记"）。模型表补 `-concurr`。 | `engines/doubao.ts` |
| 3 | **MiMo 改成真实接口**（原来整家是编的） | `POST https://api.xiaomimimo.com/v1/chat/completions` + Bearer；`mimo-v2.5-tts / -voicedesign / -voiceclone`；`messages: [user=风格说明或音色描述, assistant=台词（情绪写句首 `(开心)`）]` + `audio:{format:'wav', voice}`；音频在 `choices[0].message.audio.data`（base64）；内置 9 个音色（冰糖/茉莉/苏打/白桦/Mia/Chloe/Milo/Dean/mimo_default），音色 id 不对会直接说清楚。 | `engines/mimo.ts` |
| 4 | **ElevenLabs 按模型门控** | 模型表换成 9 个（默认 `eleven_v4`）；`voice_settings` 按模型只发它认的：v4 → stability+similarity，v3 → 只 stability 且取 0/0.5/1，flash → 不要 style/boost，`multilingual_v2` → 不发 `language_code`，v3/v4 不发 speed；默认值不发（`enable_logging` 只在 false 时进 query）；参数名改 `output_format`，**补 `sampleRate`**（pcm/ulaw/alaw 自封 WAV 才对得上采样率）；中转 base 去掉尾部 `/v1|/v2`；v3/v4 情绪写 `[word]` 前缀；余额补 `tier / resetAt`（`Balance` 扩了字段）。 | `engines/elevenlabs.ts`、`engines/types.ts` |
| 5 | **400 字段自愈** | `core/tts.ts` 新增 `sendHealed()`：400 且报文含「Providing X is not supported with the 'M' model」→ 记住「引擎:模型 → 字段」、把该字段从请求体删掉（`voice_settings.speed` 这种删子键，删空连父键一起删）、**同一把钥匙重发一次**；之后同一模型不再发这个字段。只处理顶层/一层嵌套，不改用户设置。 | `core/tts.ts` |
| 6 | **密钥池：成功即前移** | 哪把钥匙成功，就把 `current` 挪到它（照小手机 `nextKey`）：否则第一把坏钥匙永远排第一，每句话都先吃一个 401。 | `core/tts.ts` |
| 7 | **热更新** | 新模块 `core/update.ts`：拉 `dist/version.json` 比 build → 有新版本再拉 `dist/st-voice.js` → 先调上一份实例的 dispose → `new Function(code)()` 就地换掉（不用刷新）。设置 → 数据 里：`当前版本/build`、`检查更新`、`现在更新`、`启动时自动检查更新`（只提示不自动替换）、上次检查时间。CSP 拦 `new Function` 时会明确报错。 | `core/update.ts`、`ui/SettingsView.vue`、`main.ts` |
| 8 | **全量备份 / 换设备迁移**（回答"能不能复用旧 iPhone 的数据"） | 新模块 `core/backup.ts` + store-only ZIP 读回（`core/zipread.ts`）：一个 `.zip` 里装 **设置 + 角色 + 提示词块 + 朗读规则 + 音频缓存（含收藏标记）+ 音效库（含时长/来源/描述）+ 音色收藏（含参考音频）**，导出→导入就搬完；导入是合并（同 key / 同 id 跳过），旧设备上导出、新设备上导入。设置 → 数据 → 「换设备 / 迁移」。 | `core/backup.ts`、`core/zipread.ts`、`ui/SettingsView.vue` |
| 9 | **音效生成参数对齐** | `influence` 默认 0.3（原来 0.5）；时长支持 **0 = 自动**、上限 30 秒；`model_id = eleven_text_to_sound_v3`；`loop` 可选；描述清洗（去围栏/去 `Prompt:`/去引号/压空白、≤450 字）；读响应头 `character-cost` 报出花了多少额度。 | `core/sfxGen.ts`、`ui/Sfx.vue` |
| 10 | 音效库/缺失音效改用同一套解析 | `chatSoundNames()` 改用 `parseSounds()`（认属性、`|轻`、`<ambience>停</ambience>`），名字走 `soundName()` 归一，和小手机一致。 | `core/sfxGen.ts` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 345.2 KiB，build `e33f4cdb2cadb731`）。

### 2026-12-12 · 对照小手机逐项核对：`i-tts` 兼容 + 协议全量移植 + 发送前剔标签（v0.2.22）

> 用户要求：**逐个对照小手机的脚本**（它是完整版，我们是复刻版，行为要大致一致），另外**标签兼容 `i-tts`**。
> 做法：派了 4 个只读考古任务，分别读小手机的「播放/音效层」「引擎/密钥/语音规划」「角色与设置 UI」「注入与发送前处理」，下面 1–10 是按报告落地的东西，§11.9 是还没补的清单。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **`<i-tts>` 完全兼容** | 小手机的短标签 `<i-tts>` 和 `<tts>` 语义一模一样（`shortVoiceFormat` 只是换标签名）。解析时把 `<i-tts>` 归一成 `<tts>` 复用整套修复，再用偏移表把下标挪回原文；自由正文、旧属性格式、`dialogueProblems` 全都认两种写法。 | `core/protocol.ts` |
| 2 | **新输出可用短标签** | 设置 → 正文配音加开关「新输出用短标签 `<i-tts>`」（照小手机 `shortTags`）。只影响**内置格式**往哪边写；自定义格式原样。`activeDialogueFormat()` 是唯一出口，注入/预览/标注都用它。 | `core/settings.ts`、`ui/SettingsView.vue` |
| 3 | **解析器全量移植** | 不再是"一条正则碰运气"：字段编译（自由正文只要三段）、代码块跳过、占位符角色拒绝（`{{角色}}`/名字/姓名…）、等长修复链（`<TTS>`、`｜`、`"…"`/「」/『』/＂、斜体外包引号、心声写在 `*…*`/`（…）`）、双层引号、`looseLines`（两段式/无引号）、`mendLine`（中文被拆两半）、`freeLines`（自由正文 + 反推显示起点）。 | `core/protocol.ts` |
| 4 | **发送前剔标签（最大的缺口）** | 新模块 `core/outgoing.ts`：旧楼层的每句台词**只发中文译文**（标签和原文都不发），音效标记整段不发；「保留最近一条做示范」可选。挂 `CHAT_COMPLETION_PROMPT_READY`（也认 `GENERATE_AFTER_DATA`），并给整合版留了全局 `voiceGenerateInterceptor`。以前旧楼是"译文+原文"双份进上下文，token 约 ×2，模型还会照抄旧格式。开关：`stripVoice`（默认开）/`voiceExample`（默认关）。 | `core/outgoing.ts`、`main.ts` |
| 5 | **关掉配音也不露标签** | 关掉时 `messageFormatter` 钩子改用 `plainDialogue()` 只留译文（原来直接返回原文，正文里就露出 `<tts>…`）。 | `core/story.ts` |
| 6 | **台词渲染保住译文** | 注入时把"整行"换成声波会把译文一起吃掉（外语台词等于只剩一个按钮）。现在只换**标签本身**（`tagRangeOf()`），译文留在正文里；钩子路径输出 `“译文” + 声波`。 | `core/protocol.ts`、`core/story.ts` |
| 7 | **音效语义对齐** | `strength` 从 `light/heavy` 改成 `''/轻/重`（模型写的就是「轻/重」）；`layer` 只有氛围音才有；名字归一（去空格/引号/竖线、≤20 字）；宽松查找只留"长度最接近"的那一个名字（不再"开门"命中"关门窗"）；`pickSound` 按力度挑、排除上次那条、每次 ±5% 音高与随机音量；支持 `<ambience>停</ambience>` 立刻停。 | `core/sounds.ts`、`core/story.ts`、`ui/Sfx.vue` |
| 8 | **音效独立音轨** | 点 ♪ 不再 `stopAudio()` 掐掉正在念的台词：音效一条轨、氛围音一条轨（循环 + 该名字下的点缀 8–25 秒随机，停的时候淡出）。 | `core/story.ts` |
| 9 | **提示词自动注入 + 6 参 bug** | `setExtensionPrompt` 少写一个 `scan` 参数，`role` 落进了 scan 槽位 → 注入块的角色永远是 system。改正为 `(key, text, position, depth, false, role)`；清理改用 `position = -1`；并挂 `GENERATION_AFTER_COMMANDS` 每轮自动推一次（原来只有手动点「推送」）。 | `core/prompts.ts`、`main.ts` |
| 10 | **一批对齐修复** | ① 缓存 key 加 `language`（换语种不再放旧音频）；② 角色音量改成**播放增益**，不再折进引擎参数（改音量不再重新计费）；③ 密钥成功后把 `current` 前移，全被拒时本次不再重试刚被拒的钥匙；④ 装饰跳过 user 楼 / 便签 / 推理块 / 代码块 / 编辑框；⑤ `data-vv-done` 指纹改成"替换后"再算（原来每 120ms 全量重解析一遍）；⑥ 换台词格式也重画楼层（原来只有开关翻转才重画）；⑦ 同一句连点两次不再出现两条音轨同时念（`playToken`）。 | `core/tts.ts`、`core/hash.ts`、`core/story.ts` |
| 11 | **配音页交互重做**（报告里 6 个 bug） | 去掉原生 `window.confirm` 和"长按=删人"：长按或点 ⋯ 打开**行内动作卡**（试听/修改/删除，删除要再点一次才确认）。顺带修：删完人又被 `click` 打开编辑页导致**复活**、`touchmove` 监听器与计时器泄漏、"缺东西"不写原因、"再点一次确认"只改 title（手机上根本看不见）、同名校验把跨卡同名「角色档」误判冲突、`autoPick` 换引擎不清 model、音色列表先切片再分组导致计数是子集。另加搜索与「全部 / 可以出声 / 待配音」计数 chips。 | `ui/Roles.vue`、`ui/SettingsView.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 325.8 KiB，build `a0fd1e0e02a2cacb`）。

### 2026-12-12 · 音效只从库里挑（v0.2.20）

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | 配音标注的提示词里塞**音效白名单** | 请求前先读音效库，把已有名字（去重、最多 80 个）写进规则：「**名字只能从下面这个清单里挑，一个字都不要改**，清单里没有的就不要标；对不上就不加音效标记，别硬凑」。 | `core/model.ts` 的 `annotationRules(…, soundNames)` |
| 2 | 音效库为空时**不要求**音效 | 库里一个音效都没有时，规则改成「这次不要加任何音效标记（音效库是空的，标了也播不出来）」，省得正文里出现点不响的 ♪。 | 同上 |
| 3 | 调用方把清单传进去 | `annotateMessage()` 先用 `listSounds()` 取名字再去请求；取不到就按空库处理。 | `core/story.ts` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 290 KiB 级，build 见 `dist/version.json`）。
### 2026-12-12 · 手动楼层配音（柏宝绘接口）+ 音效合并 + 两个可选拓展（v0.2.19）

> 用户定案：**只做手动给楼层配音，并且和音效合并（一次请求）**；不走"随正文一起输出"。
> 完整流程：正文输出完 → 用户手动点这楼的「配音」→ 请求里带**音频 + 音效**提示词 →
> 把标注结果写回正文 → 用户点声波播放。

| # | 做了什么 | 怎么实现 | 落地 |
|---|---|---|---|
| 1 | 模型调用**走柏宝绘接口** | `STBaiBaiImage.generateText({ presetId, brief, channel })`；自己建一份「voice 配音标注」**文字预设**（`createTextPreset` + `saveTextPreset`，只放一条 system 规则），不污染用户已有预设。校验模型有没有**原样返回**（用最长 3 句做锚点），改写了就报错不用。 | `core/model.ts` |
| 2 | 手动给楼层配音 | 每条 AI 楼尾部注入一个「配音」小按钮；点了 → 取这楼 `mes` → 发一次请求（台词 + 音效一起标）→ 写回 `chat[mesid].mes` + `saveChat()` + 重刷 DOM → 立刻能点着听。已经标过的楼不重复花钱。 | `core/story.ts`（`annotateMessage` / `ensureMessageButtons`） |
| 3 | **音效合并** | 提示词里同时要求 `<sfx>名字|轻重</sfx>` 与 `<ambience>场景</ambience>`；渲染成 ♪ 音效小按钮，点击时从**音效库**按名字找（同名多版本随机挑一个，§6.9 G2/G4）播放。 | `core/story.ts`（`decorateSounds` / `playSfx`）、`core/sounds.ts` |
| 4 | 拓展一：**自动配音** | 开关「自动配音」：`eventSource` 收到 MESSAGE_RECEIVED / MESSAGE_SWIPED 后 600ms 自动跑一次标注。 | `core/settings.ts`（`storyAuto`）、`ui/SettingsView.vue` |
| 5 | 拓展二：**自动对接 TTS** | 开关「自动对接 TTS」：标注完成后自动对每句调 `synthesize()`（低优先级，跳过没绑音色的）。 | `storyAutoTts`、`core/story.ts` |
| 6 | 通道可选 | 「走哪条 API」下拉：柏宝绘副 API（默认，便宜）/ 酒馆主 API（`channel: 'main'`）。 | `storyChannel` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 289.3 KiB，build `22b3986878a0e648`）。
### 2026-12-12 · 照小手机补齐：真实提示词块 / 提前生成与预读 / 三家引擎 / 长按左滑（v0.2.18）

> 用户要求：**自己去看小手机源码，照抄，全做完再说**。

| # | 做了什么 | 照哪抄 | 落地 |
|---|---|---|---|
| 1 | 出厂提示词换成**小手机原文** | `core/protocol.js` 的 `CONTRACT_PROMPT`（9 条硬性规则，含"中文台词整句写两遍""换说话者另起一组""心里核对不写出"）、`KEEP_REPLY`、`DEFAULT_PROMPT`、`FREE_PROMPT` + `FREE_CONTRACT_PROMPT`（自由正文模式只放后者）。占位符换成 `{{台词格式}}` / `{{朗读规则}}`。 | `core/prompts.ts` |
| 2 | **提前生成 + 预读下一句**（§7-F5/F6） | 照 `player.js` 的 `prepare`（顺序执行、跳过没音色的、打断即停）与 `makeAhead`（播放中预读下一句）：`prefetchLines()` 顺序合成、优先级 5、`voiceStatus` 不 ready 就跳过；装饰楼层后自动跑一遍，播放某句时预读下一句。开关在设置 → 正文配音。 | `core/story.ts`、`core/settings.ts`（`storyPrefetch`） |
| 3 | **三家引擎**：ElevenLabs / 小米 MiMo / 豆包 | 照 `providers.js` 的对应分支 + `parameters.js` 的参数目录：ElevenLabs（`/v1/text-to-speech/{voice}` + `xi-api-key`、voices / subscription、v3 稳定性取 0/0.5/1）、MiMo（OpenAI 风格 `/chat/completions`、base64 WAV 24k、预置/设计/克隆三种语义）、豆包（`/api/v1/tts`、`Authorization: Bearer;token`、base64、语音指令并进正文、必须过转发）。三家都进引擎页白名单。 | `engines/elevenlabs.ts`、`engines/mimo.ts`、`engines/doubao.ts`、`engines/index.ts`、`ui/Engines.vue` |
| 4 | **手势**（§6.13 的一部分） | 配音页角色行**长按 520ms** = 问一句要不要删（移动超过 12px 取消，避免滑动误触）；音频页列表行**左滑 70px** = 删除这一条。 | `ui/Roles.vue`、`ui/Library.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 281.0 KiB，build `46473c5c8979af38`）。
### 2026-12-12 · 正文声波注入 + 提示词独立一页（v0.2.17）

> 用户要求：这部分复杂，先看小手机源码再抄；**提示词预设单独一个放在切换页里**。

| # | 做了什么 | 照哪抄 / 怎么实现 | 落地 |
|---|---|---|---|
| 1 | **正文声波注入**（§7-D4 / §7-J8） | 照 `index.js` 的 decorate + click(捕获) + MutationObserver 三层：① DOM 主力层盯 `#chat` 里的 `.mes_text`，把文本里的 `<tts>角色\|情绪\|台词</tts>`（自由模式）和 `<tts role= emotion=>`（旧格式）在**文本节点**里换成声波按钮，节点打 `data-vv-done` 指纹不重复处理；② `ctx.messageFormatter.addHook` 支持自定义格式（{译文} 那种）时在渲染阶段替换；③ 都不行就什么都不做。 | `core/story.ts`、`main.ts`（attachStory / 设置变化 refreshStory / dispose detachStory） |
| 2 | **声波五态 + 点击念** | `data-vv-state` = ungenerated / generating / ready / playing / played（未生成虚线、生成中跳动、可播放实心、播放中填充、已播放下划线）；点一下 → `synthesize({role, text, emotion})`（走角色绑定 / 缓存 / 并发）→ 播 → 回写状态；失败把原因写进 `title` 并在控制台留痕。 | `core/story.ts`、`main.css` `.vv-wave[data-vv-state]` |
| 3 | **提示词预设单独一页** | 切换卡新增第 6 页「提示词」（`PageId` 加 `prompts`，也认旧名 `prompt`）。照 `protocol.js: promptPlan` 的分块模型：一块 = 标题 + 正文 + 开关 + **注入位置**（系统提示前 / 聊天中 + 深度）+ 角色；正文里可用 `{{朗读规则}}`、`{{台词格式}}`；「推送」调 `ctx.setExtensionPrompt` 真正塞进提示词；另有**预览**（最终会发出去的样子）、上下移、增删、恢复出厂。 | `core/prompts.ts`、`ui/Prompts.vue`、`state/app.ts`、`ui/pages.ts`、`ui/App.vue` |
| 4 | 设置里加总开关 | 设置 → 正文配音：「在正文里挂声波按钮」开关（**默认关**，免得突然改别人的正文）；开关/格式一变，`onSettingsChange` 立刻重刷正文。 | `core/settings.ts`（`storyVoice`）、`ui/SettingsView.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 267.5 KiB，build `17570e2402d3f09b`）。
### 2026-12-12 · 自动挑音色 / 正文台词与朗读规则 / 长列表分页（v0.2.16）

> 用户定的顺序：**渠道类（ElevenLabs / MiMo / 豆包）放最后**，先做自动挑音色 → 正文层 → 长列表与手势。

| # | 做了什么 | 细节 | 落地 |
|---|---|---|---|
| 1 | **自动挑音色**（§7-E9 的"先池子"那一半） | `core/autoVoice.ts`：从音色库候选池按 **语种 + 名字/标签** 打分（语种 +30 / 命中标签 +12 / 独占给本人 +100），同分随机；**被独占绑定的不进池子**（§6.7.3）。角色编辑页声音行多一个「✦」键 = 自动挑一个，挑中会顺手改引擎和语种。 | `core/autoVoice.ts`、`ui/RoleEditor.vue` |
| 2 | **正文台词**（§7-D1–D6） | `core/protocol.ts`：格式**编译/校验**（四个字段各一次、要有固定文字）、解析（命名捕获组，返回 offset 供原地替换）、**坏标签诊断**（`dialogueProblems`）、渲染**声波按钮** HTML（`renderDialogue` / `replaceDialogue`）、**自由模式**（`<tts>角色\|情绪\|文本</tts>`）与**旧格式**（`<tts role= emotion=>`）兼容。 | `core/protocol.ts` |
| 3 | **朗读规则 8 段 + 模板引擎 + 只发在场角色**（§8.1 / §7-D7–D9） | `core/promptRules.ts`：8 段规则（总则 / fish / s1 / drama / eleven / mini / mimo / doubao）、`fillPrompt`（`{{#x}}` / `{{^x}}` / `{{x}}`）、`ruleIdFor(engine, model)`（Fish 按模型分流）、`rulesFor(speakers)`（**只拼在场角色**，未登记角色只写规则不写名字）。规则单独存 `st-voice:rules:v1`。 | `core/promptRules.ts` |
| 4 | 设置里能改格式和规则 | 新增折叠卡「正文配音」：台词格式（实时校验）+ **试解析**（用当前格式生成一句示例，解析出几句、哪句不对）+ 渲染预览（声波按钮长什么样）+ 8 段规则逐条编辑 + **拼出来的提示词预览**。 | `ui/SettingsView.vue`、`main.css` `.vv-wave/.vv-demo` |
| 5 | **长列表**（§6.14 的部分） | 音频页：搜索**防抖 180ms** + 一次渲染 60 条 + 「显示更多」；音效页一次 40 个音效名；音色库一次 60 条。**没做**：虚拟化与事件委托。 | `ui/Library.vue`、`ui/Sfx.vue`、`ui/Voices.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 253.4 KiB，build `6b3366c1f4255e5d`）。
### 2026-12-12 · 弹窗包含块修复 / 查余额图标化 / 自定义渠道转正 / 音色库补件（v0.2.15）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 查余额三个字删掉，留图标 | 改成图标键（`title="查余额"`，查询中换成时钟图标）。 | `ui/Engines.vue` |
| 2 | 弹窗"还是没变化"，让我查别的代码 | **真因不是尺寸**：`.vv-modal-wrap` 原来是 `position: absolute`，而 `.vv-body` 是 `position: relative` + `overflow-y: auto` —— 弹窗的包含块变成**滚动区的内容盒**，只有内容区那么大（盖不住顶栏），而且往下滚时弹窗会跟着内容跑。改成 `position: fixed`：包含块变成 `.vv-panel`（它有 backdrop-filter），弹窗才真盖住整个面板、也不跟着滚。 | `main.css` `.vv-modal-wrap` |
| 3 | 对照源码补齐缺失功能 | ① **自定义渠道转正**（§6.5）：新增 `core/settings.ts` 的 `CustomChannel`（名字 / 根地址 / 接口格式 openai·fish / 默认模型 / 密钥池）+ `engines/custom.ts`（两种接口形态的 build/decode/validate）+ `syncCustomEngines()` 让注册表跟着设置走；引擎页有「＋ 渠道」新建、渠道自己的字段、删除；角色页的引擎下拉自动出现自定义渠道。② **音色库补件**（§6.7）：按**标签筛选**、**参考音频**上传（存 IDB，暂不参与请求）、**导出/导入音色库 JSON**。③ 引擎列表在配音/音色页改成 computed，新加的渠道不用重开面板就能选到。 | `core/settings.ts`、`engines/custom.ts`、`engines/registry.ts`、`engines/index.ts`、`ui/Engines.vue`、`core/voices.ts`、`ui/Voices.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 241.0 KiB，build `1d6a904f89eef23c`）。
### 2026-12-12 · 卡头挤行修复 / 下拉浮层 / 弹窗放大 / 配音页与导出补齐（v0.2.14）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 引擎卡头右侧图标挤成两行 | `.vv-card-head` 强制 `flex-wrap: nowrap`，标题 `min-width:0` + 省略号，卡头里的按钮/徽章 `flex: none`。 | `main.css` |
| 2 | 主题下拉撑开了框 | 下拉菜单改**浮层**（`position: absolute` + `top: calc(100% + 6px)` + 卡片底色 + 阴影），不再参与排版，卡片高度不变。 | `main.css` `.vv-pick-menu` |
| 3 | 角色弹窗看着没变大 | 再放大：`min(780px, 100% - 20px)` × `min(97%, 1040px)`，遮罩内边距 18 → 10px。 | `main.css` `.vv-modal` |
| 4 | 补齐其他功能，逻辑照小手机 | ① **配音页**：弹窗内左右滑切上/下一个人；顶栏「跳到…」下拉；从**音色库挑音色**（只列这家引擎、独占绑定的不让用）+ **顺手收藏当前音色**。② **音频页**：导出全部改成**打一个 zip**（`core/zip.ts` 手写 store 模式，不引依赖）。③ **音效页**：氛围音**底子循环 + 点缀 8–25 秒随机**的播放调度。 | `ui/RoleEditor.vue`、`ui/Roles.vue`、`core/zip.ts`、`ui/Library.vue`、`ui/Sfx.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 233.0 KiB，build `7983588387823e6b`）。
### 2026-12-12 · 引擎折叠条 / 选择框错位修复 / 配色复刻 / 音色页 / 翻译 / 音效页 / 音频与引擎补件（v0.2.13）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 引擎页参数改成「一个框里的三个折叠条」 | 去掉分段控件，`groups` 变成三条折叠条（常用设置默认展开，其余收起），收起时右侧写「N 项」。 | `ui/Engines.vue`、`main.css` |
| 2 | 主题下拉显示在界面最上方（错位） | **真因**：`SheetSelect` 之前用 `position: fixed` 弹底部卡片，嵌在设置弹层里时，fixed 的包含块是弹层那层整屏遮罩，卡片被算到屏幕别处去了。改成**就地展开**（`.vv-pick-field` + `.vv-pick-menu`，撑开所在行），在哪都不会错位。 | `ui/SheetSelect.vue`、`main.css` |
| 3 | 配色怪，照相册复刻 | 主题色 / 面板 / 线 / 遮罩 / 警示色整套对齐相册：深色 accent `#ff9d7a`、浅色 `#c8613a`；warn 改成相册那套暗红（`#d78074` / `#a23f34`）。 | `main.css` 令牌 |
| 4 | 角色弹窗再大再高再宽；音量滑条头大脚小 | 弹窗 `min(660px) × min(94%, 900px)`；滑条轨道 6px、拖头 14px（头脚比例反过来），光圈收小。 | `main.css` |
| 5 | 更新文档 + 记录长期要求 + 逐条核对 | 新增 **§17 长期要求（口径固定）** 和 **§11.8 进度核对（含缺口标注）**。 | 本文 |
| 6 | 做音色部分，数据全放 IndexedDB | 新表 `voices`（DB v2）：`core/voices.ts` + `ui/Voices.vue`。两分段：**全部音色**（选引擎 / 搜索 / 试听 / 收藏）、**音色库**（按语种分组、搜索、按语种筛、改名 / 备注 / 标签 / 语种 / 独占绑定 / 试听 / 删除）。音色页从「建设中」转正。 | `core/voices.ts`、`core/idb.ts`、`ui/Voices.vue` |
| 7 | 一键翻译用浏览器/公共翻译接口，不用 AI | 新增 `core/translate.ts`（Google gtx 公开端点，走 `request()` 因此有酒馆 `/proxy/` 兜底）；角色编辑页「这句台词」下面一个「译成台词语言」。 | `core/translate.ts`、`ui/RoleEditor.vue` |
| 8 | 音频与引擎、音效、手感一起做 | ① 音频页：**收藏**（点星标，存 `audio.favorite`）+ **只看收藏**筛选 + **导出全部**（按当前筛选逐条下载）。② 引擎页：**测通**（发最小请求，有回应就算通，只有网络层失败才算不通）+ **请求预览**（`<pre>` 显示 url / method / headers / body，密钥打码）。③ 音效页（新表 `sounds`，DB v3）：导入多个音频、按名字归并多版本、随机播一个、分组 / 类型（音效·氛围音）/ 层（底子·点缀）/ 轻重、搜索与筛选、删除。④ 手感：内容区**左右滑动切页**（滑块 / 下拉 / 文本域上的横滑不接管）。 | `ui/Library.vue`、`core/cache.ts`、`ui/Engines.vue`、`ui/Sfx.vue`、`core/sounds.ts`、`ui/App.vue` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 226.7 KiB，build `83837585c25b43e3`）。
### 2026-12-12 · 设置重排 + 角色弹窗化 + 滑块/提示/配色打磨（v0.2.11）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 设置页：主题和下拉框一行；之后语言试听、合成、缓存、样式、数据全部折叠 | 设置改成「一张卡一节」：外观（主题 = 标题 + 下拉同一行，`is-inline` 强制不换行）→ 语言与试听台词 → 合成 → 缓存 → 样式 → 数据，后五张**默认收起**，卡头右侧显示一句摘要（默认 zh · 3 个语种 / 并发 2 · 超时 60s / 上限 200 MB / 已导入 N 字符）。 | `ui/SettingsView.vue`、`ui/Field.vue`（`is-inline`）、`main.css` |
| 2 | 角色弹窗不够丝滑、按键注释太多 | 进场改成「四周留白 + 缩放淡入」（`vv-modal-in`，0.22s）而不是整块糊上去；底部与声音行的按钮全部换成**图标键**（试听 / 选音色 / 删除 / 保存），文字注释只留在 `title` 和 aria 里。 | `ui/RoleEditor.vue`、`main.css` `.vv-modal*` |
| 3 | 拖拽条丑、上下有黑边；要能锁 | 滑块重画：4px 圆头轨道 + 16px 主题色拖头（带光圈和阴影）、显式清掉 border/outline/box-shadow（黑边是宿主/默认样式漏进来的）；新增 `.vv-lock` 小锁，锁上 `disabled` 且显示锁定色，语速/音量各一个。 | `main.css` range + `.vv-lock`、`ui/RoleEditor.vue`、`ui/Icon.vue`（lock/unlock） |
| 4 | 作用域不要默认改，改成一个下拉选择框放一行 | 三颗胶囊换成头部的一个自绘下拉（聊天最窄 / 角色默认 / 全局最广，带副标题），和名字输入、关闭键同一行。 | `ui/RoleEditor.vue` |
| 5 | 别名支持多个吗 | **支持**：`parseAliases()` 用「、」「，」「,」「;」或空格拆，别名框下面会显示「现在是 N 个」。 | `core/settings.ts` |
| 6 | 自定义试听台词支持台词和情绪吗 | **都支持**：勾上「自定义试听台词」后有「这句台词」+「情绪」两个框，情绪跟着这条记录保存（`testEmotion`），试听时一起发给引擎。 | `core/settings.ts`、`api.ts`、`ui/RoleEditor.vue` |
| 7 | 不要全屏，改成设置那种弹窗、高度高一点；顶部别留一大块；小字说明放到名字旁边 | `.vv-full` 全屏页整套换成 `.vv-modal`：宽 `min(560px, 100%)`、高 `min(92%, 820px)`、圆角、居中；头部压成一条（名字输入 + 作用域下拉 + 关闭），名字下面一行小字同时写「聊天档 · 试听：…」；底部原来的说明段删掉。 | `main.css`、`ui/RoleEditor.vue` |
| 8 | 保存要有弹窗提示，且要自己画的漂亮样式 | 轻提示重画：胶囊形玻璃条 + 左边圆图标（成功=勾、错误/警告=叹号、普通=i），带主题色描边；保存 / 删除 / 复制作用域都走它。 | `main.css` `.vv-toast`、`ui/App.vue` |
| 9 | 浅色橙太浅，调深（深橙/深红），日夜一起改 | 主题色拆两套：深色 `#ff8259`（比原来的 #ff9d7a 深一档）、浅色 `#c2410c`（深橙偏红），`--vv-accent/-rgb/-soft/-line` 四个令牌在 `[data-mode='light']` 里整套覆盖。 | `main.css` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 204.3 KiB，build `53322a2312e8f8fa`）。
### 2026-12-12 · 配音页重做（小条 + 行列表 + 全屏编辑页）+ 作用域落地（v0.2.10）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 通用排版规则：标题+下拉框同一行占满整行；标题+输入框可两行；开关强制横排；保存等操作键默认靠右 | CSS 落实：`.vv-set-row > .vv-pick` 改 `flex:1 1 auto`（吃满整行，仍不用 flex-basis，避免 §13 那个"下拉被拉成柱子"的坑）；`.vv-set-row.is-switch` 强制横排、开关贴右；新增 `.vv-chips.is-right`。引擎页的「保存密钥」已挪到右侧。 | `styles/main.css`、`ui/Engines.vue` |
| 2 | 引擎页：渠道/模型的说明小字放下拉下面 | 渠道行 = 「渠道 + 下拉」，下面一行小字写 `官方 · Fish Audio 官方接口，有文档`；模型同理。 | `ui/Engines.vue` |
| 3 | 设置页：默认台词和默认语言一个框、保持折叠；引擎并发/超时/转发单独一个框 | 新增折叠卡「语言与试听台词」（默认语言胶囊 + 按语种的试听台词 + 加语种），合成组（并发 / 超时 / 转发）独立成卡。 | `ui/SettingsView.vue`、`ui/LangChips.vue` |
| 4 | 改归属不是改，是复制一份并调整优先级 | `saveRole()`：编辑页里换了作用域再保存 → **新建一条记录**（原条保留），提示「已复制一份到新的作用域」；同档禁止同名，不同档同名允许。确认语义写进 §12.2。 | `ui/Roles.vue`、`ui/RoleEditor.vue` |
| 5 | 试听放音色旁边；保存键点才保存 | 编辑页顶部和音色行各一个「试听」；底部只留「删除 / 保存」，**一律草稿编辑，点保存才写设置**；「生成并缓存一句」按用户意见删掉。 | `ui/RoleEditor.vue` |
| 6 | 配音页：顶部简化成小条，标题和小字放条下方；点添加出全屏角色设置；点角色进全屏；下面是列表 | `Roles.vue` 重写：小条（角色音色 + 添加）+ 一行小字 → 一人一行的紧凑列表（头像 / 名字别名 / 音色·语种 / 作用域徽章 / 状态 / ▶ 试听 / › 进入）→ 点行或「添加」打开**全屏编辑页** `RoleEditor.vue`（`.vv-full` 盖住整个面板）。 | `ui/Roles.vue`、`ui/RoleEditor.vue`、`main.css` |
| 7 | 角色设置要把文档里每个功能都补上 | 编辑页字段按 §6.6.2 排：名字 / 别名 / 台词语言（胶囊+手输）/ 作用域胶囊 / 引擎 / 模型 / 声音（手填 + 搜 + 试听）/ 语速 / 音量 / 自定义试听台词（开关 + 输入框）/ 试听情绪（只影响试听）→ 底部 删除 / 保存。**没做**：从音色库挑 + 顺手收藏（音色库整页还没做）。 | `ui/RoleEditor.vue` |
| 8 | 作用域数据层 | `RoleBinding`（alias / scope / cardId / chatId / speed / testLine / useTestLine）、`resolveRole()`（聊天 > 角色 > 全局）、`visibleRoles()`、`roleLayers()`；`findRole()` 改走解析；`env.currentCardId()`；语速/音量按角色覆盖到引擎 params（参与缓存签名，所以改语速不会命中旧音频）。**老数据无 scope → 归一成 global，行为不变**。 | `core/settings.ts`、`core/tts.ts`、`core/env.ts`、`api.ts` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 201.1 KiB，build `ea866787089b5697`）。
### 2026-12-12 · 引擎页/角色页手感打磨 + 试听台词挪进设置（v0.2.9）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 渠道下拉太大；下面的下拉高度异常增高 | 两个 bug：① `.vv-set-row > .vv-pick` 用了 `flex: 0 1 260px`，窄屏下 `.vv-set-row` 变竖排，flex-basis 就从"宽度"变成"高度"，下拉被拉成 260px 高的柱子 —— 改成一律用 `width: 200px` + `min-height`。② 渠道从"整张卡里塞一个大下拉"改成普通一行：左边「渠道 / 官方 · 3 个」，右边 200px 的下拉。 | `src/styles/main.css`、`src/ui/Engines.vue` |
| 2 | 密钥、中转默认折叠 | 两段改用折叠条（`.vv-group-head` + `.vv-set-group`），默认全收起；收起时右侧写清状态（「已保存 2 把」/「直连官方」）。折叠条本身也加高了点击区（11px 字号、11/8 padding）。 | `src/ui/Engines.vue`、`main.css` `.vv-group-head` |
| 3 | 开关要一行、在最右侧，不要上下结构 | `Field.vue` 给布尔字段加 `is-switch`：`.vv-set-row.is-switch` 强制 `flex-direction: row`（窄屏的竖排规则也让路），开关 `margin-left: auto` 贴最右。所有开关统一走这一行。 | `src/ui/Field.vue`、`main.css` |
| 4 | 反引号包住的文字样式不好看 | 原来是浏览器默认样子。`.vv-root code` 改成安静的浅底小块：mono 11px、`rgba(ink,.07)` 底、5px 圆角、无边框。 | `main.css` `.vv-root code` |
| 5 | 试听台词挪到设置页做成折叠条 | 新增 `general.testLines`（按语种各一句，出厂 zh / en / ja）；设置页多一张「试听台词」折叠卡（默认收起），每行一个语种 + 台词 + 删除，底部可加语种。角色页那句写死的台词删掉。 | `core/settings.ts`、`ui/SettingsView.vue` |
| 6 | 角色页整体打磨 | ① 角色卡**默认折叠**（准则 §6.6.1），点卡头展开，副标题显示音色；试听留在卡头，删除 / 生成一句挪进展开区底部。② 「加角色」收成一行：名字输入 + 添加 + 当前。③ 试听用 `testLineFor(role.language)`：**先找完全一致的（en-US）→ 再找主语言（en）→ 回落 zh → 再回落第一条非空**。 | `ui/Roles.vue`、`core/settings.ts` 的 `testLineFor()` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 191.7 KiB，build `ef4d0f9f54c00db0`）。

### 2026-12-12 · 引擎页改并列渠道 + 设置瘦身 + 自绘下拉（v0.2.8）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 官方和自定义渠道并列；MiniMax 和自定义同一层级，都留壳子占位置；各个渠道做成下拉选择框，不要一页上折叠条；好看简洁优雅 | 引擎页重写：① **渠道**一张卡，里面是一个自绘下拉（`SheetSelect`），列表 = 官方（`listEngines()` 里全部引擎，只有 `VISIBLE = {fish}` 有真界面）+ 自定义（`SHELLS`）。MiniMax 因为已经注册，自动出现在下拉里当**壳子**（徽章「建设中」），点进去只有一句说明，没有任何控件——"加一家引擎 = 写一个文件 + 注册一行"这条不变。② 连接配置（模型 / 密钥池 / 中转 / 中转格式）原样保留，模型和接口格式换成自绘下拉。③ **参数分组改成顶部一排分段（`.vv-seg`）**，一次只显示一组，不再是一页上叠三层折叠条。 | `src/ui/Engines.vue`（重写）、`src/ui/SheetSelect.vue`、`src/styles/main.css` 的 `.vv-seg` |
| 2 | 把第 2 件做了（设置弹层瘦身 §6.11） | 删掉**主题色 / 圆角 / 密度 / 自定义 CSS 输入框**四样（连带 `GeneralSettings` 的 `accent/radius/density`、`theme.ts` 里写 `--vv-accent`/`--vv-radius-*`/`data-density` 的代码、`App.vue` 的 `data-density` 绑定）。**默认语言**改成胶囊（中文 / English / 日本語 / 粤语 / 한국어）+ 下方自由输入框。换外观只剩一条路：**导入 `.css` 文件**（`customCss` 字段保留，注入逻辑不变），加「清除已导入的样式」。 | `src/ui/SettingsView.vue`、`src/core/settings.ts`、`src/state/theme.ts`、`src/ui/App.vue` |
| 3 | 把第 3 件做了（底部选择器 §6.3） | 新写 `SheetSelect.vue`：行内一个长得像输入框的按钮，点开从**面板底部弹出选择卡**（一条一行、当前项打勾 / 主题色高亮、可选副标题和小徽章），点卡外或 Esc 关闭。替掉了**所有**原生 `<select>`：`Field.vue`（所有引擎参数和设置项）、`Engines.vue`（模型 / 中转格式）、`Roles.vue`（引擎 / 模型）、`Library.vue`（按引擎筛选）。Esc 的层级：`app.picker` 计数，选择卡开着时 App 的 Esc 先让路，由选择卡自己关，不会一下把面板关掉。 | `src/ui/SheetSelect.vue`、`src/ui/pick.ts`、`src/ui/Field.vue`、`src/state/app.ts` |

构建：`npx vue-tsc --noEmit` 0 error；`npm run build` 通过（bundle 186.7 KiB，build `b3295222f05abb50`）。

### 2026-12-12 · 面纱改成「整屏」（v0.2.7）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 面纱要**整屏**，整个屏幕，不是仅顶栏 | ① 尺寸：`.vv-menu` / `.vv-sheet-wrap` 不再用 `inset: 0`（那吃的是 layout viewport，手机上可能比可见区高或带偏移），改成 `left/right: 0` + `top: var(--vv-vt)` + `height: var(--vv-vh)`——和面板同一套宿主可见区尺寸，保证从左上角到右下角严丝合缝。② 浓淡：之前把面纱压到 4% / 3%，几乎透明，只在有文字的地方（顶栏）看得出糊，看起来就像"只有顶栏被盖住"；现在改成**整屏均匀压暗 + 模糊**（深 `6,6,10/0.16`、浅 `74,56,42/0.08`，模糊 16px），整块屏幕一起变，不存在"只在顶栏留一道"的读法。③ 删掉不再需要的 `--vv-veil-solid`（触屏现在也只是把半径收到 12px，颜色同一套）。 | `src/styles/main.css` `.vv-menu`、`.vv-sheet-wrap`、`@media (pointer: coarse)`、`--vv-veil` / `--vv-veil-blur` |

### 2026-12-12 · 光晕改柔和（深浅都有）+ 面纱去掉压黑、只留全屏模糊（v0.2.6）

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 光晕「很生硬、颜色太深」；夜间没有这层渐变 | ① 形状：`nth-child(1)` 从「440×480 的一个圆斑 + 实色→transparent 两段渐变」改成 **核心光 + 长尾两层**（同一色相，长尾面积大、浓度只有核心一半），中间补两级过渡色，再叠 `--vv-glow-blur`（130px，比环境光斑的 90px 更大）——边缘不再露硬圈。② 深浅两套数值：深色 `255,168,130 / 0.4`（以前 0.16，几乎看不见，这就是「夜间没有」的真因），浅色 `255,214,190 / 0.85`（以前 `255,148,100 / 0.65`，那个色在奶油底上就是一块脏橙）。浅色这次**不靠加浓度，靠换更淡的暖色 + 面积**，所以是「提亮一层暖」而不是「盖一层橙」。③ 顺手把另外两个光斑（右上偏冷、底部偏暖）也补了中间过渡色。 | `src/styles/main.css` `.vv-ambient i:nth-child(1..3)`、`--vv-glow-rgb/a/blur` |
| 2 | 打开切换卡时顶栏有一层阴影遮罩，很丑；要么去掉要么全屏模糊 | 面纱从「黑 10% + 模糊」再降到**几乎不压黑**：`--vv-veil` 深色 `6,6,10 / 0.04`、浅色 `74,56,42 / 0.03`，模糊提到 16px（`saturate` 1.08）。现在顶栏只会被糊开、不会被压暗，那层「阴影」的来源（黑色半透明）彻底没了。**触屏也照样给全屏模糊**（手机是主场，用户点名要这个效果）：半径收小到 12px，另用 `--vv-veil-solid`（深 0.15 / 浅 0.1）保证小屏上卡片和底分得开。 | `src/styles/main.css` `.vv-menu`、`.vv-sheet-wrap`、`@media (pointer: coarse)`、`--vv-veil*` |

截图核过：桌面 1280×880、手机 430×900（`mobile:true` + 触屏模拟，`pointer:coarse` 生效），深浅各一套，面板/切换卡都开过。取样点也核过：深色左上角比底色亮 +21/+10/+5（旧版 +3/−2/−4，等于没有）；浅色是 +12/+3/−2 的暖提亮（旧版 +11/−12/−21，是压了绿蓝的脏橙）。

### 2026-12-12 · 日间光晕补齐 + 遮罩改成毛玻璃面纱

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 深色下左上角有一层往下淡的光晕，浅色下没有 | 那层光是 `.vv-ambient` 的第一个光斑。浅色下它被两条规则一起废掉：`[data-mode='light'] .vv-ambient { opacity: 0.5 }` 砍一半，剩下 0.34×0.5 的橙在奶油底上等于没有。改法：光斑浓度抽成 `--vv-glow-rgb` / `--vv-glow-a` 两个令牌，深色 `0.16`（约等于原来的 0.45×0.34，看起来不变）、浅色 `0.65` 且颜色更暖（`255,148,100`）；去掉浅色那条整体压暗。位置只微调（440×480，从 `-140/-190` 起），保证深色看起来还是原来那层光。 | `src/styles/main.css` `.vv-ambient i:nth-child(1)`、`.vv-root` / `[data-mode='light']` 的 `--vv-glow-*` |
| 2 | 打开切换卡时顶栏有一层阴影遮罩，很丑；要么去掉，要么改成全屏模糊 | 原因是 `.vv-menu` 自己画了一整块 `rgba(0,0,0,0.18)`。改成「只模糊、不压黑」：新增 `--vv-veil` / `--vv-veil-blur`，切换卡用 `var(--vv-veil)`（深色 6,6,10/0.1、浅色 74,56,42/0.1）+ `blur(10px)`。顺手把设置/用量弹层的 `rgba(0,0,0,0.22)` 也换成同一层面纱——两个遮罩长得一样，不然一个毛玻璃一个灰布。触屏照旧关掉 `backdrop-filter`（性能），只留极淡的面纱。 | `src/styles/main.css` `.vv-menu`、`.vv-sheet-wrap`、`@media (pointer:coarse)` |

构建：`npm run typecheck` 通过；`npm run build` 通过（build `a2c43a9ee12d598f`，180.4 KiB）。
截图核过：桌面 1280×880 与手机 430×900，深浅各一套，切换卡/弹层都开过一次。

### 2026-12-12 · UI 细调三处

| # | 用户说的 | 改了什么 | 落地 |
|---|---|---|---|
| 1 | 顶部栏有阴影遮罩 | 删掉 `.vv-head` 的 `z-index: 6` 和那层渐变背景；顺手删掉 `@media (pointer:coarse)` 里配套的 `background: var(--vv-bar-bg)` 覆盖。顶栏现在只留一条 1px 底线，内容滚到顶不会被一层渐变压住。 | `src/styles/main.css` `.vv-head` |
| 2 | 切换卡要能点框外关闭，删掉标题和关闭按钮 | 删掉 `PageMenu.vue` 里的 `<header class="vv-menu-head">`（原来有「voice」标题和一个 ×）。点框外关闭**本来就有**（`@click.self="app.menuOpen = false"`），只是标题一直在。删掉后把卡片的 `padding` 从 `10px` 收到 `6px`。 | `src/ui/PageMenu.vue`、`src/styles/main.css` `.vv-menu-card` |
| 3 | 账本和设置页点了打不开 | **真因**：`main.ts` 里挂面板的容器是 `pointer-events: none`（为了让没打开面板时不挡酒馆），而 `.vv-menu` 和 `.vv-sheet-wrap` 是 `fixed` 定位的全屏层，**但没有显式 `pointer-events: auto`**——`vv-scrim` / `vv-panel` / `vv-toast` 都有，就这两个漏了，所以点击穿过去打到宿主页面上，看起来就是「点了没反应」。给这两个补 `pointer-events: auto`。 | `src/styles/main.css` `.vv-menu`、`.vv-sheet-wrap` |

构建：`npm run typecheck` 通过；`npm run build` 通过（build `912698bd3f5f2265`，179.9 KiB）。

---

## 1. 工作区（三个仓库的关系）

工作区：`D:\自制酒馆助手脚本`。三个仓库都是本人维护（GitHub `cone97218-alt`，同一个 git 身份），没有「第三方不能改」的限制。

```
D:\自制酒馆助手脚本\
├── voice\                  ← 本工程：语音端（酒馆助手全局脚本）        ← 你在这里
├── ST-BaiBai-Image\        ← 柏宝绘：酒馆「拓展」，出图与数据生产方（v0.6.10）
├── ST-BaiBai-Album\        ← 相册：酒馆助手「全局脚本」，展示与创作层（v0.15.41+）
├── _refs\                  ← 参考资料本地副本（小手机源码 ST-iPhonie 等）
├── reference-wipe-glass.js ← 毛玻璃擦拭的参考实现
├── 分镜版式库-7种.txt / 提示词-*.md / 漫画提示词-*.md / 画卷漫画格式-v1.md
└── voice-*.png             ← 留声视觉迭代过程的截图留档
```

### 1.1 两个邻居项目负责什么

**ST-BaiBai-Image（柏宝绘）**

- 形态：SillyTavern **第三方拓展**（`manifest.json` → `dist/index.js`）
- 版本 **0.6.10**（HEAD `d5b6a0f`），约 2.5 万行 TS + Vue
- 职责：出图（NAI / ComfyUI 双后端）、角色库与 tag 拼装、图库、漫画楼层、文字预设、留声用的文稿与背景生成
- 对外：`globalThis.STBaiBaiImage`，`apiVersion` 固定 **1**，接口细节只看 `ST-BaiBai-Image/PUBLIC_API.md`
- 构建：`pnpm build`；有 vitest（`pnpm test`）

**ST-BaiBai-Album（相册）**

- 形态：酒馆助手**全局脚本**，通过 `loader/album-loader.json` 导入，约 2.1 万行 TS + Vue，单文件产物
- 版本 **0.15.41** 起（build `10dfca4c4570c4c8`），留声切到 voice 是 **0.15.54**
- 三个页签：**相册**（按 `柏宝绘_<角色>` 分组浏览，三套版式 × 独立昼夜配色）、**画卷**（系列→作品→话→页，配方=预设+画师串，固定 704×1408）、**留声**（文字预设写稿 → 配音 → 柏宝绘出 2–3 张背景 → 擦拭/雾面水珠/果冻摇）
- 对外：`window.STBaiBaiAlbum`（`apiVersion` 1）
- 构建：`node scripts/build.mjs` → `dist/st-baibai-album.js` + `dist/version.json` + 回写 loader；校验 `pnpm typecheck`
- **voice 的 UI 语言就是照它抄的**（`--vv-*` 令牌、相册式切换卡、自绘控件）

### 1.2 数据契约（相册不复制数据）

| 数据 | 来源 | 时机 |
|---|---|---|
| 角色目录 / 文件 | `/api/images/folders`、`/api/images/list` | 打开相册，每角色 1 次 |
| 当前聊天的提示词/种子/楼层 | `message.extra.bbiImage` | 打开相册，零请求 |
| 其它图的提示词/种子/时间/配方 | `/user/files/bbi_*.json` 侧写 | 滚到可见 / 打开大图时按需读 |
| 图片本身 | `/user/images/...` 原图地址 | `<img>` 直接用，共享浏览器缓存 |

相册本地只存两样：**设置** + **收藏**。刻意不建全库索引（原因见 `ST-BaiBai-Album/DESIGN.md`）。
副作用：没有全局时间轴、搜索只能匹配到「已加载过提示词」的图。

**voice 的契约**：相册/正文配音/第三方**只调 `window.STVoice`**，自己不碰网络和缓存；voice 不读相册的内部状态。

### 1.3 版本门槛（相册对柏宝绘的依赖，留档）

| 能力 | 需要柏宝绘 |
|---|---|
| 相册基本浏览 | 任意版本都能看（旧版只是缺画卷/留声） |
| 画卷（`generateFromRecipe`） | 0.4.0+ |
| 重画 / 版本（`regeneratePage`） | 0.4.1+ |
| 画卷固定 704×1408（`width`/`height`） | 0.4.2+ |
| 逐页生成与续画（`onPlan`/`onPage`/`plan`） | 0.4.3+ |
| 漫画楼层外部读取（`listComicFloors`） | 0.5.9+ |
| 留声（`listTextPresets`/`generateText`/文字预设编辑） | **0.6.7+** |
| 背景按场景分段（文稿 `scene`） | 0.6.10 |

**voice 对相册的门槛**：相册 ≥ 0.15.54 才会优先找 `window.STVoice`（找不到退回小手机）。

### 1.4 环境

- 工具链：node v22.23.4、pnpm 12.21.0；voice 用的是 `npm`（`package-lock.json` 在，`node_modules` 已装）
- 本机酒馆（TauriTavern）：`C:\Users\dday9\AppData\Roaming\com.tauritavern.client`
  - 已装扩展：`JS-Slash-Runner`、`ST-BaiBai-Image`、`ST-BaiBai-Book`、`ST-iPhonie`、`ST-Prompt-Template`、`zhiku-tavern-helper` 等
- 柏宝绘（拓展）改完：`pnpm build` → 覆盖 `...\data\extensions\third-party\ST-BaiBai-Image\` → 酒馆里重载扩展
- 小手机（ST-iPhonie）：留声原来的配音来源，需要 v0.9.76+（`window.stIphonie` apiVersion 4）。**voice 已经是它的替代品**，小手机只作退路和「抄什么」的来源
- 小手机补丁 `D:\补丁\stiphonie-patch` 与本工作区**无关**，别混进来

### 1.5 邻居文档地图

| 想知道什么 | 看哪 |
|---|---|
| 柏宝绘对外接口（唯一权威） | `ST-BaiBai-Image/PUBLIC_API.md` |
| 柏宝绘内部实现细节 | `ST-BaiBai-Image/architecture.md` |
| 相册功能全貌 + 已知限制 | `ST-BaiBai-Album/README.md` |
| 相册为什么这么设计 | `ST-BaiBai-Album/DESIGN.md` |
| 留声的计划与未完成项 | `ST-BaiBai-Album/docs/voice-tab-plan.md` |
| 画卷对白格式契约 | `ST-BaiBai-Album/docs/dialogue-format.md` |
| TTS 早期调研（历史稿） | `ST-BaiBai-Album/docs/tts-plan.md` |
| 皮肤扩展 | `ST-BaiBai-Album/SKINS.md` |
| **voice 的一切** | **本文（`voice/WORK.md`）** |

---

## 2. voice 是什么

独立的**语音端**：一个酒馆助手全局脚本，内置多家 TTS 引擎、角色音色绑定、音频缓存、用量账本、密钥池与并发调度。
相册的「留声」、以后的正文配音、任何第三方脚本都通过 `window.STVoice` 调它，自己不碰网络和缓存。

### 2.1 为什么单开一个脚本（不并进相册）

1. **消费者不止一个**：留声要用，正文配音也要用（往酒馆正文注入声波按钮、走 `messageFormatter.addHook`、读写楼层 `extra`）。正文配音是「挂在宿主 DOM 上」的活，和相册那种「自己开全屏面板」不是一类。
2. **引擎层会被反复改**（加渠道、改参数、修某家的 400）。独立脚本能单独热更新，改坏了不连带相册。
3. **相册已经够重**（`VoiceView.vue` 2729 行），再塞引擎适配器 / 密钥池 / 钱包 / 音效库，维护成本失控。
4. **对外接口有现成模板**：小手机证明了 `voiceStatus` / `synthesize` 两个方法就够第三方用。

### 2.2 分层（照小手机的分法，它是干净的）

```
┌ 外壳层（UI）      引擎页 / 配音页 / 音色页 / 音效页 / 试听 / 正文声波
├ 编排层           谁在什么条件下要一段音频（正文配音、留声、电话、整篇朗读）
├ 生成层           队列 · 缓存 · 切分重试 · 错误映射 · 预取
├ 适配层           每家引擎：参数目录 → 请求体 → 解码 → 情绪写法
└ 基础层           密钥池 · 中转 · 账本 · 余额 · 存储
```

相册留声**只碰最上面两层**。voice 现在把生成层 / 适配层 / 基础层都做了；编排层（正文配音）还没做。

### 2.3 命名约定（2026-12-12 定，以后照这个来）

文件夹、仓库、脚本文件、接口、存储名一律只叫 **voice**，**不带任何产品前缀**：

| 东西 | 名字 |
|---|---|
| 仓库 | `cone97218-alt/voice`（公开——加载器的几个镜像源都要求仓库公开） |
| 脚本产物 | `dist/st-voice.js` |
| 对外接口 | `window.STVoice` / `window.STVoiceLoader` |
| 设置 | `localStorage['st-voice:settings:v1']` |
| 界面状态 | `localStorage['st-voice:ui:v1']`（记住当前页） |
| 数据库 | IndexedDB `st-voice`（表 `audio` / `ledger`） |

> 历史包袱：`TTS复刻清单.md` 里写的 `window.STBaiBaiVoice` 是旧名，**已经改成 `window.STVoice`**，别再照旧名写。

---

## 3. 工程结构

### 3.1 顶层

```
voice/
├─ package.json            名称 st-voice；脚本 dev / build / typecheck
├─ vite.config.ts          IIFE 单文件库构建（name = STVoice）
├─ tsconfig.json           strict；@/* → src/*
├─ scripts/build.mjs       构建：vite → CSS 内联 → 计算 buildHash → 写 dist/version.json 和 loader/voice-loader.json
├─ loader/loader.js        酒馆助手里装的「远程加载器」（本地缓存启动 + 多镜像校验热更新）
├─ loader/voice-loader.json 构建生成，直接导入酒馆助手即可
├─ dev/loader-test.html    本地跑生产路径（真加载器 + 假酒馆），见 §15
├─ dist/                   构建产物（**要提交**，见 §3.6）
└─ src/                    见 §3.2
```

### 3.2 src 目录

```
src/
├─ main.ts              入口：挂载、暴露 window.STVoice、扩展菜单入口、热更新时的实例清理
├─ api.ts               对外接口的唯一来源（VoiceApi）
├─ core/                ★ 与界面无关的能力，任何一层都可以 import
│  ├─ build.ts          构建期常量（版本、build hash）
│  ├─ env.ts            宿主环境（酒馆跑在 window.parent）；currentChatId() / currentCharacterName() / notify()
│  ├─ settings.ts       设置的唯一真相（localStorage）；出厂配置登记
│  ├─ keys.ts           密钥清洗 / 校验 / 打码
│  ├─ http.ts           请求：超时 + 取消 + 酒馆 /proxy/ 兜底 + 状态码人话
│  ├─ audio.ts          字节 → 可播 Blob（PCM 封 WAV、G711、hex/base64）
│  ├─ hash.ts           缓存 key 的计算（什么参与、什么不参与）
│  ├─ voiceFx.ts        心声 / 电话的生成阶段处理（放慢 + 压低 / 窄带），情绪前缀在这里剥掉
│  ├─ idb.ts            极小 IndexedDB 封装（两张表：audio / ledger）
│  ├─ cache.ts          音频缓存（LRU，上限来自设置）
│  ├─ ledger.ts         用量账本（按天 + 引擎 + 设备）
│  ├─ queue.ts          ★ 并发调度器：按引擎限流、同 key 合并、优先级、取消
│  └─ tts.ts            ★ 合成流水线：角色 → 引擎 → 缓存 → 排队 → 密钥轮换 → 解码 → 记账
├─ engines/             ★ 每家语音服务一个文件
│  ├─ types.ts          EngineDef 契约（groups 声明式控件 / build / decode / voices / balance / validate）
│  ├─ registry.ts       注册表（注册时顺带登记出厂配置）
│  ├─ fish.ts           Fish Audio
│  ├─ minimax.ts        MiniMax（hex 解码 / 情绪枚举 / 声音效果器）
│  └─ index.ts          内置引擎在这里注册
├─ state/               界面状态
│  ├─ app.ts            打开 / 当前页 / 切换卡 / 弹层 / 轻提示 / 播放器（单音轨）；记住当前页
│  ├─ useSettings.ts    设置的响应式镜像
│  └─ theme.ts          皮肤旋钮 → CSS 变量；customCss 注入（待删，见 §6.11）
├─ ui/                  Vue 组件
│  ├─ App.vue           外壳：顶栏（小图标切换卡 + 大标题 + 右侧图标）+ 内容区 + 弹层 + toast
│  ├─ pages.ts          切换卡里的五个页面（顺序、图标、副标题、是否「建设中」）
│  ├─ PageMenu.vue      点顶栏小图标弹出的居中切换卡（照相册的 ViewMenu）
│  ├─ Placeholder.vue   还没做的页面占位（音色 / 音效）
│  ├─ Engines.vue       引擎页（卡片由 EngineDef.groups 自动生成）
│  ├─ Roles.vue         配音页（挂的还是旧「角色页」的形态，见 §6.6）
│  ├─ Library.vue       音频页：缓存历史（收藏 / 批量导出还没做）
│  ├─ Usage.vue         用量弹层：累计 + 按天按引擎
│  ├─ SettingsView.vue  设置弹层的内容（还是旧的那一套）
│  ├─ Field.vue         通用字段控件（所有表单一格都是它）
│  ├─ Icon.vue          内联 SVG 图标集
│  └─ format.ts         字节/时间/摘要格式化
└─ styles/main.css      设计令牌与全部样式（--vv-*）
```

**最该先读的五个文件**：`core/tts.ts`、`core/queue.ts`、`engines/types.ts`、`core/settings.ts`、`api.ts`。

### 3.3 各模块一句话

| 文件 | 职责 |
|---|---|
| `core/tts.ts` | `synthesize` / `audition` / `voiceStatus` / `cancel`；角色解析、缓存 key、排队、密钥轮换、解码、记账串成一条线 |
| `core/queue.ts` | 按引擎的并发上限（设置里 1–8）、同 key 合并（inflight 覆盖「排队中 + 运行中」）、优先级、取消 |
| `core/settings.ts` | `Settings` / `RoleRoute` / `Connection` 类型；`getSettings` / `updateSettings` / `onSettingsChange`；引擎注册时登记出厂连接配置 |
| `engines/types.ts` | `EngineDef<C>`：`id / name / models / groups / build / decode / voices / balance / validate / defaults` |
| `engines/registry.ts` | `registerEngine` / `listEngines` / `getEngine`；注册时把 `defaults()` 合进设置的 `connections` |
| `core/http.ts` | `request()`：超时、`AbortSignal`、直连失败退 `/proxy/`（可关）、401/402/403/429 抛成可识别错误、错误体里给密钥打码 |
| `core/audio.ts` | `toBlob()`：mp3/wav/opus 原样、裸 PCM 封 44 字节 WAV、hex → bytes |
| `core/hash.ts` | `cacheKeyOf()`：引擎/模型/音色/情绪/文本/格式/采样率/params 参与；密钥、中转、groupId 不参与 |
| `core/cache.ts` | IndexedDB 存 Blob + 元数据；上限来自 `general.cacheLimitMB`；按最旧淘汰 |
| `core/ledger.ts` | 文档 id = `ledger:日期:引擎:设备`，读时相加；只在新生成时记 |
| `core/env.ts` | `hostWindow()`（酒馆在 `window.parent`）、`currentChatId()`、`currentCharacterName()`、`notify()`（宿主 toastr） |
| `state/app.ts` | `app.open / page / menuOpen / sheet / toast / player`；`rememberUi()` / `restoreUi()`；`playBlob` / `stopAudio`（单音轨，新的打断旧的） |

### 3.4 对外接口 `window.STVoice`（`src/api.ts`）

**只在 `src/api.ts` 的 `VoiceApi` 里加方法，只增不改名。** 内部模块随时可以重排。

| 方法 | 说明 |
|---|---|
| `apiVersion` / `version` / `build` | 现在是 `apiVersion: 1`（**没有版本协商**，见 §7-I1） |
| `open({tab})` / `close()` / `toggle()` / `isOpen()` | 打开面板；`tab` 认新页签名 `dub / voices / sfx / audio / engines`，也认旧名 `roles / library / settings / usage` |
| `synthesize({role, text, emotion, engine?, voice?, signal?})` | 走角色绑定、缓存、排队、密钥轮换、记账；返回 `{blob, role, engine, fromCache}` |
| `audition(opts)` | 试听：不落缓存、不记账、不排队 |
| `voiceStatus(role)` | 同步、不发请求；`{ready, missing, role, engine}`，`missing` 是 5 种人话原因 |
| `cancel(key)` | 取消排队中/生成中的一条 |
| `play(blob, id?)` / `stop()` | 单音轨播放（新的打断旧的） |
| `roles()` / `setRole(r)` / `removeRole(name)` | **按 name 匹配**（这是 §6.6 要改的地方） |
| `engines.list() / get(id) / register(def)` | 第三方可以注册自己的引擎，引擎页自动出现卡片 |
| `settings.get() / update(patch) / onChange(fn) / exportJson() / importJson(text)` | 设置读写与导入导出 |
| `cache.stats() / list() / clear()` | 音频缓存 |
| `ledger.days() / total()` | 用量账本 |
| `on(event, fn)` | `ready / synthesize / settings / open / close` |
| `diag()` | 版本、引擎、角色数、密钥数、队列、缓存、视口信息（手机开不了控制台时把它发出来） |
| `dispose()` | 停播 + 清监听（热更新时用） |

### 3.5 引擎契约 `EngineDef<C>`（`engines/types.ts`）

```ts
interface EngineDef<C = any> {
  id: string;                       // 'fish' / 'minimax'
  name: string;                     // 显示名
  models: { id: string; label: string }[];
  groups: ParamGroup[];             // 声明式参数控件 → 界面自动生成，不用写 UI
  defaults?: () => Partial<C>;      // 控件管不到的连接字段（relay 之类）
  build(conn: C, req: SynthRequest, key: string): HttpRequest;   // 必须
  decode(res: Response, conn: C): Promise<Blob | ArrayBuffer | string>; // 必须
  voices?(conn: C, key: string, search?: string): Promise<VoiceInfo[]>;
  balance?(conn: C, key: string): Promise<BalanceInfo>;
  validate?(conn: C): string | null;  // 返回 null = 通过，否则是人话原因
  decorate?(...): ...;
}
```

**约定**：连接配置里只有 `keys / current / model`（以及引擎自己的 `relay` 之类）是平级字段，
**所有「影响声音的参数」都放在 `params` 下**，而且每一个都必须对应 `groups` 里声明的一个控件——
这样缓存签名统一取 `params` 整块，不会漏字段。

### 3.6 构建与发布

```bash
npm install
npm run typecheck     # vue-tsc --noEmit
npm run build         # → dist/st-voice.js + dist/version.json + loader/voice-loader.json
```

装进酒馆：把 `loader/voice-loader.json` 导入酒馆助手（它会从 GitHub 拉 bundle 并热更新）。

**发布的完整动作**（顺序别乱）：

1. 改 `package.json` 的 `version`（2026-12-13 起为 `0.3.9`）
2. `npm run build`
3. 把 `src/` **和** `dist/`、`loader/voice-loader.json` **一起** commit + push
4. 加载器按 `version.json` 的版本号和 `buildHash` 决定要不要更新——**只推源码不推 dist 等于没发布**

`.gitignore` 里 `dist/*.css` 被忽略（CSS 已经内联进 js），其余 `dist/` 要提交。
换仓库只需要改 `loader/loader.js` 里的 `OWNER / REPO / BRANCH` 三行。

**注意**：`TTS复刻清单*.md` 和 `01-准备工作.md` 在仓库外（工作区根目录），改了也推不上去。**现在都并进本文了，本文在仓库里**。

---

## 4. 数据长什么样

全部存在 `localStorage['st-voice:settings:v1']`（跟着酒馆账号走），音频和账本在 IndexedDB `st-voice`（体积差三个数量级，不能放一起）。

```jsonc
{
  "version": 1,
  "general": {
    "theme": "system",          // system | light | dark
    "accent": "#ff9d7a",        // ⚠ 要删（§6.11）
    "radius": 26,               // ⚠ 要删
    "density": "comfy",         // ⚠ 要删
    "defaultLanguage": "zh",
    "concurrency": 2,           // 每个引擎同时最多几个请求（1–8）
    "timeoutMs": 60000,         // 5s–180s
    "proxyFallback": true,      // 直连被 CORS 挡时退回酒馆 /proxy/
    "cacheEnabled": true,
    "cacheLimitMB": 200,        // 0–4096
    "customCss": ""             // ⚠ 要删，改成导入主题包
  },
  "connections": {
    "fish": {
      "keys": ["…"], "current": 0, "model": "s2.1-pro",
      "relay": "", "relayApi": "fish",     // relayApi: fish | openai
      "params": { "speed": 1, "volume": 0, "format": "mp3", "sampleRate": 44100, "…": "…" }
    }
  },
  "roles": [
    { "id": "role_x", "name": "柏宝", "engine": "fish", "model": "", "voice": "<音色 id>",
      "language": "zh", "volume": 1 }
  ]
}
```

`roles` 就是 `RoleRoute`：`id / name / engine / model / voice / language / volume`。
**没有 `scope / cardId / chatId / alias / speed`**——这些是 §6.6 要加的三级作用域与字段。

**归一是宽容的**（`normalize()`）：缺字段补默认、多余字段保留（第三方写进来的不能被吃掉）；
新引擎注册后设置会标「过期」，下次 `getSettings()` 重新归一，把新引擎的默认 `params` 补上
（不做这步的后果很具体：老用户进去看到空 params，校验直接报「语速要在 0.5–2 之间」）。

---

## 5. 请求是怎么走完的

```
synthesize({ role, text, emotion })
  → findRole()                      没有角色就直接给 engine + voice
  → voiceEffect()                   认出「心声·」「电话·」，剥掉前缀（effect 参与缓存 key，情绪保持干净）
  → engine.build(conn, req, key)    引擎只负责「拼出要发的请求」
  → cacheKeyOf()                    引擎/模型/音色/情绪/effect/文本/格式/采样率/params 参与；密钥、中转、groupId 不参与
  → cacheGet()                      命中直接返回（不记账）
  → queue.submit()                  同 key 合并；按引擎限流；优先级高的先走
      ↳ 逐个密钥发请求               401/402/403/429 换下一个密钥（被拒 10 分钟）；5xx / 网络错误不换
      ↳ engine.decode()             特殊返回格式在这里解（MiniMax 的 hex、错误藏在 200 里）
      ↳ toBlob()                    PCM 封 WAV、G711 解码
      ↳ applyVoiceEffect()          心声放慢 + 低通 + 降增益 + 静音垫 / 电话窄带 + 中频 + 轻微破音
  → ledgerVoice() + cachePut()      只在新生成时记账
```

- 试听 `audition()` 是同一条路的精简版：**不排队、不落缓存、不记账**。
- `voiceStatus()` 只读设置、不发请求，所以可以同步调用。
- 单次上限 **20000 字**（`tts.ts` 里直接拒绝，不自动切分——切分见 §7-A14）。
- 并发在 `queue` 里按引擎算，接口层没有额外的 16 并发上限（§7-I3 的差异）。

### 5.1 标注请求（v0.4.0）

```
annotateReply(正文)
  → annotationRules(正文)         promptVars(正文) 选在场角色（名字+语种）→ 默认引擎写法 + 特殊引擎写法 + 输出契约
  → ensurePreset()                柏宝绘文字预设 = system(规则) + user({{request}} = 这一楼正文) + user(正文后的要求)
  → generateText({ presetId, brief: 正文切片 })   柏宝绘只把 brief 填进 {{request}}
  → applyPlan()                   模型回「原句 ⇒ 标签」；按原句精确匹配插回，音效锚在那句 </tts> 之后
  → ensureSpeakerRoles()          没登记 / 没音色的说话人补进配音页（待配），开了自动挑音色再调一次 AI
```

- **不要把正文拼进 system**：system 是预设里的规则条目，`brief` 只会替换 `{{request}}`。
- 长楼按 ≤3500 字切块多次调用，再统一插回；不要按 4000 字硬塞（柏宝绘会截断）。

---

## 6. 设计准则（约束，不是建议）

> 来源：2026-12-12 用户逐条口述的产品判断。**改 UI、加功能、动数据模型之前先读一遍。**
> 每条标题后面的标记：`✅ 已落地` = 对照代码确认做完；`◐ 部分` = 做了一半（括号里写差哪）；`☐` = 没做。
> 带 `⚠ 待确认` 的还没定死，别自己拍（集中列在 §12）。

### 6.0 一句话

**这是给手机用的扩展。** 桌面端是顺带的，手机端才是主场。
凡是「桌面好看、手机难用」的做法一律不采纳。判断标准不是「信息展示全不全」，
而是**单手拇指能不能在两次点击内完成最常做的事**。

### 6.1 平台：手机端全屏 ✅ 已落地

| 项 | 规定 |
|---|---|
| 形态 | 手机上是**全屏界面**，不是居中浮窗、不是卡片弹层 |
| 尺寸 | 宽度铺满，高度铺满**宿主页面**的可视区 |
| 圆角 | 全屏时面板本身不留圆角（贴边） |
| 遮罩 | 全屏时不需要 scrim，面板本身就是一层 |
| 桌面端 | 仍是居中浮窗，别把桌面端做坏 |

**量尺寸必须量宿主（`window.parent`），不能量脚本 iframe。** 酒馆助手跑脚本的 iframe 可能只有 0×0，
拿它算出来的高度会让面板塌成一条缝——2026-12-12 的「点了召不出界面」就是这么来的（v0.2.3 修）。
`--vv-vh` 取 `hostWindow.visualViewport`，量不到时给下限（640px），宁可铺满也不要塌成 0。

**「是不是手机」也不能用 CSS 媒体查询判断**：媒体查询量的同样是 iframe，iframe 一窄就会在桌面端套上手机规则。
由宿主宽度算出 `data-layout` 属性，规则挂在属性上。

> **落地位置**：`src/ui/App.vue` 的 `hostViewport()` / `syncViewport()`（量宿主、写 `--vv-vh` / `--vv-vt`、写 `data-layout`）；
> `src/styles/main.css` 的 `.vv-root[data-layout='phone'] .vv-panel`。
> **遗留**：`main.css` 里还有几处 `@media (max-width: 720px)`（约 217、1003、1386 行）量的是 iframe 宽度，
> 该逐步换成 `[data-layout='phone']`，否则桌面端 iframe 一窄会误套手机规则。

### 6.2 交互分级：高频露出来，低频折起来

这是整个信息架构的第一原则。**任何新功能先问一句：一天会用几次？**

- **高频**（每次配音都碰）：露在外面，大热区，一到两次点击内完成。
- **低频**（配一次管半年）：折进折叠区、抽屉、二级页。默认收起。
- **极低频**（装完就不动）：塞进设置弹层最深处。

| 要露出来 | 要收起来 |
|---|---|
| 选角色、选音色、生成、播放、试听 | API Key、中转地址、引擎高级参数 |
| 当前聊天的角色列表 | 引擎整体配置（按引擎折叠，默认收起） |
| | 角色卡片（默认折叠，后期会很多） |
| | 全局试听台词设置、发音词典 |

### 6.3 控件与视觉：自绘，且和相册一致 ◐ 部分

**禁止**裸用 `<input>` / `<select>` / `<textarea>` / `confirm()` / `alert()` 的原生外观。
原生控件在手机上是系统样式，和面板完全断裂。

必须自己实现，风格与 `ST-BaiBai-Album`（相册）一致：

- 输入框 → 自绘（内凹底色 + 焦点环用主题色）
- 下拉选择 → **底部弹出选择器**（action sheet 风格），不是原生 `<select>`
- 弹窗 → 自绘遮罩 + 居中卡片或底部抽屉，不用 `window.confirm`
- 开关、滑块、标签、徽章 → 已有 `.vv-*` 类，继续用
- 颜色不要写死，一律用 `--vv-*` 变量

> **现状**：开关（`.vv-switch`）、滑块（`.vv-range`）、标签徽章、输入框（`.vv-input`）、弹层遮罩、**下拉**都已经是自绘的，
> 也没有用 `window.confirm`（清空 / 清零 / 恢复默认都是「再点一次确认」）。
> 下拉统一走 `ui/SheetSelect.vue`（点开从面板底部弹出选择卡），`src/` 里**已经没有原生 `<select>`**（v0.2.8）。
> 剩下没做的只有「文件选择」这类系统面板（导入设置 / 导入样式），那是浏览器自己弹的，没法自绘。

### 6.4 导航：跟相册一致，不常驻 tab 条 ✅ 已落地（2026-12-12 微调：切换卡去掉标题和关闭按钮，点框外即关）

**名词（用户以后下指令就用这几个词，代码里的名字也照这个对）**

| 名词 | 指的是 | 代码 / 类名 |
|---|---|---|
| **切换键** | 顶栏最左边那个圆形图标按钮，图标跟着当前页变；点它弹出切换卡 | `App.vue` 的 `.vv-logo`（`title="切换页面"`），状态 `app.menuOpen` |
| **切换卡**（页面切换卡） | 点切换键弹出的那张居中卡片，五行页面，当前页标「当前」、没做的标「建设中」 | `src/ui/PageMenu.vue` → `.vv-menu` / `.vv-menu-card` / `.vv-menu-item` |
| **弹层** | 顶栏右侧「设置」「用量」图标弹出的抽屉，不是页面 | `App.vue` 的 `.vv-sheet-wrap` / `.vv-sheet`，状态 `app.sheet` |
| **面纱** | 切换卡 / 弹层打开时盖在面板上的那层「只模糊不压黑」的遮罩 | `--vv-veil` + `--vv-veil-blur` |
| **面板遮罩** | 整个 voice 面板打开时盖住酒馆页面的那层（带黑） | `.vv-scrim` → `--vv-scrim` |

> 相册里对应的是 `ViewMenu.vue`，所以文档里出现过「照相册的 ViewMenu」；在 voice 里统一叫**切换卡**，别再混用。

**相册怎么做的**（`ST-BaiBai-Album` 的 `src/ui/App.vue` + `ViewMenu.vue`）：
顶栏左边是「logo 按钮 + 品牌文字」——logo 图标跟着当前视图变，文字是当前视图名 + 一行实时副标题（`12 张 · 3 个角色`）。
**点 logo 弹出居中切换卡**，每行是图标 + 名称 + 副标题 + 「当前」标记。没有常驻 tab 条。

| | 常驻 tab 条 | 相册式切换卡 |
|---|---|---|
| 切换成本 | 1 次点击 | 2 次点击 |
| 可发现性 | 一眼看到有几页 | 要知道标题能点 |
| 占高度 | 吃掉一整行（手机约 44px） | 0 |
| 能放几页 | 5 个就挤 | 不限，每行还能写副标题 |
| 和相册一致 | 否，要学两套 | 是，肌肉记忆复用 |

用户明确要求和相册一致，手机上那一行高度也很值钱，**所以采用相册式**。

**顶栏的样子**

```
[小图标] 配音                    [用量] [设置] [日夜] [关闭]
```

- **切换键**（左边那个小图标）：点击弹出切换卡，用来换页面。图标跟着当前页面变。
- **切换键旁边是当前页面的大标题**。
- **最右侧一排小图标，从右往左依次是：关闭、日夜（切换明暗）、设置、用量。**
  设置和用量**不是切换卡里的页面**，点图标弹出各自的弹层。

**页面顺序（按使用逻辑排）**

| 顺序 | 页 | 一句话 | 详见 |
|---|---|---|---|
| 1 | **配音** | 要配的人 | §6.6 |
| 2 | **音色** | 人的声音从哪来 | §6.7 |
| 3 | **音效** | 场景的声音 | §6.9 |
| 4 | **音频** | 已经生成的东西 | §6.10 |
| 5 | **引擎** | 渠道和密钥，配一次管很久 | §6.5 |

**记住当前页面**：切换到哪一页就存下来，下次打开面板直接进上次那一页。

**补偿「切换要多点一下」**：配音是默认页通常不用切；**左右滑动切换页面**（§6.13 的手势原则），滑动时标题跟着变 ◐ 没做。

> **落地位置**：`src/ui/pages.ts`（五页顺序与副标题，`soon` 标「建设中」）、`src/ui/PageMenu.vue`（居中切换卡）、
> `src/ui/App.vue`（顶栏 + 弹层 + Esc 逐层关闭：弹层 → 切换卡 → 面板）、`src/state/app.ts`
> （`PageId` / `normalizePage` / `rememberUi` / `restoreUi`，存 `localStorage` 的 `st-voice:ui:v1`）、`src/ui/Usage.vue`。
> **现状**：音色、音效两页在切换卡里标「建设中」并禁用，点不进（组件是 `Placeholder.vue`）；
> 设置 / 用量两个弹层已挂在顶栏右侧；旧 `TabId` 名字（`roles` / `library` / `settings`）仍由 `normalizePage` 兼容。

### 6.5 引擎页：按引擎折叠，只做 Fish ◐ 部分

- **每个引擎一个折叠块，默认全部收起。**
- **界面上只做 Fish Audio 一家。** 其他渠道（MiniMax / ElevenLabs / MiMo / 豆包 / 自定义接口）
  **只保留接口和注册位，界面上不露出**——加一家引擎的成本必须是「写一个引擎文件 + 注册一行」。
  MiniMax 的代码已经写完，但**界面上暂时不露出**。
- **渠道分两组，不混在一起**：
  - **官方**：每家引擎自带一条，不可删。密钥池、中转地址、中转接口格式都在这里，再折一层。
  - **自定义渠道**：用户自己加的中转 / 反代 / 第三方兼容站统一放这组，可增删。

> **现状**（`src/ui/Engines.vue`，v0.2.8 重写）：渠道是**一排并列的选项 + 下拉选择卡**（用户 2026-12-12 定案，
> 取代"一页上按引擎折叠"）：官方组 = `listEngines()` 里的全部引擎，只有白名单 `VISIBLE = {fish}` 给真界面；
> **MiniMax 自动作为壳子出现在下拉里**（徽章「建设中」，点进去只有一句说明），「自定义渠道」也是壳子，两者同一层级。
> 参数分组是顶部**分段控件**（一次一组），不是折叠条。
> **还没做**：官方 / 自定义渠道的完整分组（自定义渠道目前只是壳子）、测通、请求预览、其余 4 家。

**发音词典 → 是「渠道 / 引擎」级的参数**

用户看到原版把它放在渠道下是对的。查了 `_refs/ST-iPhonie/core/parameters.js`，
它就是每家引擎参数目录里的一个 `group('dictionary', '发音词典', …)`，因为**每家的接口格式完全不同**：

| 引擎 | 词典怎么传 |
|---|---|
| ElevenLabs | 二选一：平台词典（传词典 ID + 版本 ID，最多 3 份）或直接条目（原词 / 发音 / 是否区分大小写） |
| Fish | 平台词典 references |
| MiniMax | 每行一条 `原文/读法`，如 `处理/(chu3)(li3)` |

所以它跟着引擎的折叠块走，**不要做成「一张全局词表喂给所有引擎」**
（除非以后专门写一层格式翻译，那是额外功能）。

### 6.6 配音页：点人 → 单个人设置 ✅ 已落地（v0.2.10 重做：小条 + 行列表 + 全屏编辑页）

**6.6.1 列表**

- 显示**当前聊天里生效的人**（按 §6.6.3 解析出来的结果），每人一张卡，**默认折叠**
- 卡片上露出：名字、作用域徽章、能不能出声
- 同名在多个档都有的，卡片上标一句「这条覆盖了角色档 / 全局档的『user』」
- 支持**下拉框**在列表里快速跳到某个人

> **现状（v0.2.10）**：列表来自 `visibleRoles()`，**按当前现场解析**（同一个名字只显示生效的那一条）；
> 一人一行的紧凑行（头像 / 名字 + 别名 / 音色 + 语种 / 作用域徽章 / 可以出声 / ▶ 试听 / › 进入）；
> 点行或点「添加」打开**全屏角色设置页**，点「保存」才落地（草稿编辑）。
> **没做**：列表里的「快速跳转到某个人」下拉框、覆盖关系那句话还没做成一等公民（现在只有底部一行提示）。

**6.6.2 单个人设置**

**形态**：点开后出**风格一致的弹窗**；字段多就进该人的**全屏页**。
**支持左右滑动切换到上一个人 / 下一个人。**

字段顺序（从上到下，照这个来）：

1. **名字** / **别名** / **台词语言**（别名用于正文里指代这个人）。
   台词语言用**胶囊标签一键选，同时允许手动输入**（和设置里的默认语言一样）
2. **作用域** —— 小胶囊，点一下改（见 §6.6.3）
3. **引擎**（下拉）→ **模型**（跟随引擎）
4. **声音** —— 允许「从渠道搜」或「从音色库挑」，挑的时候能**顺手收藏**
5. **语速** / **音量**
6. **自定义试听台词** —— 勾选后才出现独立输入框，**输入框里可以写情绪**
7. 底部固定：**试听** / **保存**

> **现状逐条对**（`src/ui/RoleEditor.vue`，v0.2.10 重写后）：
> 1 名字 / 别名 / 台词语言（`LangChips` 胶囊 + 手输）✅；
> 2 作用域是**头部的一个下拉**（聊天最窄 / 角色默认 / 全局最广），旁边一行小字写清归属（v0.2.11 从胶囊改的）✅；
> 3 引擎 → 模型，都是自绘下拉 ✅；
> 4 声音 = 手填 ID + 从引擎搜 + 旁边就能「试听」；**从音色库挑和顺手收藏还没有**（音色库整页都还没做，§6.7）；
> 5 语速 / 音量都有，都是滑块；语速按角色覆盖到引擎 params（参与缓存签名）✅；
> 6 自定义试听台词：开关 + 独立输入框；另有一个「试听情绪」框（只影响试听）✅；
> 7 底部固定条只有「删除 / 保存」，**试听在顶部和音色那一行**（用户 2026-12-12 定：不要底部"生成并缓存一句"）✅；
> 「改一个字段立刻生效」已按用户决定改成**点保存才落地**（见 §12.2）。

**6.6.3 作用域：只有一种记录，scope 决定它属于谁 ✅ 已落地（v0.2.10）**

**不存在「三种记录」，只有一种——角色绑定。** `scope` 是这条记录的一个属性，
决定**这个人属于谁、在哪些聊天里出现**。（用户原话：「只有角色档，但支持范围更窄的聊天和范围更广的全局，这个是针对 ui 显示来说的」）

| 档 | 属于谁 | 什么时候出现 | 典型例子 |
|---|---|---|---|
| **角色档**（默认） | 角色卡 | 这张卡的**每一份**聊天都自动有，新建聊天不用重设 | 角色卡内置的固定人物 A B C |
| **聊天档** | 这一份聊天 | **只在这份聊天**里出现 | 每个聊天随机冒出来的路人 |
| **全局档** | 所有 | 任何聊天、任何人物都有 | 我的 user，和每个角色都聊天 |

范围：聊天 ⊂ 角色 ⊂ 全局（聊天最窄，全局最广）。

**同名时谁说了算——越窄的越优先：**

> **聊天 > 角色 > 全局**

用户的两个例子：

- 全局设了 user，但我在某张角色卡里单独给 user 换了音频 → 用角色卡里的那份。
- 同一个名字在聊天和角色卡里都有 → 用聊天里的那份。

**数据模型**

```ts
interface RoleBinding {
  id: string;
  name: string;          // 人物名
  alias?: string;        // 正文里的别名
  scope: 'role' | 'chat' | 'global';
  cardId?: string;       // scope='role' 时必填
  chatId?: string;       // scope='chat' 时必填
  // …引擎 / 模型 / 音色 / 语速 / 音量 / 台词语言 / 自定义试听台词
}
```

**解析（给定 cardId + chatId + name）**：按 `chat → role → global` 依次找，
第一个命中的就是生效的那条。多条都保留，互不覆盖。

**作用域胶囊点开后的动作** ⚠ 待确认（用户说的是「降为聊天 / 升为全局」，下面是建议做法，见 §12）：

| 动作 | 效果 |
|---|---|
| 只在这份聊天里改 | 在当前 chatId 下建一条**聊天档副本**，之后这份聊天以它为准；角色档 / 全局档的原条**保留**给其他聊天 |
| 对所有地方生效 | 把这条的归属改成**全局档** |
| 改回跟随角色卡 | 如果这条是聊天档副本，删掉它，回到角色档 / 全局档 |

不建议把「降为聊天」做成「把原条挪走」——那样同一张卡的其他聊天会突然丢掉这个人的设置。

**防呆（同名绝不能串）**

- 索引键必须是 `scope + cardId + chatId + name`，**不能只按名字索引**。
- 卡片永远显示作用域徽章；聊天档要额外显示**是哪份聊天**。
- 删除只删当前这条，并给一个「同时删掉同名其他档」的勾选项。
- 切换聊天后，列表必须按新的 chatId 重算，不能沿用上一份。

> **现状（v0.2.10 落地）**：`RoleBinding` 有 `scope / cardId / chatId / alias / speed / testLine`；
> `resolveRole(name, { cardId, chatId })` 按 **聊天 > 角色 > 全局** 解析（`core/settings.ts`），同档里后写的赢；
> `findRole()`（`core/tts.ts`）改成调它，`env.ts` 新增 `currentCardId()`（取角色卡 avatar，取不到退回名字）。
> 列表用 `visibleRoles()`：每个名字只显示生效的那一条，行上标作用域徽章。
> **老数据**没有 `scope` → 一律按 `global` 归一，行为和以前完全一致（不改变已有用户的绑定）。
> **改归属 = 复制一份**：编辑页里换作用域再保存，会新建一条记录（原条保留），提示「已复制一份到新的作用域」。
> 防呆：同一个档位里禁止同名，不同档同名是允许的（那正是作用域存在的意义）。

**6.6.4 试听台词 ◐ 部分（按语种各一句 + 每人覆盖已做，一键翻译没做）**

- **默认用全局试听台词**，所有人共用一句，不用逐个设置。
- 全局台词**按语种各备一句**（中文 / English / 日本語 …），按这个人的台词语言自动选。
- 每个人可以勾选「自定义试听台词」覆盖全局那句。
- **外语人物可以打中文**，一键**把文字翻译**成该人物的语言，再把译文发给语音引擎朗读。
  例如：用户输入「我爱你」→ 翻译成 `I love you` → 语音引擎按英文读出来。
  翻译的是**文字**，不是音频。⚠ 待确认：翻译用哪个模型——建议走当前聊天的模型，不另接翻译接口。

全局试听台词是低频设置，放在设置弹层里（§6.11）。

> **现状**：`Roles.vue` 里有一个 `testText`，写死 `'雨还没停。再坐一会儿吧。'`，**只在内存里**（切页就回到默认值），
> 情绪写死 `'平静'`。所以「按语种各备一句 / 每人可覆盖 / 一键翻译」三件都没做，
> 而且连「全局那句存下来」都还没有。`audition()` 本身已经支持传任意台词和情绪，补界面就行。

### 6.7 音色页 ☐ 未做（切换卡里是占位页）

顶部二级胶囊切换两个分段（iOS 分段控件的样式）。

**6.7.1 全部音色**

- 顶部选引擎，一个搜索框，列出该引擎下**全部**可用音色
- 每行：试听 / 收藏 / 绑定到某个人
- 收藏即进「音色库」

**6.7.2 音色库（用户自己收藏的）**

- 同样支持试听、绑定
- 可以**自己取名字**、**写备注**、**打标签**（性别、年龄段等）
- 可以**分配语种**
- **默认按语种分组，并支持按语种筛选**（先按语种分堆，不是一长条列表）
- 标签要能筛选

**6.7.3 独占绑定：某个音色只给某个人用**

- 音色可以**绑定到特定的人**，绑定后**只允许这个人使用**
- **被独占绑定的音色不进入随机库**，AI 随机挑音色时不会挑到它

这是为后期的「AI 随机挑音色」准备的：用户精心调给某个人物的音色，不能被随机分配给路人。

**6.7.4 参考音频 → 绑「音色」**

声音克隆的产物本身就是一个音色（引擎 + 音色 ID + 参考音频），所以它是音色的属性，不是人物属性。
放在音色库里，作为「新建音色」的一种来源。

### 6.8 引擎页之外的两件事：测通与请求预览（当前都缺）

- **测通**：发一个空合成请求探连通 / 鉴权（400/422 = 通；status 0 = 网络或 CORS），不扣费。现在只有「查余额」。
- **请求预览**：把要发的请求体给用户看，参考音频 / 克隆样本 / 密钥打码。

### 6.9 音效页（单独一页）☐ 未做（切换卡里是占位页）

- **导入音效**、**音效分组**
- 支持让 **ElevenLabs 生成缺失的音效**
- 每条音效支持：名字、备注、**多版本随机**（同一个名字下挂多个文件，随机播一个）、分组

分类**照抄原小手机**（`_refs/ST-iPhonie/core/sounds.js`），不自己发明：

| 维度 | 取值 | 含义 |
|---|---|---|
| 类型 | `sfx` 音效 | 响一下就完 |
| | `ambience` 氛围音 | 场景的底色，循环播放 |
| 层（仅氛围音） | `bed` 底子 | 一直循环 |
| | `dot` 点缀 | 偶尔随机出现一下，可左可右 |
| 轻重 | `strength` | 音量强弱 |

### 6.10 音频页 ◐ 部分（只有历史，没有收藏 / 批量导出）

- **收藏** + **历史**两个分段
- 提供**导出**（单条 / 批量 / 全部）
- 长列表走 §6.14 的性能铁律
- 用量不在这里

> **现状**（`src/ui/Library.vue`）：就是缓存列表——搜索、按引擎筛、单条播放 / 下载 / 删除、清空、占用条。
> **没有「收藏」分段**（文件头注释也写了「收藏与导出是后面单独一块要做的事」），**没有批量 / 全部导出**。
> 长列表直接 `v-for` 渲染、没有虚拟化、没有防抖，条数上千会卡（见 §6.14）。

### 6.11 设置弹层：只留有意义的 ☐ 未做（弹层已挂上，内容是旧的）

从顶栏右侧的「设置」图标打开，不占切换卡里的页面。

**删掉**：主题色、圆角、密度、自定义 CSS 输入框。

**保留**：

- 主题（跟随酒馆 / 浅色 / 深色）
- 默认语言 —— **胶囊标签一键选，同时允许手动输入**。胶囊是为了省事，不是限制；小众语种要能直接打进去。
- 并发数、超时、直连失败时走酒馆转发
- 缓存开关、缓存上限
- 全局试听台词（按语种各一句，见 §6.6.4）
- 导出 / 导入设置

**新增**：

- **导入主题包**（css + 可选 js）来换界面。**不提供在线编辑**，只提供文件导入。

> **现状**（`src/ui/SettingsView.vue`，v0.2.8 已瘦身）：该删的**四样已删**（主题色 / 圆角 / 密度 / 自定义 CSS 输入框；
> 连带 `GeneralSettings` 的字段和 `theme.ts` 里写变量的代码）；
> 该留的都在：主题、默认语言（**胶囊 + 手输**，已加）、并发、超时、转发、缓存开关与上限、导出 / 导入设置；
> 换外观改成**导入 `.css` 文件**（`customCss` 字段保留、注入逻辑不变），带「清除」。
> **没做**：全局试听台词（按语种各一句，属于 §6.6.4 那一套）、按「css + 可选 js」的完整主题包导入。

### 6.12 用量弹层 ✅ 已落地

从顶栏右侧的「用量」图标打开，不占切换卡里的页面。

- 按天、按引擎的用量明细
- 不塞在音频页里

> 落地位置：`src/ui/Usage.vue`（累计句数 / 字数 + 最近 30 天按天按引擎 + 清零）；`App.vue` 里挂在 `app.sheet === 'usage'`。

### 6.13 交互手感：学 iOS 和原小手机 ◐ 部分

原小手机（`_refs/ST-iPhonie`）的**视觉风格不要**，但它的**操作交互非常顺滑，重点学**。

要学的手法：

- 页面左右滑动切换
- 长按出上下文菜单
- 列表项左滑出次要操作（删除、收藏…）
- 下拉菜单、侧边栏抽屉
- 底部弹层做选择器和确认
- 惯性滚动 + 滚到头的回弹

原则：**能用一次手势解决的，不要加一个按钮。** 但每个手势都要有看得见的替代入口，不能只靠隐藏手势。

> **现状**：v0.2.19–21 已经做了：左右滑切页、角色行长按删除、音频行左滑删除、**下拉到顶继续拉 → 打开切换卡（下拉抽屉）+ 弹性回弹**（`ui/App.vue` 的 `onTouchMove` / `springBack`）。
> 还缺：长按出的是确认框而不是真正的上下文菜单；惯性滚动靠浏览器默认。

### 6.14 长列表性能铁律（可能上千条）☐ 未做

原小手机 445 条音效很流畅，它的做法是：

1. **一次拼完整段 HTML 再写入**，不要循环创建元素再逐个插入
2. **事件委托**：一个监听挂在容器上，靠 `data-action` 分发，**绝不逐项绑定监听**
3. **不预先创建播放器**：点了才创建，播完就释放
4. **分组折叠**，默认只展开第一组
5. 搜索防抖，索引预先建好

适用于**所有长列表**：音效、音色、音频库。

> **现状**：音频库（`Library.vue`）是 `v-for` 直接渲染、搜索框 `v-model` 实时过滤（没防抖）、
> 没有事件委托、没有分组折叠、没有虚拟化。**第 3 条是做到的**（点播放才 `cacheBlob()` 取 blob、`<audio>` 播完即释放）。
> 条数上千之前必须补 1 / 2 / 5，否则手机上会明显掉帧。

### 6.15 还没做的（用户点名，汇总）

> 2026-12-12 对照代码核过一遍。**已划掉的是真做完了的**，后面括号写落地在哪；`◐` 是只做了一半。

- ~~用量页（§6.12）~~ ✅ `ui/Usage.vue` + 顶栏图标弹层
- ~~导航改成相册式切换卡（§6.4）~~ ✅ `ui/pages.ts` + `PageMenu.vue` + `state/app.ts` 的 `rememberUi`
- ~~手机端全屏（§6.1）~~ ✅ `App.vue` 的 `syncViewport` + `--vv-vh` + `data-layout`
- ◐ 音频页（§6.10）：历史有了，**收藏、批量 / 全部导出没有**
- ~~引擎页（§6.5）~~ ✅ v0.2.8：并列渠道 + 下拉选择卡，只露 Fish、MiniMax 与自定义渠道留壳子，参数分段
- ◐ 设置弹层（§6.11）：四样已删、语言胶囊已加、换外观改导入 css（v0.2.8）；**全局试听台词、完整主题包（含 js）还没有**
- ◐ 配音页（§6.6）：字段填得进去，**作用域 / 别名 / 语速 / 折叠卡片 / 试听体系没有**
- 音色库（§6.7.2）、独占绑定（§6.7.3）、参考音频（§6.7.4）—— 整页都没开始
- 发音词典（§6.5）
- 音效库（§6.9）—— 整页都没开始
- 音频收藏与导出（§6.10）
- ~~作用域（§6.6.3）~~ ✅ v0.2.10（数据层 + 胶囊 + 复制语义）
- 试听体系（§6.6.4）
- 自定义渠道（§6.5）
- 测通与请求预览（§6.8）
- 正文配音层（台词格式 + 朗读规则提示词）、提示词编辑
- AI 随机挑音色（前提是独占绑定先做好）
- 其余引擎：只留接口，不做界面（**MiniMax 的卡片现在还露着**）
- ~~底部选择器（§6.3）~~ ✅ v0.2.8（`SheetSelect.vue`）；还差：手势（§6.13）、长列表性能（§6.14）

---

## 7. 复刻清单（A–K 全量）

> 来源：`_refs/ST-iPhonie`（小手机 1.0.75）。核对方法换了三次：v1 是「读代码想到什么记什么」，会漏；
> v2 用三份互相对照——① `core/state.js` 的 `freshState()`（全部设置字段 = 全部功能开关）
> ② 每个模块的 `export` 列表（= 全部能力）③ `ui/*.js` 里的文案（= 用户实际能看到的每一项）。
>
> 格式：**功能 → 抄哪里 → 难点**。`☑` = 对照代码确认已完成；`◐` = 做了一半（后半句写做到哪）；`☐` = 没做。
> **不要凭印象改勾**，改完代码顺手改标记。

### 7.0 核对覆盖范围（小手机源码）

| 文件 | 大小 | 读法 | 用途 |
|---|---|---|---|
| `core/state.js` | 11KB | 全文 | 设置 schema（功能全集） |
| `core/parameters.js` | 43KB | 全文 | 6 家引擎参数目录 + 情绪词表 |
| `core/providers.js` | 54KB | 关键段 | 请求/解码/密钥池/余额/探测 |
| `core/player.js` | 31KB | 关键段 | 队列/缓存/切分/播放 |
| `core/protocol.js` | 27KB | 导出 + 模板 | 台词格式与提示词 |
| `core/prompt-rules.js` | 4.7KB | 全文 | 提示词模板引擎 |
| `core/prompt-rule-defaults.js` | 102KB | 抽块 | 全部提示词文本（含 8 段朗读规则） |
| `core/sounds.js` | 25KB | 全文 | 音效模型（纯函数） |
| `core/routes.js` / `auto-voice.js` / `voice-fx.js` / `narration.js` / `voice-plan.js` | 12/8/8.5/6/15KB | 导出 + 头注 | 绑定/挑音色/效果/朗读/后配音 |
| `core/ledger.js` / `keys.js` / `secrets.js` / `cache.js` / `outgoing.js` / `story-scope.js` | 5/2/1.5/10/3/—KB | 全文 | 计量/密钥/打码/缓存/清理/正文范围 |
| `core/custom-voice.js` / `custom-detect.js` | 48/35KB | 头注 + 模板表 | 自定义接口 + 自动识别 |
| `core/backend.js` | 344KB | 方法表 + 关键段 | 总装（不能抄，只能参考设计） |
| `ui/engines.js` / `roles.js` / `settings.js` / `sounds.js` / `sounds-make.js` | 1505/1001/740/522/168 行 | 文案 | UI 功能项 |
| `sounds/pack.json` + `sounds/*.mp3` | 32MB | 统计 | 自带音效包（445 条 / 141 个名字） |

### 7.1 「能抄」和「不能抄」的分界线

**小手机里大约 60% 的 TTS 代码可以近乎原样搬走的纯函数**，剩下的必须重写。

**可以直接搬（纯函数，无 DOM / 无网络 / 无酒馆 API）**

| 模块 | 大小 | 为什么能直接抄 | 搬的时候要注意 |
|---|---|---|---|
| `core/protocol.js` | 27KB | 纯字符串处理：格式编译、标签解析、坏标签修复、提示词常量 | 只依赖自身常量；`renderDialogue` 那段生成 HTML 的要按你的类名改 |
| `core/prompt-rules.js` | 4.7KB | 80 行的 `{{#x}}` 模板引擎 | 完全独立，建议原样搬 |
| `core/prompt-rule-defaults.js` | 102KB | 纯数据（提示词文本） | **最有价值的资产**，见 §8.1 |
| `core/parameters.js` | 43KB | 纯数据表 + 校验函数 | `catalogs` 整块可搬 |
| `core/keys.js` | 2KB | `cleanKey` / `validateKey` / `keyTail` | `LocalKeyStore` 用 localStorage，可换成你的存储 |
| `core/secrets.js` | 1.5KB | 打码函数 | 原样搬 |
| `core/ledger.js` | 5KB | 纯计数 + 一个 store 抽象 | 把 `#store.get/put/listFrom` 接到你的 IndexedDB |
| `core/sounds.js` | 25KB | 头注明写 "Pure: no DOM, audio or network" | 整份搬，只有 `packSounds` 要给你自己的路径 |
| `core/voice-fx.js` | 8.5KB | 词表 + 识别是纯的；`effectChain` 要 AudioContext | 拆成两半搬 |
| `core/narration.js` | 6KB | 切分/计划是纯的 | `browserSpeech` 依赖 window，改一下 |
| `core/story-scope.js` | — | 正文范围提取（排除小剧场/状态栏/代码） | 原样搬 |
| `core/audio-bytes.js` / `audio-join.js` | — | 字节处理：PCM 封 WAV、G711、MP3 帧、拼接 | 原样搬 |
| `core/routes.js` | 12KB | 角色绑定归一化、同名角色、分组 | 原样搬 |
| `core/auto-voice.js` | 8KB | 候选池归一化 + 提示词构造 + 解析 | 原样搬 |
| `core/voice-plan.js` | 15KB | 「回复后单独配音」的提示词与插入逻辑 | 原样搬 |
| `core/outgoing.js` | 3KB | 发给模型前清理标签 | 依赖 protocol/sounds/draw，搬时剪掉无关的 |
| `core/custom-voice.js` 的 `CUSTOM_TEMPLATES` | — | 20 套已知服务的请求模板 | 纯数据，直接抄（见 §8.3） |

**必须改写（有网络/DOM/酒馆 API）**

| 模块 | 为什么不能直接抄 | 改写量 |
|---|---|---|
| `core/providers.js` | 依赖 `fetch`、酒馆 `/proxy/`、密钥池状态 | 中：请求构造可抄，传输层要重写 |
| `core/player.js` | `AudioContext`、`AudioBufferSourceNode`、iOS 解锁、口型 | 中：队列逻辑可抄，播放层重写 |
| `core/cache.js` | 绑 IndexedDB（`idb.js`） | 小：哈希逻辑可抄，存储层换 |
| `core/custom-detect.js` | 靠 fetch 探测 `/openapi.json`、`/gradio_api/info` | 中：判定规则可抄 |
| `host-sounds.js` / `voice-island.js` / `index.js` 的 decorate | 直接操作酒馆 `#chat .mes` DOM | 大：要按你的挂载方式重写 |
| `ui/*.js`（engines/roles/settings/sounds） | 小手机自己的弹层框架（`ctx.dialog`/`sheetClicks`） | 大：但**文案和字段可以直接抄** |

**不能抄**：`core/backend.js`（344KB）。这是总装，里面同时装着绘图、聊天、朋友圈、游戏、视觉小说。
**只能读它的设计，不能搬代码。** 你要自己写一个薄得多的编排层。

### 7.2 A. 引擎适配（6 家 + 自定义）

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ☑ A1 | Fish Audio 请求构造 | `providers.js: buildRequest` + `parameters.js: fish.groups` | 参数是嵌套对象（`prosody.speed` / `voice_setting.*`）；`s1` 与 `s2/s3` 的标签语法完全不同；`drama-3`/`s3-pro` 走「说戏式」 |
| ☐ A2 | Fish 双计费通道 | `parameters.js: fishChannel` + `providers.js: synthesize` 开头 | 订阅走 MCP 工具、API 走 HTTP，**缓存 key 必须带通道**，否则切换通道会播到另一通道的音频。**现在只有 API 通道**，`fish.ts` 里没有通道字段，缓存 key 也没有通道维度 |
| ☑ A3 | Fish 中转 / OpenAI 格式中转 | `parameters.js: fishBase/fishOpenAI/openaiSpeech` | 中转可能只实现 `/v1/audio/speech`；`/model`、`/wallet` 可能不转发，要允许失败（`relay` + `relayApi: fish\|openai` 都在，音色列表 / 余额遇到 OpenAI 中转会如实报错） |
| ☑ A4 | MiniMax 请求 | `providers.js: buildRequest`（mini 分支）+ `parameters.js: mini.groups` | `voice_modify`（音效）、`timbre_weights`（混合音色）与 `voice_id` 互斥；`language_boost` 40 个枚举（**`timbre_weights` 混合音色没做**） |
| ☑ A5 | MiniMax 解码 | `providers.js: decodeMini` + `checkMini` | 返回 hex 音频 + `base_resp.status_code`，错误藏在 200 里（已包成 `HttpError`，密钥轮换照常生效） |
| ☐ A6 | ElevenLabs 请求 | `providers.js: buildRequest`（eleven 分支） | `voice_settings` 5 项；`previous_text`/`request_ids` 连续合成；`output_format` 28 种 |
| ☐ A7 | ElevenLabs 字段自愈 | `providers.js: synthesize` 里的 `refused` 集合 | 400「Providing X is not supported」→ 去字段重发 + 记住，**这是它最容易被用户骂的地方** |
| ☐ A8 | ElevenLabs 实时通道 | `providers.js: elevenTurboSpeech`（WS） | `eleven-dialogue-ws` 单独一条路径 |
| ☐ A9 | MiMo（OpenAI 风格） | `providers.js: buildRequest/decodeMimo` | 请求体是 chat/completions；返回 base64 WAV 24k；三种模型语义不同（预置/设计/克隆） |
| ☐ A10 | 豆包（SSE 流） | `core/doubao.js: buildDoubaoRequest/doubaoAudio` | 必须过转发；SSE 分块音频要拼；错误里要打码密钥 |
| ☐ A11 | 自定义接口 | `custom-voice.js`（模板填值）+ `custom-detect.js`（自动识别） | 模板占位符 12 个；Gradio 两步；裸 PCM 要采样率；表单过不了转发 |
| ◐ A12 | 统一解码 | `providers.js: audioBlob/limitedBytes/unpacked/hexBytes/wavePCM/g711` | 各家格式差异大；64MB 上限要边读边判。**已做**：mp3/wav/pcm 封 WAV/opus（`core/audio.ts`）+ hex 解码（MiniMax 用）；**没做**：G711、64MB 边读边判上限 |
| ◐ A13 | 统一错误映射 | `providers.js: REASONS/FALLBACK/httpError` | 200 行文案，**直接抄**，这是「报错能看懂」的关键。**已做**：8 个常见状态码的人话 + 错误体里给密钥打码（`core/http.ts`）；**没做**：各家特有的错误码细文案 |
| ☐ A14 | 超长自动切分 | `player.js: halves` + `LONG_CODES` | 只在「文本太长」时切，413（请求太大）不切。现在只在 20000 字直接拒绝，不自动切 |

### 7.3 B. 密钥 / 中转 / 连通性

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ☑ B1 | 密钥清洗 | `keys.js: cleanKey` | NFKC + 去零宽 + 去 `Bearer ` + 去引号 + 去所有空白；`validateKey` 限 ASCII 且 ≤4096 |
| ☑ B2 | 多密钥池 | `providers.js: pool/keyPool/currentKey/nextKey/useKey` + `keys.js: MULTI_KEY` | 只有 fish/mini/eleven/mimo/doubao 支持（custom 不支持）；分隔符容忍 `, ; ， ； 、`；上限 50 |
| ◐ B3 | 自动轮换 | `providers.js: synthesize` 的 `while` 循环 | 只对 401/402/403/429 换；500 不换。**已做**：只对 401/402/403/429 换、500 不换、被拒密钥 10 分钟过期；**与清单的差异**：被拒状态会过期（清单要求「整个页面生命周期保持」），这是有意改的，见 §13 |
| ◐ B4 | 全部失败的提示 | 同上，`error.message +=` | 区分「都试过了」和「这次都被拒过了」。**已做**：把最后一个错误 + 服务原话带出来；**没做**：区分这两种情况 |
| ☑ B5 | 密钥末尾 4 位 | `keys.js: keyTail` | <8 位不显示 |
| ◐ B6 | 中转地址归一 | `parameters.js: fishBase/elevenBase` + `proxy-url.js` | 用户可能把完整接口地址粘进来，要自动去掉路径。**已做**：去尾斜杠、去 `/v1` `/v2`、OpenAI 中转拼 `/v1/audio/speech`；**没做**：粘了完整路径（如 `.../v1/tts`）时的完整剥离 |
| ☐ B7 | 中转自检 | `providers.js: probeFish` | 发空请求，400/422 = 通；status 0 = 网络/CORS 问题。引擎页现在只有「查余额」，没有「测一下通不通」 |
| ☑ B8 | 酒馆代理 | `proxy-url.js: proxyAddress` + `parameters.js` 的 `DOUBAO_*_NOTE` | `/proxy/` + 目标；TauriTavern 没有这个功能（`core/http.ts`：直连失败才退转发，可在设置里关掉） |
| ◐ B9 | 余额 | `providers.js: balance` | 只有 eleven（`/v1/user/subscription`）和 fish（`/wallet/self/api-credit`）有。**已做**：Fish；MiniMax 如实说「没有开放余额接口」；ElevenLabs 等引擎没做 |
| ☐ B10 | Fish 订阅 MCP | `providers.js: fishMcp`（connect/resume/balance/credits/speechModels/trace） | 一整套 OAuth 流程，**最重的一块**，建议第一版先只做 API 通道（现在就是只做了 API 通道） |
| ☐ B11 | 手动指定密钥 | `keys.js` + `providers.js: useKey` | 「用这个」→ 立刻切过去并排到第一位（持久化）。现在只能在密钥池里点选切换，「排到第一位」没做 |

### 7.4 C. 计量

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ☑ C1 | 账本 | `ledger.js` 整份 | 按天+按设备+按用途；`voice(engine, text)` 记句数+字数；只有「新生成」才记，缓存命中不记（`player.js: make` 里 `if (!fromCache)`）。（**已做**：按天 + 按设备 + 按引擎，只在新生成时记；**没做**：按「用途」分类） |
| ☐ C2 | token 粗算 | `ledger.js: roughTokens` | CJK×1.3 + 其他/4，故意不调真 tokenizer（**跳过**：voice 只记语音，文字 token 不归它管） |
| ☑ C3 | 多设备合并 | `ledger.js: days/totalOf` | 文档 id = `ledger:日期:引擎:设备`，读时相加（多设备同时写不会互相覆盖） |
| ☐ C4 | 保留 800 天 | `ledger.js: KEEP_DAYS` + `flush` 里 prune | 现在不清理，只有界面上「清零」 |
| ☐ C5 | 全渠道余额 | **小手机没有** | 只有两家能查；其余只能显示「上次失败原因」 |

### 7.5 D. 文本侧（最容易被低估）

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ☐ D1 | 台词格式编译/校验 | `protocol.js: compileFormat` | 必须含且仅含 4 个字段各一次；字段之间必须有固定文字 |
| ☐ D2 | 台词解析 | `protocol.js: parseDialogue` | 要返回 offset（原文位置），供原地替换 |
| ☐ D3 | 坏标签修复 | `protocol.js: dialogueProblems` | 引号错位、少闭合；返回「哪一句不对」 |
| ☐ D4 | 渲染声波 | `protocol.js: renderDialogue` | 生成带 `data-sttts-*` 的 span+button，**按你的类名重写** |
| ☐ D5 | 旧格式兼容 | `protocol.js: LEGACY_FORMATS` | `<tts role= emotion=>` 仍要能解析 |
| ☐ D6 | 自由正文模式 | `protocol.js: FREE_FORMAT/isFreeFormat/FREE_PROMPT/FREE_CONTRACT_PROMPT` | 正文原样不动，只把标签换成声波 |
| ☐ D7 | 8 段朗读规则 | `prompt-rule-defaults.js` 里 `voice-rules` 块 | **最值钱**：每家引擎怎么写情绪，全在这 8 段里，见 §8.1 |
| ☐ D8 | 规则模板引擎 | `prompt-rules.js: fillPrompt` | `{{#x}}…{{/x}}` / `{{^x}}…{{/x}}`，80 行，直接抄 |
| ☐ D9 | 按在场角色发规则 | `state.js: speakingRoutes/modelRules` | 当前卡 + 最近 8 条说过话 + 最近 3 条被提到；同规则合并一次；**未登记角色只写规则不写名字** |
| ☐ D10 | 提示词组合 | `protocol.js: promptPlan` + `validatePreset` | 预设条目可单独启用/禁用、可注入到指定位置/深度/角色 |
| ☐ D11 | 回复后单独配音 | `voice-plan.js: voicePlanRule/voicePlanRequest/voicedRows/insertVoiced` | 用 `⇒` 分隔「原文/配音格式」；只替换行首匹配的那句 |
| ☐ D12 | 与图/音效/BGM 合并请求 | `voice-plan.js: combinedRequest/withAudio/insertAudio` | 一次请求同时标配音+图+音效+BGM，**省一半钱** |
| ☐ D13 | 重新标注 | 同上 `insertVoiced` 复用 | 对已生成回复再跑一次 |
| ◐ D14 | 情绪→各家写法 | `state.js: modelRules` + `parameters.js: tags/miniEmotion/emotionTag` | 见 §8.2 词表；MiniMax 还要中文→枚举映射（`MINI_EMOTION_WORDS`）。**已做**：单句合成时的情绪落地（Fish 中文→英文标签、按 s1 / s2 / drama 分三种写法；MiniMax 中文→枚举 + 按模型降级）；**没做**：正文里的情绪标注与规则下发 |
| ◐ D15 | 台词语言 | `routes.js: route.language` + `parameters.js: miniLanguages` | 可手打任意语言；打过的进「自定义」列表。**已做**：每角色一个自由文本 `language` 字段，MiniMax 有 40 个枚举表并回落到 `auto`；**没做**：「打过的进自定义列表」和胶囊选择 |
| ☐ D16 | 发给模型前清理 | `outgoing.js: outgoingChat` | 配音+图+音效+衣柜标签全清；可选保留最近一条做示范 |
| ☐ D17 | 正文范围 | `story-scope.js: storyText/NARRATION_SKIP/NARRATION_BODY` | 小剧场/状态栏/details 默认不读；`<content>`/`<正文>` 包裹时只读里面 |
| ☐ D18 | 心声/电话标记 | `voice-fx.js: voiceEffect/speakable/MARK_CHOICES/normalizeMarks` | 情绪字段前缀识别 + 用户自定义标记（`*…*`/`~…~`…） |

### 7.6 E. 音色与绑定

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ◐ E1 | 角色路由 | `routes.js: normalizeRoute/findRoute/withRoles` | 别名、归属卡、音量 0.2–2、自动挑标记。**已做**：按名字找、音量 0.2–2；**没做**：别名、归属卡、自动挑标记 |
| ☐ E2 | 同名角色 | `routes.js: rolesSeen/rolesClash` | 两张卡各有一个「林晚」，按卡区分。现在重名直接拦住不让加，做不到「两张卡各有一个」 |
| ☐ E3 | 角色分组 | `routes.js` + `layers.js: tidyGroups` | 分组/排序/拖拽 |
| ☑ E4 | 音色列表 | `providers.js: voices`（fish `/model`、mini `/v1/get_voice`、eleven `/v2/voices`、mimo 本地、doubao 本地） | 各家分页/搜索字段都不一样；Fish 音色列表**不需要密钥**也能读（不能据此判断密钥有效）。（Fish + MiniMax 两家有，带搜索） |
| ◐ E5 | 模型列表 | `providers.js: voiceModels` | 只有 fish/eleven 有目录接口，其余返回预设列表。**现在两家都是写死的预设列表**，没有拉目录 |
| ☑ E6 | 音色附加信息 | `providers.js: Providers.voiceInfo` | fish 描述+标签+语言；mini description 数组；eleven labels（读列表时顺手拼成一行 `info`，显示在音色名后面） |
| ☐ E7 | 音色收藏夹 | `backend.js: favoriteAudio` + `library.js` favorites | 记录 engine+model+voice+requestKey。跨引擎收藏，记录所属接口集合（同 ID 不同集合分开存），满时明确提示 |
| ☐ E8 | 候选音色池 | `auto-voice.js: normalizePool/poolKey/poolLine/readPoolFile/poolFile` | 性别/年龄/风格三维；可导入导出 JSON |
| ☐ E9 | 自动挑音色 | `auto-voice.js: voiceProfile/pickRequest/parsePick/searchRequest/parseSearch` | 先从池子挑，池子没有才搜引擎库；标「自动挑的」 |
| ☑ E10 | 试听 | `backend.js: audition(route, options)` | 1.0.75 起支持自定义台词+情绪；**零文字模型消耗**（`audition()` 不落缓存、不记账、不排队，情绪可传） |
| ☐ E11 | 克隆样本 | `parameters.js: mimo.clone.samples` + `custom.voices` | ≤10MB、mp3/wav、m4a 自动转；存浏览器 |
| ☐ E12 | 自定义接口模板库 | `custom-voice.js: CUSTOM_TEMPLATES` | 20 套，见 §8.3 |
| ☐ E13 | 自定义接口自动识别 | `custom-detect.js` | FastAPI `/openapi.json`、Gradio `/gradio_api/info`、已知路径、curl 命令；区分「没启动/CORS/地址指本机」 |
| ☐ E14 | 多套接口集合 | `backend.js: customSetList/saveCustomSet/selectCustomSet` | 同一家引擎存多套模板，按需切换 |
| ☐ E15 | 请求预览 | `backend.js: previewRequest` | 把要发的请求体给用户看，参考音频/克隆样本打码 |

### 7.7 F. 生成与播放

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ◐ F1 | 逐句队列 | `player.js: DialoguePlayer.start/say/finishedLine` | epoch 机制防「旧任务污染新播放」。**已做**：`core/queue.ts`（并发上限、优先级、取消）；**没做**：逐句播放队列与 epoch |
| ☑ F2 | 同请求合并 | `player.js: make` 里的 `this.making` | 两个调用方等同一个 job；取消互不影响（`queue` 的 inflight 索引覆盖「排队中 + 运行中」，同一句连点两次只做一次） |
| ◐ F3 | 缓存 | `cache.js: requestHash/AudioCache` | 哈希要排除中转地址（切中转不失效）但包含计费通道；200MB 上限按最旧淘汰。**已做**：排除密钥 / 中转 / groupId，参数整块进签名，200MB LRU；**没做**：计费通道维度（没有通道功能） |
| ◐ F4 | 内存热缓存 | `player.js: make` 末尾 | 16MB / 24 条。**已做**：只有 IndexedDB 缓存 + 浏览器自己的 HTTP 缓存；**没做**：进程内热缓存 |
| ☐ F5 | 提前生成 | `player.js: prepare` | 顺序执行；跳过没音色的；中断即停 |
| ☐ F6 | 预读下一句 | `player.js: makeAhead` + `lookahead` | 播放中同时做下一句 |
| ◐ F7 | 播放 | `player.js: AudioOut`（`unlock/warm/play/pause/resume/stop/loudness/levels/mouth`） | iOS 手势解锁；`ctx.resume()` 要 2s 超时；口型用响度。**已做**：单音轨 `<audio>` 播放 / 停止（新的打断旧的）、试听与列表共用；**没做**：Web Audio 解锁、暂停续播、口型 |
| ☐ F8 | 电话/心声链 | `voice-fx.js: effectChain` | 电话=窄带+高通+低通；心声=高频压低+0.035s 延迟卷积（相册里另有一套，`ST-BaiBai-Album/core/voiceEffect.ts` 已保留，可直接用） |
| ☐ F9 | 整篇朗读 | `narration.js: narrationPieces/readingPlan/browserSpeech` | 旁白用系统朗读（免费）或指定角色；跳过标签 |
| ☐ F10 | 流式/字幕 | `parameters.js: mini.stream/subtitle_*` | 流式仅支持 hex；链接 24h 有效 |
| ☐ F11 | 单句状态 | `player.js: lineState` | ungenerated/ready/played/unbound… |
| ☑ F12 | 并发 | **小手机只做串行+预读1句** | 你要的「多通道并发/轮询」是新增能力（`queue.ts` + 设置里「每家引擎并发数」1–8） |

### 7.8 G. 音效与氛围

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ☐ G1 | 标签协议 | `sounds.js: parseSounds/withoutSounds/renderSounds` | `<ambience>雨夜</ambience>` / `<sfx>敲门\|轻</sfx>` |
| ☐ G2 | 库结构 | `sounds.js: defaultSounds/normalizeSounds/soundRow/findSounds` | 名字→多版本(1–5)；来源 mine/eleven/pack；名字上限 150 |
| ☐ G3 | 分层 | `sounds.js: SOUND_LAYERS`（bed/dot） | 底子循环 + 点缀随机 8–25s、随机左右声道 |
| ☐ G4 | 强度/变化 | `sounds.js: STRENGTHS/pickSound/variation` | 轻/重挑不同版本 |
| ☐ G5 | 分组排序 | `sounds.js: normalizeSoundGroups/groupOf/order` | 分组、组内排序、长按拖拽进组、右滑多选建组；上限 600 |
| ☐ G6 | 自带包 | `sounds/pack.json` + `sounds/*.mp3` + `sounds.js: packSounds` | **445 条 / 141 个名字 / 32MB**，带 credits 署名（**复刻时要自己解决音源授权**） |
| ◐ G7 | ElevenLabs 生成音效 | `sounds.js: SFX_MODELS/SFX_FORMATS/SFX_LIMITS/sfxEstimate/sfxPromptText` + `ui/sounds-make.js` | 已做（v0.2.21）：`POST /v1/sound-generation`，描述 + 时长 + 贴合度，生成直接入库；扫正文里"标了但库里没有"的名字一键补。**没做**：4 个改写建议、按套餐限制格式、积分估算（40 积分/秒） |
| ☐ G8 | 缺的声音 | `host-sounds.js` 头注 | 库里没有 → 记清单；开了生成就现做 |
| ☐ G9 | 与朗读同步 | `sounds.js: readingGaps/soundsBetween` | 按 14 字/秒估时；语音播放时由语音领跑 |
| ☐ G10 | 音效独立音轨 | `host-sounds.js` 用独立 AudioContext | 不受语音音量/暂停影响 |
| ☐ G11 | 只点才放 | `sounds.js: tapOnly` | 音效等用户点 ♪ |
| ☐ G12 | **lab 现场合成** | **小手机没有** | 全新能力，单独排期（参数化合成器：噪声/包络/滤波/共振） |
| ☐ G13 | BGM | `core/music.js`（31KB）+ `<bgm>` 标签 | 剧情背景音乐，和音效共用「缺了就记下来」的逻辑 |

### 7.9 H. 存储 / 备份

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ☑ H1 | IndexedDB 封装 | `core/idb.js` + `app-store.js` | 按 kind 分区、按前缀列表、批量删（`core/idb.ts`：`STORE_AUDIO` / `STORE_LEDGER`） |
| ◐ H2 | 音频缓存存储 | `cache.js` | Blob 存 IDB；配额感知（`storage-budget.js`）。（**配额感知没做**，现在是自定的 200MB 上限 LRU） |
| ☐ H3 | 语音收藏 | `library.js`（favorites 表） | 存 blob + 元数据；可下载（`audioFile`） |
| ◐ H4 | 备份分区 | `backend.js: BACKUP_PARTS/exportBackup/inspectBackup/importBackup` | 可选分区导出；可选加密。**已做**：设置整份导出 / 导入 / 恢复默认（含密钥）；**没做**：分区选择、音频库备份、加密 |
| ☐ H5 | 保存到酒馆 | `sync.js` | 把设置/记录存进酒馆（`extensionSettings` 或 `chat_metadata`），换设备续用 |
| ◐ H6 | 设置大小上限 | `state.js: validateSettings`（2MB） | 只有 `settingsSize()` 能量体积，没有上限校验 |

### 7.10 I. 对外接口

| # | 功能 | 抄哪里 | 难点 |
|---|---|---|---|
| ◐ I1 | `apiVersion` 协商 | `index.js` 里 `host.stIphonie = {apiVersion: 5, …}` | 相册要求 ≥4。**现在 `window.STVoice.apiVersion = 1`**，相册是靠「优先找 `STVoice`、找不到退回小手机」接的，没有版本协商 |
| ☑ I2 | `voiceStatus(role)` | `public-voice.js: status` | 同步、不发请求；缺什么要说人话（现在 5 种：没绑定 / 没选音色 / 引擎没配 / 校验不过 / 引擎不存在） |
| ◐ I3 | `synthesize()` | `public-voice.js: synthesize` | 20000 字上限；16 个并发任务上限；相同请求合并；`AbortError`。**已做**：20000 字上限、合并、`AbortSignal` 透传；**没做**：接口层的 16 并发上限（并发在 `queue` 里按引擎算） |
| ☐ I4 | 首次授权 | `public-voice.js: approvals` | 按 `from` 只问一次「某某想用 voice 配音」；拒绝 `error.cancelled === true` |
| ☐ I5 | 取消语义 | `public-voice.js` 头注 | `AbortError`；相同请求合并；**一个调用方取消不影响其他等待者**；取消**不保证不计费**（服务端已计费的追不回，缓存是唯一省钱手段） |
| ☐ I6 | 只生成不播放 | `public-voice.js` 头注 | 不碰正文/聊天记录/播放队列（`synthesize()` 本身不播放，但还缺明确的契约） |
| ☐ I7 | `getVoicedFloors({from,to})` | 读聊天数据 | 含 `/hide` 楼，排除用户楼和 `extra.type` |

### 7.11 J. UI（文案可直接抄，框架要重写）

| # | 页面 | 抄哪里 | 内容 |
|---|---|---|---|
| ◐ J1 | 引擎页 | `ui/engines.js`（1505 行） | 6 张卡 + 参数分组折叠 + 密钥池 + 余额 + 中转 + 测试 + 请求预览。**已做**：Fish/MiniMax 两张卡、参数分组折叠、密钥池（增删切换）、余额、中转 + 接口格式；**没做**：官方/自定义分组、测通、请求预览、其余 4 家 |
| ◐ J2 | 角色页 | `ui/roles.js`（1001 行） | 音色选择/搜索/收藏、语言、音量、模型覆盖、试听、自动挑标记、分组拖拽。**已做**：音色搜索选择、语言（自由文本）、音量、模型覆盖、试听；**没做**：收藏、自动挑标记、分组拖拽、语速/别名/作用域 |
| ☐ J3 | 正文语音设置 | `ui/settings.js`（740 行，第 55–90 行） | 7 个开关 + 三种配音方式，见 §9.3 |
| ☐ J4 | 音效页 | `ui/sounds.js`（522 行） | 库/分组/多版本/上传/生成/缺失 |
| ☐ J5 | 音效生成面板 | `ui/sounds-make.js`（168 行） | 4 个改写建议 + 参数 + 预估消耗 |
| ◐ J6 | 模型选择器 | `ui/voice-model-picker.js`（47 行） | 现在是原生 `<select>` 列出预设模型（准则 §6.3 要求自绘底部选择器） |
| ◐ J7 | 错误浮条 | `index.js` notice | 服务原话 + 代码，20 秒，可复制。**已做**：面板内 toast + 宿主的 toastr（`core/env.ts` 的 `notify`）；**没做**：20 秒驻留、一键复制 |
| ☐ J8 | 声波五态 | `ui/settings.js: waveformEnabled` 文案 | 未配音（虚线小点）/ 未生成（淡声波）/ 可播放（引号色+小圆点）/ 正在播（加底色）/ 已播放（下划线） |

### 7.12 K. 第一版漏掉的

| # | 功能 | 抄哪里 | 说明 |
|---|---|---|---|
| ☐ K1 | 台词小窗 | `voice-island.js` + `settings.js: voiceIsland` | 页面浮窗列出本楼台词，点哪句念哪句 |
| ☐ K2 | 悬浮入口 | `floating.css` + `settings.js: floatingEnabled` | 电脑小球 / 手机贴边小条 |
| ☐ K3 | 楼层工具按钮 | `index.js: storyTools` + `settings.js: storyTools` | 每层右侧工具：生图/配音/视觉小说 |
| ☐ K4 | 隐藏正文点击按钮 | `settings.js: hideStoryWaves` | 与美化卡共存用 |
| ☐ K5 | 声波动效 | `settings.js: waveformEnabled` + `index.js: animateLines` | 随真实音频跳动；减少动态效果时静止 |
| ☐ K6 | 提前生成开关 | `settings.js: pregenerate` | 新回复写完后台补 |
| ☐ K7 | 自动挑音色开关 | `settings.js: autoVoice` | |
| ☐ K8 | 去掉旧标签开关 | `settings.js: stripVoice` | |
| ☐ K9 | 保留最近一条示范 | `settings.js: voiceExample` | 模型老忘格式时开 |
| ☐ K10 | 手动配音合并 BGM/音效 | `settings.js: manualVoiceBundleAudio` | 一次请求标全 |
| ☐ K11 | 给最新回复配音 | `settings.js: voice-latest` → `planLatestVoice` | separate 模式下的补救按钮 |
| ☐ K12 | 请求日志 | `request-log.js` | 最近 200 条，可下载 |
| ☐ K13 | 自检 | `diagnostics.js` | 查密钥/音色/引擎/转发（`api.diag()` 只返回环境信息，不是自检） |
| ◐ K14 | 音频库 | `backend.js: cacheStats/listAudio/deleteAudio/latestAudio` | 看缓存、删单条。**已做**：列表 + 占用条 + 搜索 + 按引擎筛 + 删单条 + 清空；**没做**：`latestAudio` 那种「最近一条」入口 |
| ☑ K15 | 单句下载 | `backend.js: audioFile` | 音频页每行一个下载按钮 |
| ☑ K16 | 音量 | `player.js: setVolume/getVolume` + `routes.js: route.volume` | 全局 + 每角色。（**只有每角色**，全局音量还没做） |
| ☐ K17 | 提示词预览 | `backend.js: promptPlan/previewPrompt` | 看这次到底发了什么给模型 |
| ☐ K18 | 自定义接口扫描 | `custom-detect.js: customScan/customReach` | 局域网找服务 |
| ☐ K19 | 豆包内置音色表 | `doubao.js: DOUBAO_VOICES` | seed-tts-2.0 的预置音色 |
| ☐ K20 | MiMo 音色设计 | `parameters.js: mimoMode` | 音色栏变「音色描述」 |
| ☐ K21 | 语音消息与电话共用引擎 | `chat.js` / `call.js` | 手机里的语音气泡也走同一套 |
| ☐ K22 | 情绪说明卡 | `parameters.js: tagNote` | 引擎卡上显示这个模型怎么写标签（**这是用户能写对情绪的唯一途径**） |
| ☐ K23 | 设置大小校验 | `state.js: validateSettings` | 2MB 上限、角色名不可重复（**重名有拦**，大小上限没有） |

---

## 8. 要抄的数据资产

**这一节才是「抄」的核心，不是代码。**

### 8.1 8 段朗读规则（`prompt-rule-defaults.js` → `voice-rules` 块）

这是小手机最值钱的资产：每家引擎「情绪字段该怎么写、原文里能不能插标签」，全在这 8 段里。

| part | 内容要点 |
|---|---|
| `wrapper` | 开头：「各说话者的朗读规则（只用于台词，不改变人物设定）：{{规则}}」 |
| `fish` | 情绪写英文主情绪，可加强度或写成短语；插件放原文开头方括号；句中可再插；`[emphasis]` 贴词前；`[break]`/`[long-break]` 停顿；声音标签后跟对应的字；**一句不超过 3 个** |
| `s1` | 只能从固定英文词表选，写成句首圆括号 |
| `drama` | 像给配音演员说戏，一整句中英都行；句中可插方括号；成对标签 `<whisper>` 等 |
| `eleven` | v3/v4 才读标签；只描述声音不描述动作；省略号=停顿；全大写=加重；禁 SSML（用 `{{#标签}}` 分两套写法） |
| `mini` | 只能写 7 个枚举词（中文也行）；2.6+ 才有语气声 `(laughs)`；停顿写 `<#0.5#>` |
| `mimo` | 中文一个词，写成句首圆括号；句中可插 `[轻笑]` |
| `doubao` | 写成一句「语音指令」，**50 字以内**；原文不加任何标签，用标点演 |

另外 `prompt-rule-defaults.js` 一共 **37 个提示词块 / 102KB**，不止这 8 段——v1 只提了「提示词模板」，
没意识到它是一个**可编辑的分块系统**（见 D10 的 `promptPlan`）。

### 8.2 情绪词表（`parameters.js` 第 178–198 行）

| 常量 | 条数 | 用途 |
|---|---|---|
| `FISH_S1_EMOTIONS` | 49 | Fish S1 固定情绪 |
| `FISH_S1_TONES` | 5 | S1 语气 |
| `FISH_S1_SOUNDS` | 12 | S1 声音/停顿 |
| `FISH_S2_TONES` | 6 | S2/S3 语气 |
| `FISH_S2_SOUNDS` | 12 | S2/S3 声音 |
| `FISH_DRAMA_PAIRS` | 7 | drama-3 成对标签 |
| `FISH_DRAMA_SOUNDS` | 6 | drama-3 方括号 |
| `MINI_SOUNDS` | 19 | MiniMax 语气声 |
| `ELEVEN_TAGS` | 15 | ElevenLabs v3/v4 标签 |
| `MIMO_STYLES` | 27 | MiMo 中文情绪 |
| `MIMO_SOUNDS` | 28 | MiMo 中文细节 |
| `MIMO_VOICES` | 9 | MiMo 内置音色 |
| `MINI_EMOTION_WORDS` | 8 组 | 中文→MiniMax 枚举映射（每组 4–16 个同义词） |
| `miniLanguages` | 41 | MiniMax 语言枚举 |

### 8.3 20 套自定义接口模板（`custom-voice.js: CUSTOM_TEMPLATES`）

GPT-SoVITS(api_v2) / GPT-SoVITS(旧 api.py) / GSVI / OpenAI 格式 / Fish Speech 本地 / Fish 上传参考音频 /
CosyVoice / CosyVoice 预置音色 / cosyvoice-api / IndexTTS / IndexTTS-vLLM / ChatTTS-ui / Kokoro-FastAPI /
openai-edge-tts / XTTS / AllTalk / vits-simple-api / Style-Bert-VITS2 / Chatterbox / Gradio 通用。

### 8.4 自带音效包

- `sounds/pack.json`：445 条（273 sfx + 172 ambience，其中 123 bed / 49 dot），141 个不同名字，每名字 3–6 个版本
- `sounds/*.mp3`：32MB，389 个文件
- 带 `credits` 字段（来源署名）—— **复刻时要自己解决音源授权**

---

## 9. 小手机独有的细节（v1 才有，别丢）

> v1 清单是按「读代码想到什么记什么」写的，v2 换了核对方法反而丢了这些具体参数。
> 这里把它们捞回来，写在对应功能旁边。**做那一条的时候照这里来，不要只看 §7 那一行。**

### 9.1 A1 Fish Audio 的完整参数与坑

- 模型：`s3-pro` / `s3-pro-free` / `s2.1-pro` / `s2.1-pro-free` / `s2-pro` / `s1` / `drama-3`
- 参数组：
  - **常用**：语速 0.5–2、音量 dB、统一响度、表现变化 temperature、top_p
  - **音频输出**：mp3/wav/pcm/opus、采样率 8k–48k、MP3 码率、Opus 码率
  - **更多生成**：延迟模式 normal·balanced·low、**分段长度、最小分段、每段上限**、重复惩罚、**提前结束阈值**、数字规范、沿用前段上下文、**功能标记**
  - **发音词典**：平台词典 refs 或行内词典，二选一
  - **参考音频**：**最多 10 条**音频 + 原文，替代音色 ID
- 〔坑〕`drama-3` 只在 Fish 自己的 `/v1/tts` 上，**网页不能直调**，必须借酒馆 `enableCorsProxy` 或用户自己的中转
- 〔坑〕Fish 有**两种计费通道**：网页订阅积分（走它自己的 MCP 工具）和 API Key。同一句走哪个通道是**缓存 key 的一部分**，不能混（= §7-A2）

**现在 `fish.ts` 的参数覆盖到哪**：`speed / volume / normalizeLoudness / temperature / topP / format / sampleRate / mp3Bitrate / latency / normalize / conditionOnPrevious / repetitionPenalty`（见 `DEFAULT_FISH_PARAMS`）。
**缺**：分段长度、最小分段、每段上限、提前结束阈值、功能标记、参考音频（最多 10 条）、发音词典、计费通道。

### 9.2 A2 MiniMax 的完整参数与坑

- 模型：`speech-2.8-hd/turbo`、`2.6-hd/turbo`、`02-hd/turbo`、`01-hd/turbo`
- 参数：语速/音量/音高、**情绪枚举**（happy·sad·angry·fearful·disgusted·surprised·calm，2.6 起有 fluent·whisper，可「跟随台词」）、
  音频格式 7 种、采样率、码率、声道、恒定码率、**声音效果**（低沉明亮/强劲柔和/浑厚清脆 + 空旷回声/礼堂回声/电话音效/机器人）、
  语言增强 40 种、数字规范、LaTeX 朗读、自定义读音、**流式 + 字幕**（按句/按词/按词流式）、**混合音色**（最多 4 个音色配权重）
- 〔坑〕`voice_modify`、`timbre_weights` 与 `voice_id` **互斥**
- 〔坑〕`whisper` / `fluent` 只有 2.6 系列认，发给 2.8 会报参数不合法（已按模型降级成 `calm`，见 §13）

### 9.3 A3 ElevenLabs 的完整参数与坑

- 模型：`eleven_v4` / `v4_turbo` / `v3` / `multilingual_v2` / `flash_v2_5` / `flash_v2` / `turbo_v2_5` / `turbo_v2` / `v3_conversational`
- 参数：稳定性、语速、相似度、风格强度、增强原声特征、28 种输出格式、语言代码（ISO 639-1）、文字规范化、日语读法、随机种子、
  **前文/后文/前段请求 ID/后段请求 ID**（连续合成）、平台词典、保留生成记录、延迟优化、即时克隆版本
- 〔坑〕**字段自愈**：400「Providing X is not supported with model M」→ 去掉该字段重发一次，并记住这个模型以后不再发
- 〔坑〕**`eleven_v3` 稳定性只接受 0 / 0.5 / 1**，其他值取最近档
- 〔坑〕有实时对话的 WebSocket 通道（`eleven-dialogue-ws`），代码里单独一条路径

### 9.4 A4 小米 MiMo

- 形态：OpenAI 风格 `/chat/completions`，返回 base64 WAV 24k 单声道
- 三个模型对应三种「音色」语义：
  - 预置音色（8 个内置 + default）
  - **音色设计**（音色栏变成一段文字描述）
  - **声音克隆**（上传样本 ≤10MB，填名字）
- 参数：`style`（风格说明，**每句都带**）
- 〔坑〕**音色名正好命中克隆样本名时，自动切到克隆模型**

### 9.5 A5 豆包语音（火山引擎）

- 模型：`seed-tts-2.0` / `1.0` / `1.0-concurr` / `seed-icl-2.0` / `1.0` / `1.0-concurr`
- 参数：mp3/PCM（自动封 WAV）、采样率、语速 -50~100、音量、音调、
  **语音指令**（给配音演员说戏的**一整句，≤50 字**，情绪附在里面）、复刻 2.0 的标准/表现力增强、自己的音色库（名字 + 音色 ID）
- 〔坑〕**必须过转发**（服务器不让网页直连），默认走 `/proxy/https://openspeech.bytedance.com/...`；酒馆没开 `enableCorsProxy` 就得自建中转
- 〔坑〕**旧版控制台要 App ID + Access Token，新版只要 API Key**
- 〔坑〕错误信息里要把密钥打码（`***`）

### 9.6 A6 自定义接口的模板占位符（12 个）

`{{text}}` `{{lang}}` `{{emotion}}` `{{voice}}` `{{ref_text}}` `{{ref_lang}}` `{{ref_audio}}` `{{ref_audio_base64}}` `{{key}}` `{{id}}` `{{model}}`

（第 12 个是 `{{id}}` 用在 `Idempotency-Key` 上。）

- 支持 JSON / 表单 / multipart、Gradio（排队号轮询）、JSON 里取链接或 base64、无文件头的裸 PCM（要填采样率）、语言映射、音色列表地址+路径
- **换模型**：每个角色是单独训练的模型时（GPT-SoVITS 的 .ckpt/.pth），音色变了先打一组切换地址
- 〔坑〕表单过不了酒馆转发，必须服务自己开 CORS
- 〔坑〕`Idempotency-Key: {{id}}` 能让「同一句重发」不重复扣费

### 9.7 B3 手动指定密钥

「用这个」→ 立刻切过去并排到第一位（持久化）。现在只能在密钥池里点选切换，「排到第一位」没做（= §7-B11）。

### 9.8 C1 账本的 16 种文字用途（voice 用不到，留档）

小手机的账本分两类东西，**别混**：

- **账本（用量统计）**：文字模型按用途分 **16 类**（聊天/朋友圈/论坛/查手机/电话/记忆/剧情/手账/助手/配图/绘本/挑音色/衣柜/生成器/音效/其他，各记调用数 + 输入 token + 输出 token）、
  **语音（引擎 × 句数 × 字数）**、图片（引擎 × 张数）、Anlas、嵌入、音效、写歌。一天一台设备一份文档，保留 800 天。
- **钱包（虚拟货币）**：手机 App 里的红包/礼物/商城，和 API 额度无关。**复刻 TTS 时可以不做。**

voice 只记语音那一路，16 种文字用途不归它管。但「按用途分类」这一维 voice 也缺（比如留声 / 正文配音 / 试听各记一档）。

### 9.9 D 文本侧：v1 的台词格式原文

- 默认格式：`“{译文}”<tts>{角色}|{情绪}|{文本}</tts>`（短标签 `<i-tts>`）
- 格式必须含且仅含 `{译文}{角色}{情绪}{文本}` 各一次，字段之间必须有固定分隔文字（编译期校验）
- **自由正文模式**：`<tts>{角色}|{情绪}|{文本}</tts>` 单独成段，正文原样不动（给美化卡用）
- **旧格式兼容**：`<tts role="…" emotion="…">` 仍能解析
- 解析结果：`{role, emotion, text, translation, start, end}`；坏标签（少一半、引号错位）自动修复；`dialogueProblems` 给出「哪一句不对」
- 提示词一套要单独维护的（每套都要能按预设编辑）：
  `DEFAULT_PROMPT`（正文配音规则）、`FREE_PROMPT`、`FREE_CONTRACT_PROMPT`、
  `CONTRACT_PROMPT`（对白输出硬性规则，含「心里核对不写出」）、`KEEP_REPLY`（不改变预设要求的思考过程/状态栏/选项）、
  `EFFECTS_PROMPT`（心声与电话）、`READING_PROMPT`、`soundRule`（音效/BGM）

**三种配音方式**（v1 D7，v2 只写成 J3 的一行）：

| 方式 | 说明 |
|---|---|
| 正文里顺手写（默认） | 一次请求，正文里直接带 `<tts>` |
| 回复后单独配音 | 正文请求不带规则，回复完再请求一次把台词配上；**可和配图/音效/BGM 合并成一次请求** |
| 手动给楼层配音 | 完全不自动，用户点「整楼生成语音」 |

**正文怎么读**（影响所有「要模型看正文」的功能，v1 D10）：跟着酒馆 / 照正文原样（用保存的聊天补全提示词）/ 只读最近 N 条 / 不读。

### 9.10 D4 各引擎情绪写法（v1 原文，和 §8.1 互为详略）

- MiniMax：情绪字段填枚举或中文，插件自动对应
- Fish S2/S2.1：方括号英文，句首主情绪可带强度/短语，句中插语气与声音标签，`[break]` 停顿，一句不超 3 个
- Fish S1：圆括号固定标签
- Fish Drama 3：像给演员说戏的整句（中英都行），句中可插方括号，成对标签 `<whisper>` 等
- MiMo：中文一个词，写成句首圆括号 `(开心)`，句中可插 `[轻笑]`
- ElevenLabs v3/v4：方括号英文只描述声音，省略号=停顿，全大写=加重，不支持 SSML
- 豆包 2.0：情绪并进「语音指令」整句，原文里不放标签

### 9.11 D5 台词语言

全局默认语言 + 每个角色单独语言；语言框可**手打任意语言**（粤语/上海话），打过的进「自定义」列表；
**ElevenLabs 只认代码**（ja / yue）。

### 9.12 D6 只给在场角色发规则

当前卡（群聊=全员）+ 最近 8 条里说过话的 + 最近 3 条里被提到的；一个都对不上才全发。同一套规则的角色合并写一次。
**未登记角色只写规则不写名字**（`state.js: modelRules` 的 `nameless` 分支）——否则模型会把已登记但没出场的角色当成演员。

### 9.13 E2 音色来源（每家不同）

| 引擎 | 音色从哪来 |
|---|---|
| Fish | 音色 ID（可手填，可从列表选），或**参考音频**（最多 10 条） |
| MiniMax | 音色 ID / **混合音色**（4 个 ID + 权重） |
| ElevenLabs | 音色 ID（列表来自账号 + 音色库） |
| MiMo | 8 个内置 / 音色描述文字 / 克隆样本名 |
| 豆包 | 控制台音色 ID（本地保存常用列表，**不代查账号**） |
| 自定义 | 自己维护的音色表（名字 + 音色 ID / 参考音频 + 参考文本 + 模型 1/2） |

### 9.14 F5 超长自动切分的具体切法

引擎说「太长」时，从中间按 **句末 → 逗号 → 空格** 的顺序找切点切两半重发。**413（请求太大）不切。**
现在 voice 只在 20000 字直接拒绝，不自动切（= §7-A14）。

### 9.15 F12 长文本限制

对外接口单次 **20000 字**、最多同时等 **16 个任务**、超时与中止（`AbortSignal` 贯穿到底）。

### 9.16 I5 取消语义（完整版）

- 抛 `AbortError`
- 相同请求合并：一个调用方取消**不影响其他等待者**
- 取消**不保证不计费**——服务端已经算了的追不回，**缓存是唯一的省钱手段**

### 9.17 J3 情绪说明卡

每家引擎卡片里有「情绪与语气标签」的写法说明 + **完整标签表**。
**这是用户能写对情绪的唯一途径**（= §7-K22）。UI 上应该跟着引擎的折叠块走，和发音词典同级。

### 9.18 H 存储：三条 v1 独有的

- **H2 保存到酒馆**：可选把设置/记录存进酒馆（`extensionSettings` 或聊天 `chat_metadata`），换设备可续
- **H3 备份可选加密**（默认不带密钥）
- **H4 存储预算**：按浏览器配额分配缓存份额，超了淘汰
- **H5 音频不落盘为文件**：缓存是 IndexedDB 里的 Blob

---

## 10. 需求对照表（用户逐轮口述）

用户每一轮口述的每一条要求，以及它落在本文哪一节、**做完了没有**。接手的人核对用。
（`✅` 已做完 · `◐` 做了一半 · `☐` 没做）

### 10.1 第一轮

| 要求 | 落在 | 状态 |
|---|---|---|
| 主要在手机上用；手机端全屏；当时面板半截在屏幕外 | §6.1 | ✅ v0.2.3 修（量宿主 + `--vv-vh` + `data-layout`） |
| 长期常用的做得方便，短期的折叠（例如填 API） | §6.2 | ◐ 引擎参数分组能折；角色卡还不能折，API 仍露在引擎卡上 |
| 输入框、下拉框、弹窗等用扩展内部自绘的控件，风格和相册一致 | §6.3 | ◐ 输入 / 开关 / 滑块 / 弹层自绘；**下拉还是原生 `<select>`** |
| 引擎按各引擎折叠；不算高频；目前只做 Fish，其他渠道留接口 | §6.5 | ◐ 分组能折，但**默认展开第一组**；**MiniMax 露在界面上** |
| 每个角色默认折叠（后期会很多） | §6.6.1 | ☐ 全部展开 |
| 试听台词是低频，收起来；默认全局试听；提供多语种默认试听；每个角色可自定义；试听可带情绪 | §6.6.2、§6.6.4、§6.11 | ◐ 只有一个写死的全局输入框（不落盘），情绪写死 |
| 音色库没做，记为待做 | §6.7.2、§6.15 | ☐ |
| 主题色、圆角、密度没意义，删掉；保留其余现有设置；提供导入新界面的接口 | §6.11 | ☐ 四样都还在，导入主题包没做 |
| 默认语言用胶囊标签方便一键挑选 | §6.11 | ☐ 裸输入框 |
| 自定义 CSS 删掉，只保留导入文件（css / js）的接口 | §6.11 | ☐ 自定义 CSS 输入框还在 |
| 角色缺语速、音量、别名 | §6.6.2 | ◐ 音量有；**语速、别名没有** |
| 每个渠道默认只有官方，其他自定义渠道统一放到「自定义渠道」 | §6.5 | ☐ 没有分组概念 |
| 发音词典、参考音频、音效库、提示词编辑、音频收藏都还没做 | §6.15 | ☐ 仍未做 |
| 交互学 iOS 和原小手机：长按、滑动、下拉菜单、侧边栏等；不要原小手机的视觉风格 | §6.13 | ☐ 六个手法一个没做 |

### 10.2 第二轮

| 要求 | 落在 | 状态 |
|---|---|---|
| 点击「语音」召不出界面（手机和电脑都是） | §6.1（v0.2.3 已修） | ✅ |
| 配音页：点角色出风格一致的弹窗，或进入该角色全屏；左右切换和下拉框切换 | §6.6.2、§6.6.1 | ☐ 现在是整页平铺的展开卡，没有弹窗 / 全屏 / 左右切换 / 跳转下拉 |
| 字段顺序：名字、别名、台词语言、作用域（低频，小胶囊点一下改）、引擎下拉、模型、声音、语速、音量、自定义试听台词（勾选后出输入框，可写情绪）、底部试听和保存 | §6.6.2 | ◐ 只有 名字 / 引擎 / 模型 / 声音 / 台词语言 / 音量；其余六项没有 |
| 声音允许从渠道搜或从音色库挑，挑的时候能顺手收藏 | §6.6.2 | ◐ 能从渠道搜；音色库和收藏都没有 |
| 同名角色在不同档不能重合，多做防呆 | §6.6.3 | ☐ 现在靠「重名直接不让加」绕过 |
| 音色页：一个搜索列出全部，可快捷试听、收藏、绑定到某角色 | §6.7.1 | ☐ 占位页 |
| 音色库：可试听、绑定；可自己取名、写备注、打标签（性别、年龄段等）；可分配语种 | §6.7.2 | ☐ |
| 参考音频、发音词典分别该归谁 | §6.7.4、§6.5 | ✅ 归属已定（文档层面）；功能未做 |
| 音效单独一页：导入、分组、支持让 ElevenLabs 做缺失的音效 | §6.9 | ☐ 占位页 |
| 区分氛围音和音效；底子、点缀、轻重照原小手机 | §6.9 | ☐ 分类已定义，功能未做 |
| 音效支持名字、备注、不同版本随机、分组 | §6.9 | ☐ |
| 可能上千个音效，性能要学好原小手机 | §6.14 | ☐ |
| 音频：收藏 + 历史，注意优化，提供导出 | §6.10、§6.14 | ◐ 历史 + 单条下载有；收藏、批量导出、长列表优化没有 |
| 用量单独拎出来 | §6.12 | ✅ 顶栏「用量」弹层 |
| 整体界面是否保留 tab 页 | §6.4 | ✅ 去掉常驻 tab 条，改相册式切换卡 |

### 10.3 第三轮

| 要求 | 落在 | 状态 |
|---|---|---|
| 语言胶囊是为了方便，但也允许手动输入 | §6.11 | ☐ |
| 发音词典和渠道有关吗（原版放在渠道下） | §6.5 | ✅ 已查证并写清（跟着引擎折叠块走） |
| 导航希望和相册一致，把顶部标题做成可点击切换 | §6.4 | ✅ |
| 只有一种记录；角色档默认，聊天范围更窄，全局范围更广，这是针对界面显示说的 | §6.6.3 | ☐ 数据模型还没改 |
| 同名时：角色卡里单独设的 user 优先于全局；聊天和角色卡同名时以聊天为准 | §6.6.3 | ☐ |
| 音色库默认按语种分组筛选 | §6.7.2 | ☐ |
| 音色可绑定特定的人、只允许此人使用；绑定的音色不进入随机库（为后期 AI 随机挑音色准备） | §6.7.3、§6.15 | ☐ |

### 10.4 第四轮

| 要求 | 落在 | 状态 |
|---|---|---|
| 页面顺序按逻辑排；去掉设置页 | §6.4 | ✅ 配音 / 音色 / 音效 / 音频 / 引擎，设置改成弹层 |
| 顶栏：左边小图标点击切换页面，旁边是当前页大标题；最右侧图标从右到左是关闭、日夜、设置、用量 | §6.4 | ✅ |
| 记住当前页面，下次打开还在那一页 | §6.4 | ✅ `localStorage` 的 `st-voice:ui:v1` |
| 配音页每个人的台词语言也用胶囊，同时允许手动输入 | §6.6.2 | ◐ 能手动输入，但没有胶囊 |
| 翻译指的是文字翻译：输入「我爱你」→ 机翻成 `I love you` → 语音引擎按英文读 | §6.6.4 | ☐ |
| MiniMax 暂时不在界面露出 | §6.5 | ☐ 现在还露着 |

---

## 11. 分批计划与进度

### 11.1 第 1 批 · 能出声 ✅ 已完成（2026-12-12）

`A1/A4/A5/A12/A13 + B1/B2/B3 + C1 + D1/D2/D5 + E1/E4 + F1/F2/F3/F7 + I1/I2/I3/I4`
→ Fish + MiniMax 两家引擎 + 缓存 + 账本 + 对外接口。**相册留声已切到 voice（v0.15.54），能出声。**

**核对后更正**：这一批里实际没做的是 `D1/D2/D5`（台词解析，留声用不到）、`A12/A13` 只做了常用的一半、`I1/I4` 没做。
`B3` 的做法和清单写的不同（被拒密钥 10 分钟过期，而不是整个页面生命周期），见 §13。

### 11.2 第 2 批 · 正文配音 ☐ 未开始

`D3/D4/D6/D7/D8/D9/D10/D14/D15/D16 + J3 + J8 + K4/K5`
→ 正文里出声波、点一下念、情绪按各家写法正确。**这一步是小手机最值钱的部分。**

（`D14/D15` 的「单句合成」那半已经在第 1 批顺手做掉了，剩正文标注与胶囊选择。）

### 11.3 第 3 批 · 多引擎与钱包 ☐ 未开始

`A2/A3/A6/A7/A9/A10/A11 + B4–B10 + E5–E15 + K6/K7/K9/K10/K11`
→ 其余 5 家 + 多密钥 + 余额 + 自动挑音色 + 克隆 + 试听 + 自定义接口模板库。

（`A3` 已做、`B2/B3/B9` 已做一半、`E4/E6/E10` 已做——第 3 批里这些可以跳过。）

### 11.4 第 4 批 · 音效 ☐ 未开始

`G1–G11 + J4/J5 + K1/K2` → 音效库 + 氛围音 + 缺失生成 + 与朗读同步。G12（lab 合成）单独排期。

### 11.5 第 5 批 · 把界面拉回准则 ◐ 进行中

`§6.1 手机全屏`（**已做**）、`§6.3 控件自绘`、`§6.4 导航`（**已做**）、`§6.6 配音页`、`§6.7 音色页`、
`§6.5 引擎页分组`、`§6.10 音频页`、`§6.12 用量`（**已做**）、`§6.11 设置弹层`、`§6.13 手势`、`§6.14 长列表性能`

→ 导航和用量已经落地；**剩下的按这个顺序补**：
音色库 → 作用域 → 角色字段 → 试听体系 → 自定义渠道 → 设置弹层瘦身。

### 11.6 建议的下一批（我的判断，2026-12-12）

先做**不依赖数据模型、改起来又最扎眼的三件**，一两天能看到明显变化：

1. ~~**引擎页拉回准则 §6.5**~~ ✅ v0.2.8：改成并列渠道 + 下拉选择卡，MiniMax / 自定义渠道留壳子，参数分段。
2. ~~**设置弹层瘦身 §6.11**~~ ✅ v0.2.8：删四样、默认语言改胶囊 + 手输、换外观改导入 css。
3. ~~**底部选择器 §6.3**~~ ✅ v0.2.8：`SheetSelect.vue`，`src/` 里已无原生 `<select>`。

再往后才是**作用域 §6.6.3**——它是唯一会改数据模型的一块，动之前先把 §12 的待确认项定下来。

### 11.7 对接：和现有代码的关系

| 现在有的 | 状态 | 接 voice 后怎么处理 |
|---|---|---|
| `ST-BaiBai-Album/core/tts.ts`（82 行） | ✅ 已改 | 变成后端适配层：优先 `window.STVoice`，找不到退回 `window.stIphonie`（v0.15.54） |
| `ST-BaiBai-Album/state/voicePlayer.ts`（305 行） | **保留** | 拿到 blob 之后怎么播已经解决了 |
| `ST-BaiBai-Album/core/voiceEffect.ts`（142 行） | **保留** | 电话/心声音频链（比小手机的简单，但够用） |
| `ST-BaiBai-Album/state/voice.ts`（214 行） | 保留 | 留声作品数据，加 `engine`/`voice`/`model` 字段 |
| 缓存、账本、密钥池、多引擎、音效库、正文配音 | — | 全部在 voice 里做 |

**一句话**：相册留声已经解决了「拿到 blob 之后怎么播」，voice 解决的是「怎么把字变成 blob」。

---

## 12. 待确认 / 已定的决定

### 12.1 还没定的（别自己拍）

| # | 问题 | 我的建议 |
|---|---|---|

| 2 | 试听台词的文字翻译用哪个模型（§6.6.4） | 走当前聊天的模型，不另接翻译接口 |


### 12.2 已经定死的（不用再讨论）

| 决定 | 时间 | 说明 |
|---|---|---|
| 单开一个脚本，不并进相册 | 2026-12-11 | 见 §2.1 |
| 名字只叫 voice，不带产品前缀 | 2026-12-12 | 见 §2.3 |
| 导航照相册做成相册式切换卡，不做常驻 tab 条 | 2026-12-12 | 见 §6.4 |
| 设置和用量是弹层，不是页面 | 2026-12-12 | 见 §6.4 |
| 五页顺序：配音 / 音色 / 音效 / 音频 / 引擎 | 2026-12-12 | 见 §6.4 |
| 手机端全屏、量宿主 `visualViewport`、用 `data-layout` 不用媒体查询 | 2026-12-12 | 见 §6.1 |
| 发音词典跟着引擎折叠块走 | 2026-12-12 | 见 §6.5 |
| 参考音频是「音色」的属性，不是人物的属性 | 2026-12-12 | 见 §6.7.4 |
| 作用域只有一种记录（角色绑定），`scope` 是它的属性 | 2026-12-12 | 见 §6.6.3 |
| 同名优先级：聊天 > 角色 > 全局 | 2026-12-12 | 见 §6.6.3 |
| 被拒密钥 10 分钟过期（**有意偏离小手机**） | 2026-12-12 | 见 §13 |
| 界面上只露 Fish，MiniMax 只留代码 | 2026-12-12 | 见 §6.5（v0.2.8 已照做：MiniMax 只在下拉里留壳子） |

---

## 13. 已经踩过的坑（别再踩）

### 13.1 voice 自己踩过的

| 坑 | 后果 | 现在的做法 |
|---|---|---|
| 构建占位符写成裸标识符 `typeof __X__` | 替换后变成 `typeof 0.1.0`，整份 bundle 语法错误 | 占位符放在字符串里、用正则判断格式（`core/build.ts`） |
| 引擎参数平铺在连接配置里 | 缓存签名要逐个字段枚举，漏一个就会「改了参数还听到旧声音」 | 统一放 `params`，签名取整块 |
| 同一句话连点两次 | 两次都排队、都计费 | `queue` 的 inflight 索引覆盖「排队中 + 运行中」 |
| 被拒的密钥永久拉黑 | 一次 429 之后这把密钥整个会话都不再用，用户手动加回来的也一直被跳过 | **有意偏离清单**：被拒状态 10 分钟过期，且 `useKey()` 会主动解除该密钥的被拒状态 |
| 面板容器 `pointer-events: none` | 面板和遮罩点不动 | 遮罩 / 面板 / toast 显式 `pointer-events: auto` |
| `vv-menu` / `vv-sheet-wrap` 漏了 `pointer-events: auto` | 账本和设置页点了打不开（点击穿透到宿主页面） | 两个弹层补上 `pointer-events: auto`（2026-12-12，见工作日志） |
| 酒馆的全局样式渗进面板 | 字体、行高被宿主改掉 | `.vv-root { all: initial }` 后再设自己的 |
| MiniMax 把错误藏在 200 里 | `base_resp.status_code = 1004` 时不换密钥，整池只有第一把在挨骂 | `decode()` 把它包成 `HttpError(401/402/429)`，密钥轮换照常生效 |
| MiniMax 的 `whisper` / `fluent` 只有 2.6 系列认 | 发给 2.8 会报参数不合法 | `gateEmotion()` 里按模型降级成 `calm` |
| 量 iframe 而不是量宿主 | 手机上面板塌成一条缝，「点了召不出界面」 | v0.2.3：`--vv-vh` 取 `hostWindow.visualViewport`，给 640px 下限 |
| 用 CSS 媒体查询判断「是不是手机」 | 媒体查询量的也是 iframe，桌面端 iframe 一窄就套手机规则 | 由宿主宽度算 `data-layout` 属性 |
| 新引擎注册后老用户看到空 params | 校验直接报「语速要在 0.5–2 之间」，得手动动一下控件才能用 | `registerConnectionFactory` 标 `stale`，下次 `getSettings()` 重新归一 |
| 亮色主题从未生效 / 音频库列表被裁 | 见 v0.2.1 修的三处 | `theme.ts` + `main.css` 令牌 |
| 文档和代码脱节 | 导航做完了文档还写「没动手」，接手的人会白做一遍 | **本文档每改一次代码就更新**（见文件头） |
| 浅色下用 `opacity` 整体压暗环境光斑 | 光斑在奶油底上等于没有，「日间没有光晕」 | 光斑浓度走 `--vv-glow-a` 两套值，浅色单独给（2026-12-12，见工作日志） |
| 光斑只有「实色 → transparent」两段渐变、而且只有 440×480 | 掉到 0 的 alpha 是线性的，边界露一圈硬边，看着「生硬」；面积又太小，就是个圆点 | 核心光 + 长尾两层叠 + 中间补过渡色 + 130px 模糊（v0.2.6，见工作日志） |
| 浅色光晕靠「加浓度」补对比 | 浓度一高就变成一块脏橙（绿蓝被压掉，比底色还暗） | 浅色改成**更淡的暖色 + 更大面积**，出来是提亮不是染色（v0.2.6） |
| 遮罩用纯黑半透明画一版 | 顶栏被压成一块灰，很难看 | 统一用 `--vv-veil` 面纱（v0.2.7）：**整屏**均匀压暗（深 16% / 浅 8%）+ 全屏模糊，尺寸跟宿主可见区走；触屏 12px |
| 用 PowerShell 的 `Get-Content \| Set-Content` 改带中文的源码 | `Set-Content -Encoding utf8` 按 ANSI 读进来，整份中文注释变乱码（`src/styles/main.css` 复现过一次） | **改源码一律用编辑器/edit 工具**；真要批量替换，用 `[System.IO.File]::ReadAllText/WriteAllText` + `UTF8Encoding($false)`，且写完 `git diff --numstat` 看行数有没有暴涨 |
| 截图时连 `127.0.0.1:5174` 那个 vite 进程 | 它给的是**旧 bundle**（bundle 头部的 build hash 对不上 `dist/version.json`），改完 CSS 截图没变化，白怀疑自己 | 用 `.shots/serve.mjs` 自己起静态服务器（5199，`Cache-Control: no-store`），截图前核对 bundle 头部的 build hash |
| 在 flex 容器里用 `flex-basis` 给横向控件定尺寸（`.vv-pick` 的 `flex: 0 1 260px`） | 窄屏下 `.vv-set-row` 会变成竖排，basis 从"宽度"变"高度"，下拉框被拉成一根 260px 高的柱子（v0.2.8 截图复现） | 横向尺寸只用 `width` / `max-width`；只在确定是横向的时候才用 basis |
| `&` 出现在指给 `node` 的参数里 | `node.cmd` 走 cmd.exe 二次解析，URL 被 `&` 截断成 `Invalid parameter - =dark` | 参数走环境变量（`.shots/cap.mjs` 读 `U` / `O` / `W` / `H` / `EXPR`） |
| 柏宝绘 `generateText({ brief })` 只替换预设里的 `{{request}}` | 预设里没写 `{{request}}` 时**正文根本没发出去**，模型只能瞎编，每次都报「正文改写、没有原样返回」 | 预设固定「system 规则 + user `{{request}}` + user 正文后要求」三条（2026-12-13，v0.4.0） |
| `fillPrompt` 把 `{{正文}}` 当未知变量替换成空串 | `annotationParts()` 再也找不到插槽，「先正文再强调」实际没生效 | `PromptVars` 里带 `正文: '{{正文}}'`（v0.4.0） |
| 隐藏楼（`is_system`）可能不在 `#chat`、或不走 messageFormatter | `<tts>` 被当 HTML 元素吃掉，textContent 里没标签，声波扫不到 | 额外扫 `.mes[is_system]` / `.mes.is_system` + 订阅 `MESSAGE_HIDDEN/UNHIDDEN` + 按原始 `mes` 兜底铺一遍（v0.4.0） |
| 给楼层按钮自己写宽高 / opacity / 圆角 | CC 和酒馆其它楼层按钮的颜色、深浅、高度、大小对不上 | CC 只挂 `.mes_button` + Font Awesome，样式全部交给酒馆（v0.4.0） |

### 13.2 复刻时一定会撞的（小手机的经验）

1. **缓存 key 的边界**：必须包含 引擎/模型/音色/情绪/格式/计费通道/参考音频，必须**排除**中转地址和密钥。小手机在 `cache.js: requestHash` 里专门处理了 Fish 的这几种情况。
2. **情绪是缓存 key 的一部分**，所以「电话/心声」必须**先从情绪里取词再进 key**（`voice-fx.js: speakable`），否则同一句会重复计费。
3. **iOS 自动播放**：点击事件里同步 `resume()`，合成回来再 `start()`。晚一步就静音。
4. **CORS**：ElevenLabs / MiniMax / Fish 直连可以；**豆包必须过转发**；自定义接口的 multipart 过不了酒馆转发。
5. **错误藏在 200 里**：MiniMax（`base_resp.status_code`）、Fish（返回 JSON 而非音频）。
6. **字段自愈**：ElevenLabs 400 要「去字段重发 + 记住」。同一家不同模型支持的字段也不一样。
7. **同名角色**：真实存在，不能假设名字唯一。
8. **标签污染**：配音标签会进总结/记忆插件的输入，要提供排除说明（`i-tts` / `i-img` / `iphonie`）。
9. **规则只发给在场角色**：否则模型会把已登记但没出场的角色当成演员（大世界卡开新聊天时最明显）。
10. **未登记角色只写规则不写名字**：同上，`state.js: modelRules` 里 `nameless` 分支。
11. **密钥在前端 = 公开**：小手机就是直连（密钥只存本地）。要做「内置后端」才有机会把密钥收在服务端。
12. **计费不可撤销**：取消请求不代表服务端不计费；缓存是唯一的省钱手段。

---

## 14. 怎么加东西

### 14.1 加一家引擎

1. 新建 `src/engines/xxx.ts`，实现 `EngineDef`：
   - `groups`：参数控件声明（界面自动生成，不用写 UI）
   - `build()` / `decode()` 必须；`voices()` / `balance()` / `validate()` / `decorate()` 按需
   - 有控件管不到的连接字段（中转之类），写 `defaults: () => ({ relay: '' })`
2. 在 `src/engines/index.ts` 里 `registerEngine(xxxEngine)`
3. 完了。引擎页会出现新卡片，默认配置自动进设置，密钥池 / 缓存 / 账本 / 并发全部自动生效。

> 按准则 §6.5，新引擎**先只注册、界面不露出**（`Engines.vue` 里加白名单），等用户点名再做 UI。

### 14.2 加一个页面

1. `src/state/app.ts` 的 `PageId` 加一项（旧页签名要在 `normalizePage()` 里给个映射，别让 `open({ tab })` 失效）
2. `src/ui/pages.ts` 的 `PAGES` 加一行（顺序就是切换卡里的顺序；没做完的加 `soon: true`）
3. `src/ui/App.vue` 的 `VIEWS` 加一行映射
4. `src/ui/` 下新建组件

设置和用量**不是**页面，是顶栏右侧图标打开的弹层（`app.sheet`），别往 `PAGES` 里塞。

### 14.3 加一种表单控件

`src/engines/types.ts` 的 `FieldType` 加类型，`src/ui/Field.vue` 加一个分支。所有引擎和设置页同时受益。
（准则 §6.3 要求下拉走底部选择器——做这个的时候顺便把 `<select>` 分支换掉。）

### 14.4 加一个对外方法

只在 `src/api.ts` 的 `VoiceApi` 里加。内部模块随时可以重排，这个对象的方法只增不改名。
加完在 §3.4 的表格里补一行。

### 14.5 让用户能自定义外观

不要在组件里写死颜色，一律用 `--vv-*` 变量；新变量加在 `styles/main.css` 的 `.vv-root`，并在 `[data-mode='light']` 里给亮色值。
**注意（v0.2.2 起改了）**：设置页的 `customCss` 输入框要删掉，改成**导入主题文件**（css / 可选 js）。
不提供在线编辑，只提供文件导入；导入的内容仍然注入在所有样式之后，可以覆盖任何 `.vv-*`。

### 14.6 改数据模型（只碰过两次：加字段、加作用域）

1. 先改 `src/core/settings.ts` 的类型 + `normalize()`（**归一必须宽容**：缺字段补默认，多余字段保留）
2. 再改 `findRole()` / `cacheKeyOf()` 里跟它相关的部分
3. 最后改界面
4. 改了 `RoleRoute` 就在 §4 的数据示例里同步

---

## 15. 测试与验证

### 15.1 本地跑生产路径（不需要酒馆）

```
dev/loader-test.html
```

真加载器 + 假酒馆。三个开关：

| 参数 | 作用 |
|---|---|
| `?frame=zero` | 模拟 0×0 的脚本 iframe（专门验证「面板塌成一条缝」那个 bug） |
| `?local=1` | 跑本地构建（`dist/`），不走 GitHub |
| 无参数 | 走远程（等同真实安装） |

另外：`npx vite` 起 dev server，配一个带 `window.SillyTavern.getContext()` 桩的页面加载 `dist/st-voice.js`。

### 15.2 每次改完必做

```bash
npm run typecheck     # vue-tsc --noEmit，必须 0 error
npm run build         # 必须成功，看 dist/version.json 的 buildHash 变了
```

### 15.3 改界面必做

1. **手机（430×900）和桌面（1280×880）各截一次图，浅色深色各一次**（4 张）
2. 手机尺寸下**必须**验：面板铺满、没有圆角、没有遮罩、顶栏四个图标都点得到
3. 桌面尺寸下**必须**验：居中浮窗、圆角、遮罩、Esc 逐层关闭（弹层 → 切换卡 → 面板）
4. 切页后再打开面板，应该还停在刚才那一页（`st-voice:ui:v1`）

### 15.4 改引擎必做

1. 空密钥 → `voiceStatus` 应该说人话（不是崩）
2. 错密钥 → 401 换下一把，被拒的 10 分钟内不再试
3. 同一句连点两次 → 只发一次请求（看 Network）
4. 缓存命中 → 不发请求、不记账（看用量弹层数字不变）
5. 中转打开 / 关闭 → 命中同一份缓存（缓存 key 不含中转）

### 15.5 手机上开不了控制台时

`window.STVoice.diag()` 里带视口三件套（self / frameElement / parent），能判断到底是 iframe 本身矮还是面板算错。
把它复制出来发给用户。

---

## 16. 改之前先做

1. 读一遍 §13 的坑
2. 动到 §6.6.3 的数据模型之前，先看 §12.1 有没有相关的待确认项
3. 用 `dev/loader-test.html?frame=zero&local=1` 跑一遍生产路径
4. 手机（430×900）和桌面（1280×880）各截一次图，浅色深色各一次
5. **改完回来更新本文**：`☐` → `☑`，改过的「现状」块重写，新坑进 §13，新决定进 §12.2

---

_最后核对：2026-12-13（v0.4.0），对照代码逐条核过。此后每次改代码都要顺手改这里。_

---

## 17. 长期要求（用户逐轮定下的口径，改东西前必看）

> 这些是**用户明确说过、以后都要照做**的规则，不是某一版的临时要求。
> 新做任何界面之前先过一遍这张表。

### 17.1 排版（v0.2.10 / §6.3 定）

| 规则 | 落地 |
|---|---|
| 标题 + 下拉框 = **同一行、占满整行**（窄屏也不拆） | `.vv-set-row.is-inline` / `.vv-set-row > .vv-pick-field` |
| 标题 + 输入框 = 可以分两行 | `.vv-set-row.is-column` |
| 布尔开关 = **强制横排**，开关贴最右 | `.vv-set-row.is-switch` |
| 保存 / 删除 / 导入这类操作键 = **默认靠右** | `.vv-chips.is-right` |
| 低频设置（语言与试听台词、合成、缓存、样式、数据、密钥、中转、参数分组）**一律折叠**，默认收起，卡头写摘要 | `.vv-card-head.is-clickable`、`.vv-group-head` |
| 按钮尽量**只放图标**，文字进 `title` / aria；有文字的按钮只留最必要的一两个 | `.vv-btn.is-icon` |

### 17.2 交互（v0.2.10–v0.2.13 定）

| 规则 | 落地 |
|---|---|
| 角色设置是**弹窗**，不是全屏页；进出要淡入+缩放，不能整块糊上来 | `.vv-modal` + `vv-modal-in` |
| 改设置**点保存才落地**（草稿编辑），试听用草稿值 | `ui/RoleEditor.vue` |
| 提示用**脚本自己画**的胶囊条，不用宿主 toastr | `.vv-toast` + `ui/App.vue` 的 `toastIcon` |
| 作用域是**一行下拉**；改归属 = **复制一份**并调整优先级（聊天更高、全局更低），原记录保留 | `ui/RoleEditor.vue` + `saveRole()` |
| 滑块旁边给**锁**，锁上拖不动，防误触 | `.vv-lock` |
| 内容区**左右滑动切页**；滑块/下拉/文本域上的横滑不接管 | `ui/App.vue` 的 `onTouchStart/onTouchEnd` |
| 下拉一律**自绘就地展开**（不玩 fixed，避免错位） | `ui/SheetSelect.vue` |

### 17.3 数据与外观（v0.2.12 定）

| 规则 | 落地 |
|---|---|
| **配色照相册**（`ST-BaiBai-Album/src/styles/main.css`），不自己发明：深色 accent `#ff9d7a`、浅色 `#c8613a`、warn 暗红 | `main.css` 令牌 |
| 新增的"会越攒越多"的数据（音色库、音效库）**一律放 IndexedDB**，不进 localStorage | `core/voices.ts`、`core/sounds.ts`，DB v3 |
| 别名可以写多个，「、」「，」「,」「;」或空格分隔 | `parseAliases()` |
| 自定义试听台词 = **台词 + 情绪**，跟着角色记录存 | `testLine` / `testEmotion` |
| 试听台词按语种各一句，取不到回落主语言 → `zh` → 第一条非空 | `testLineFor()` |
| 一键翻译用**公共翻译接口**（Google gtx），**不用 AI 模型** | `core/translate.ts` |

### 17.4 开发流程（v0.2.7 起）

| 规则 |
|---|
| **只改代码 + 构建 + 推送**，不自己截图验证；用户负责测试并反馈 |
| **逻辑有疑问就去看 `_refs/ST-iPhonie`（小手机）源码，和小手机一致即可**，不要自己发明 |
| 补齐功能时优先补 §11.8 里标注的缺口，补完回来改这张表 |
| 每次改完：`npx vue-tsc --noEmit` 必须 0 error、`npm run build` 必须过、版本号 +1、`dist/` 与 loader 一起推 |
| 推送后在对话里给一份**手动测试清单** |

### 17.5 术语（2026-12-13 定，以后照这个写）

| 阶段 | 只能说 | 不许说 |
|---|---|---|
| 标注（让文字模型往正文里写标记） | **标注台词**、**标注音效** | 标注配音、配音标注、标配音 |
| 生成（把标记变成音频） | **生成配音** | 配音生成、生成语音、请求语音 |

- 楼层悬浮卡：`标注台词`、`标注音效`、`标注台词并生成配音`、`整楼播放`（四个动作分开；不再有一个「标注台词 / 标注音效」的合并项）。
- 设置里：`自动标注`（标注阶段）→ `自动生成配音`（生成阶段）；批量动作用 `批量标注`。
- 提示词：对模型自称「台词标注器」，不叫「配音标注器」；柏宝绘里的文字预设叫 `voice 台词标注`。
- 页面名 / 功能名可以保留「配音」（切换卡里的配音页、设置里的「正文配音」是产品名，不是动作）。

### 11.8 进度核对（2026-12-12，v0.2.13）

> 用户要求：**逐条核过，做完的模块里还缺什么要重点标注**。`✅` 真做完 · `◐` 有界面有功能但缺东西 · `☐` 没做。

| 模块 | 状态 | ⚠ 已做完但**还缺**的功能 |
|---|---|---|
| 导航 / 切换卡 / 弹层 / 面纱 | ✅ | —（切换卡里不再有「建设中」） |
| 手机端全屏 + 量宿主视口 | ✅ | 惯性滚动靠浏览器默认；回弹 v0.2.21 已做（列表到顶下拉跟手 + 弹性回位） |
| 底部/自绘下拉（§6.3） | ✅ | 长列表 v0.2.21 起用 `content-visibility` 虚拟化（离屏行不参与布局/绘制） |
| **引擎页（§6.5 / §6.8）** | ◐ | ✅ 自定义渠道转正（新建 / 改地址 / 两种接口形态 / 删除），v0.2.15；⚠ **缺**：渠道没有"分组折叠"（官方与自定义已在下拉里用 scope 区分，但没做两组分别折叠）；MiniMax 仍无界面（有意）；测通不区分鉴权失败；请求预览不支持 multipart 真实编码；✅ v0.2.18 写了 ElevenLabs / MiMo / 豆包（含音色列表、余额、三家默认参数） |
| **配音页（§6.6）** | ✅ | v0.2.14 补齐：弹窗左右滑切人、顶栏「跳到…」下拉、音色库挑音色 + 顺手收藏；`生成并缓存一句` 已按用户要求删除（不再补）。覆盖关系提示仍是底部一行（可接受） |
| 作用域（§6.6.3） | ◐ | ⚠ **缺**：切换聊天后列表虽按 chatId 重算，但**没有"这条属于哪份聊天"的可读标识**（只显示档位）；删除时没有「同时删掉同名其他档」的勾选项 |
| 试听台词（§6.6.4） | ◐ | ⚠ **缺**：翻译只翻"这句台词"，**没有**「正文台词按语言批量翻」。（音色库挑音色 + 顺手收藏 v0.2.14 已接回角色页） |
| **音色页（§6.7）** | ◐ | ✅ v0.2.15 补了标签筛选、参考音频上传、导入/导出；✅ v0.4.0 起标注后没音色的角色会自动补进配音页并标「待配」，开「自动挑音色」时由 AI 从收藏库挑一个；⚠ **缺**：参考音频只存不接引擎；独占绑定只记录 |
| **音效页（§6.9）** | ✅ | ✅ v0.2.21 补了 **ElevenLabs 现场生成缺失音效（G7）**：「缺失音效」卡扫正文里标了但库里没有的名字，一键按名字生成入库；「现场生成音效」折叠卡可自己写名字 + 描述 + 时长 + 贴合度。⚠ **缺**：与朗读同步（G9）依赖正文层的播放时序；没有批量改分组 |
| **音频页（§6.10）** | ◐ | ✅ 导出已改成打一个 zip（v0.2.14）；长列表 v0.2.21 起 `content-visibility` 虚拟化。⚠ **缺**：没有"最近一条"快捷入口 |
| 设置弹层（§6.11） | ✅ | 完整主题包（css + 可选 js）只做了 css |
| 用量弹层（§6.12） | ✅ | — |
| 手势（§6.13） | ✅ | 左右滑切页（v0.2.13）+ 音频行左滑删除（v0.2.18）+ 下拉抽屉与弹性回弹（v0.2.21）；✅ v0.2.22 起长按 = 打开**行内动作卡**（试听 / 修改 / 删除），原生 confirm 与"长按=删人"都去掉了 |
| 长列表性能（§6.14） | ◐ | ✅ v0.2.16 搜索防抖 + 分页（音频 60 / 音效 40 / 音色库 60）；✅ v0.2.21 `content-visibility` 虚拟化；⚠ **缺**：事件委托、分组折叠默认只开第一组 |
| 正文层（第 2 批，§11.2） | ◐ | ✅ v0.2.19 手动楼层配音 + 音效合并 + 两个可选拓展；v0.2.20 音效白名单；v0.2.21 手动入口修复 + 批量配音；✅ **v0.2.22 协议解析全量移植（含 `i-tts`）、发送前剔标签、台词保住译文、短标签开关、提示词自动注入**。⚠ **缺**：整条播放 / 暂停续播 / 8 态 / 缓存现算状态 / 整篇朗读 / 多格式回退（见 §11.9） |
| 对外接口（§7.10） | ◐ | `apiVersion` 仍为 1，没有版本协商；没有「首次授权」弹窗 |

### 11.9 与小手机的差距清单（2026-12-12，v0.2.22 逐项核对）

> 派了 4 个只读考古任务通读 `_refs/ST-iPhonie`（播放层 / 引擎层 / UI 层 / 注入层）。下面按建议的补课顺序排。
> v0.2.22 已对齐的不再列，这里全是**还没做**的。

**引擎层** —— ✅ v0.2.23 已对齐：Fish 双通道（compat 直连 + 原生）、豆包 v3 协议、MiMo 真实 chat/completions、ElevenLabs 9 个模型 + 按模型门控 + 400 字段自愈、密钥成功前移。**还差**：
1. `MiniMax` 缺 `timbre_weights`（混合音色 ≤4）、`pronunciation_dict.tone`、`latex_read`、`subtitle_*`、`output_format=url`、流式（`stream` + `stream_options.exclude_aggregated_audio`）。
2. 自定义接口还不是模板引擎（小手机支持 url/method/body/bodyType/headers 占位符、`answer` 判定 audio/url/base64/gradio、`listUrl/listPath`、Gradio 上传、504 重试、按 set 分密钥）；我们只有 openai / fish 两种写死 body。
3. `ElevenLabs` 还缺：`eleven_v4_turbo` 的 **WebSocket** 通道（`new WebSocket` + 首帧放 key + 分片收 base64 + pcm 自封 WAV）、`optimize_streaming_latency` 的实际流式、`/v1/models` 模型目录、音色游标分页（现在只取第一页）、`ulaw_8000/alaw_8000` 的 G.711 解码接线。
4. `Fish` 还缺：参考音频（`references` ≤10 条，替代音色）、发音词典（references / inline）、`features` 行、订阅通道（MCP）。
5. 密钥仍然存在 localStorage 的 settings 里（小手机是独立 IndexedDB + 迁移 + 待写兜底），配额满会整份设置写不进去；界面上也还看不到"这把被拒过"。

**播放层** —— ✅ v0.2.24 已对齐：整楼播放（队列 + 播完自动下一句 + 暂停/继续/停止）、旁白（系统朗读 / 「旁白」角色、≤220 字切段、剔掉图片与音效标签）、`unbound`/`paused` 两态、`ready` 从**缓存**现算、音效在"上一句结束→本句开始"之间播。**还差**：
8. 播放中**预读下一句**（现在是一句生成完才播下一句，没有 ahead 预生成）；中断后从断点**续播**（现在停下就从头再来）；进度显示（第 n/m 句）。
9. `waiting` 态（等用户去选音色）没有：现在 `unbound` 只会提示，不会停在那一句等你选完继续。
10. 单条"太长"自动切半重试（最多递归 4 层再拼回）；我们直接报"超过 20000 字"。
11. 整篇朗读还缺：跳过小剧场/状态栏/`<details>` 的**可配置排除表**（现在是硬编码一小串）、`<content>/<正文>` 只读其中的 body 规则、系统朗读的语速档与声音选择。
12. 声波用真电平驱动（`decodeAudioData` + 峰值回落），我们纯 CSS 动画（只是能关掉）。

**音效层** —— 部分：音效已跟朗读走、`<ambience>停</ambience>` 有淡出、bed/dot 会挑名字下的版本。**还差**：
13. bed 的**无缝 crossfade**（现在是 loop + 停下淡出）；dot 的随机 pan；切聊天自动恢复新聊天最后的氛围音；"无语音朗读"时按字数节奏播（现在只有配音路径会播）。
14. 缺声音要带 `type/count/describe` 并给三个动作（上传 / 让 ElevenLabs 做 / 不要了）；生成参数还差 `count 1–4`、按 tier 灰格式、积分估算（40/秒）、"留下"式 takes。
15. ~~心声 / 电话的播放期音效链（`voice-fx` 的滤波/混响），且情绪里的「心声/电话」在送引擎前要剥掉。~~ ✅ v0.3.9 已做：`core/voiceFx.ts`（心声放慢 + 低通 + 降增益 + 静音垫；电话窄带 + 中频 + 轻微破音），在 `synthesize()` 生成阶段处理；情绪前缀在送引擎前剥掉，`effect` 进缓存 key。

**注入层** —— ✅ v0.2.24 已对齐：事件驱动 + 40ms 节流、`knownFormats` 多格式回退、每楼 lint 出口（红色小条）、`{{语言}}`、`KEEP_REPLY`。**还差**：
16. 前端美化卡的两段式注入（私用区标记 → 卡片正则 → 换声波）：现在撞上美化卡会漏掉那一楼的声波。
17. ~~`voice-plan` 的"只插不改"（模型回「原句 ⇒ 台词」再按锚点插回，匹配不到就丢）~~ ✅ v0.4.0 已做：提示词只让模型输出「原句 ⇒ 标签」，`applyPlan()` 按原句精确匹配插回；`scope`（状态栏 / 小剧场里的引号话不该当台词）还没做。
18. 提示词里"错误示例 / 正确示例"占位符（`{{错误示例}}`/`{{正确示例}}`），以及按在场角色只取各自引擎的规则段（现在四段全发）。
19. 预设多套（小手机可以存多份台词格式+注入位置），我们只有一套格式 + 一组块。（匹配不到就丢）；我们是"整楼重写 + 抽查 3 句"。还有 `scope`（状态栏/小剧场里的引号话不该当台词）。

**UI 层**
21. 角色：每引擎一套 `bindings`（切引擎再切回来音色/模型/语速都恢复）、语速「跟随引擎/自定义」、按角色卡分组 + 拖排序、多选批量、左滑行内动作、待配音 pending 流程（v0.2.22 已加搜索与计数 chips）。
22. 「配音方式」三档（正文里顺手写 / 回复后单独配音 / 手动给楼层配音）；我们现在是"手动 + 两个可选拓展"。
23. ~~自动挑音色：小手机是**让文字模型从候选池里挑**（带理由、可不选、池里没有就去搜引擎音色库、结果标"自动挑的"），我们是确定性打分。~~ ✅ v0.4.0 已改成 AI 从**收藏音色**里挑（`编号｜理由`，标 `autoVoice` + `autoReason`）；还没做池子没有时去搜引擎音色库。
24. 设置里缺：sfx/ambience 两个音量推子、声波动效开关、隐藏正文按钮、台词小窗、缓存面板。
25. 音效页缺：批量多选、拖拽分组、按场景自动归类（141 个内置名的映射表）、音效包导入导出、名字详情页（改名=改所有自己的版本）、缺声音的三个动作。

**已知语义冲突（改代码前先对齐）**：`volume`（引擎参数 → 已是播放增益 ✅）、`strength`（light/heavy → 已是 轻/重 ✅）、`layer`（sfx 也有 → 已清 ✅）、`key`（role|emotion|text vs 请求哈希：**仍是两套**，状态灯用内存 key、缓存用请求哈希）、`enabled`（共用 storyVoice vs sounds.enabled）、"配音"按钮（标注 vs 标注+预热）。

### 11.10 换设备 / 迁移（回答"旧 iPhone 的数据能不能复用"）

**能，但要经过一次"导出→导入"**：数据（密钥、音色、音效、已生成的音频）存在**那台设备的浏览器**里（localStorage + IndexedDB），换设备/换浏览器不会自动跟过来，跨设备也读不到。
v0.2.23 起做法：

1. **旧 iPhone**：打开 voice，设置 → 数据 → 「导出全量备份」，得到一个 `voice-backup-<日期>.zip`（里面是设置/角色/提示词/规则 + 音频缓存 + 音效库 + 音色收藏）。把它用 AirDrop / 微信 / iCloud 传到新设备。
2. **新设备**：设置 → 数据 → 「导入全量备份」，选那个 zip。合并式导入：同 key / 同 id 跳过，不会覆盖新设备已有的东西。
3. 只想搬**设置**（密钥 / 角色 / 引擎参数）时，用「导出设置 / 导入设置」那个 `.json` 就够了，体积小得多。

⚠ 前提：旧设备上的 voice 版本要能导出（v0.2.23 才有全量备份）。如果旧 iPhone 上还是更老的版本，两条路：
- 先在旧 iPhone 上用「热更新 → 现在更新」升到最新版（设置 → 数据），再导出；
- 或者老版本也能导的：设置 → 导出设置（json，含密钥/角色）+ 音效页逐个导入音频 + 音频页「导出」（zip，只有音频）。

**如果旧 iPhone 上用的是小手机（ST-iPhonie）**：v0.2.24 起设置 → 数据里多了一个「**导入小手机备份**」，直接读小手机导出的 `.json`，字段映射如下（都是宽容映射，缺的字段跳过、有的就搬）：

| 小手机 | 我们 | 说明 |
|---|---|---|
| `data.settings.routes[]` | `roles[]` | `name/alias/voice/model/language/speed/volume/testLine` 照搬；`engine` 的 `mini→minimax`、`eleven→elevenlabs`；作用域默认落「全局」 |
| `data.settings.presets[0].format` | `general.dialogueFormat` | 只有编译得过才用（`<tts>` 和 `<i-tts>` 都认） |
| `data.settings.general.*` | `general.*` | `shortTags / defaultLanguage / voiceEnabled→storyVoice / stripVoice / voiceExample / cacheEnabled / sfxVolume / ambienceVolume` |
| `data.references[]` | 音色收藏（IDB `voices`） | 参考音频（`$blob`）解出来，`source:'reference'`，带 `refAudio` |
| **`data.favorites[]`（收藏的语音）** | **音频缓存（IDB `audio`）** | 小手机的 favorites 是**音频**：`{role,text,engine,model,voice,blob}`。用 `peekKey()` 按我们的规则重算缓存 key；算不出用 `ip_<id>` 兜底；`favorite:true`（不会被淘汰），原 key 记 `meta.legacyKey` |
| `data.sounds[]` | 音效库（IDB `sounds`） | `type` 里的 `ambience`/`bed`/`dot` → `kind`/`layer`；`strength` 的 `light/heavy` 或 `轻/重` 都认；ElevenLabs 来源 → `source:'eleven'`；`seconds/describe/group` 照搬 |
| `data.keys[]` | 引擎连接里的 `keys` | 明文数组才搬；**加密导出**（`{sealed:…}`）会明确提示"需要在新设备重新填一次" |

旧的**音频缓存**（没收藏的那些）不搬：小手机的备份部件里根本没有缓存这一项。
