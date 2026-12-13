# voice · 交接文档（给下一位 AI）

> **快照时间**：2026-12-13 · **版本** `0.4.0` · **commit** `e32c124` · **origin/main** 已同步 · 工作树干净。
> **这是一份只读快照，不要在这里追加内容。** 唯一权威文档是 [`WORK.md`](WORK.md)；下次改完代码请更新 `WORK.md` 的工作日志 / §0 / §13，而不是改这份文件。
> 读这份的顺序：本文件 → `WORK.md` §0 → §6 准则 → §7 里带 `◐` 的条目 → `WORK.md` 最近两条工作日志。

---

## 1. 30 秒接手

- 这是一个**酒馆助手全局脚本**（不是扩展）：`window.STVoice` 对外，相册「留声」、正文声波、任何第三方都通过它合成音频。
- 当前主要功能：Fish / ElevenLabs / MiniMax / MiMo / 豆包 + 自定义渠道、角色音色、缓存、账本、密钥池、并发、音效库、音频库、热更新、全量备份。
- 这一轮（v0.4.0）刚动过：**楼层按钮、标注提示词与插回算法、在场角色规则、自动建角色 / 自动挑音色、生成进度、隐藏楼声波**。
- 构建产物在 `dist/`，加载器 JSON 在 `loader/`；**只推源码不推 dist 等于没发布**（§3.6）。
- 本机 PowerShell 禁止 `npm.ps1`：命令一律用 **`npm.cmd`**。

---

## 2. 当前状态（先看这个，别重复踩）

| 项目 | 状态 |
|---|---|
| 版本 / build | `0.4.0` / `ece70ddd638120de`；bundle 405.0 KiB |
| 工作树 | 干净，`main` = `origin/main` = `e32c124` |
| `vue-tsc --noEmit` | 0 error（最后一次） |
| `npm.cmd run build` | 通过（最后一次） |
| 真机酒馆测试 | **没有**。只做了 Chrome headless 的预览页 + 假柏宝绘接口的脚本测试 |
| 隐藏楼声波 | 代码层加了三重兜底，**没在真实酒馆确认过** |
| CC 按钮外观 | 只改了 CSS 让它走酒馆原生 `.mes_button`，**没在真实聊天里比对过深浅 / 大小** |
| 自动挑音色 | 代码通了，**没花真实 API 额度跑过**；只从收藏音色库挑 |
| 心声 / 电话 DSP | 代码在生成阶段做，**没有实际听过效果**（浏览器不支持时会原样播放） |

---

## 3. 这一轮改了什么（按数据流）

### 3.1 楼层：只留一个 CC

- `core/story.ts` 的 `ensureMessageButtons()` 只创建 `.vv-floor-btn`（`class="mes_button vv-floor-btn"` + `fa-closed-captioning`）。
- 旧的 `.vv-mes-voice`、`.vv-mes-play`（文字按钮「配音」「整楼」）**创建逻辑与 CSS 都删了**；升级后残留由 `removeLegacyFloorButtons()` 清掉。
- CC 点开是 4 个动作：`标注台词` / `标注音效` / `标注台词并生成配音` / `整楼播放`。
- 标注 / 播放状态挂在 CC 的 `title`、`data-vv-tagged`、`data-vv-playing`、`data-vv-busy` 上，不再改按钮文字。
- **不要**再给 CC 写死宽高 / 透明度 / 圆角：之前就是 `24×24 + opacity .6 + radius 7px` 导致和酒馆按钮不一致；现在样式交给原生 `.mes_button`。

### 3.2 标注：只输出台词行 / 音效行

核心文件：`core/model.ts`、`core/protocol.ts`、`core/prompts.ts`。

```
annotateReply(正文)
  → annotationRules(正文)       promptVars(正文) 只取在场角色（名字 + 语种）→ 默认引擎写法 + 特殊引擎写法 + PLAN_CONTRACT
  → ensurePreset()              柏宝绘文字预设：system(规则) + user({{request}} = 正文) + user(正文后的要求)
  → generateText({ brief: 正文切片 })
  → applyPlan()                 模型回「原句 ⇒ 标签」，按原句精确匹配插回
  → ensureSpeakerRoles()        补角色 + 可选 AI 挑音色
```

**最重要的根因（别再改回去）**：柏宝绘 `generateText({ brief })` **只替换预设里的 `{{request}}`**，不会自己把 brief 当 user 消息发出去。预设里没 `{{request}}` 时，正文根本没发给模型，模型只能瞎编，于是报「正文改写、没有原样返回」。
现在 `annotationEntries()` 固定三条 entry；`{{request}}` 在 user 条目里。

其他关键点：

- `PLAN_CONTRACT`（`core/prompts.ts`）会硬追加到 system 末尾，即使用户在提示词页把输出要求改回旧写法，也仍然要求只输出行。
- 模型允许输出：
  - `正文原句 ⇒ “译文”<tts>角色|情绪|原文</tts>`
  - `正文原句 ⇒ <sfx>名字|轻</sfx>` 或 `<ambience>名字</ambience>`
- `applyPlan()` 的匹配顺序：精确原句 → 去掉句末标点 → 唯一引号内容（空白归一）。匹配不到会跳过并计入 `unmatched`，楼层 toast 会提示，**不要**退化成整楼替换。
- 音效锚点如果落在 `<tts>` 文本里，会被挪到 `</tts>` 之后插入，避免插坏标签。
- 模型只回 3 段 `<tts>` 时，`voicedOf()` 会按当前台词格式补出 `{译文}`。
- 长楼按 ≤3500 字切块多次请求；柏宝绘 brief 上限 4000 字，不要硬塞。
- `{{正文}}` 插槽必须靠 `PromptVars.正文 = '{{正文}}'` 保住；否则 `fillPrompt` 会把它当未知变量删空。**这个坑刚修过。**

### 3.3 在场角色与规则

- `prompts.ts: roleTable()` **只输出 `名字：语种`**，不写引擎 / 模型。
- `speakersIn()` 用角色名 / 别名在正文里找在场的人；一个都没命中才回退全部角色。同名多档只取一条。
- `promptRules.ts: rulesFor()`：先按在场角色里**最常用的引擎**写一份 `【默认写法 · …】`；只有某人单独用了别的引擎 / 模型时，才追加 `【TA 的专门写法 · …】`。
- `RULE_TITLES.style` 仍存在（提示词页的 `朗读风格` 块），但**设置页不显示朗读风格**（用户要求）。

### 3.4 角色：自动补 + 自动挑音色

- `RoleBinding` 新增可选字段：`needsVoice`、`autoVoice`、`autoReason`；`normalizeRole()` 会保留。
- `GeneralSettings.autoVoice` 是**设置里的开关**，和 `RoleBinding.autoVoice` 同名但不是一个东西，改的时候别看错。
- 标注后 `ensureSpeakerRoles()`：
  - 没登记 → 新建（`scope` 按当前角色卡：有卡 `role`，否则 `global`；`voice: ''`、`needsVoice: true`）。
  - 已有但没音色 → 标 `needsVoice: true`。
  - 配音页行上显示「待配」；编辑页顶部有提醒；用户配好音色保存后 `Roles.vue` 会清掉。
- 设置开着 `autoVoice` 时，`autoPickRoles()` 再调一次柏宝绘（独立预设 `voice 挑音色`）：
  - 候选 = `listFavorites()` 的收藏音色，按语种优先过滤，最多 60 个；标签含 `[engine] 名字 · 语种 · 性别 · 年龄 · 标签 · 备注`。
  - 模型只回 `编号｜理由` 或 `无`；写回 `engine/voice/model`、`autoVoice: true`、`autoReason`、`needsVoice: false`。
  - **收藏库为空时不会去搜引擎音色库**，只提示并保持「待配」。
  - 现在没有「重新挑」按钮；要重新挑只能手动改音色，或在代码里再调 `pickVoiceWithAI`。

### 3.5 进度

- 标注开始时 toast：`正在标注台词…` / `正在标注音效…` / `正在标注台词…标完会生成配音`。
- `annotate-play` 标完后 `prefetchLines()` 每完成一句更新楼层尾的 `.vv-mes-progress`：
  `生成配音 3/12` → 完成 `生成配音完成 12/12`，5 秒后移除。
- 这是**文字**，不是按钮；不要再加一个楼层按钮。

### 3.6 隐藏楼声波

可能原因（代码层判断）：隐藏楼不在 `#chat` 的可见列表里；或者渲染时不走 `messageFormatter`，`<tts>` 被当 HTML 元素吃掉，`.mes_text` 的 `textContent` 里完全没有标签，DOM 扫描扫不到。

现在做了三件事：

1. `decorateAll()` 额外扫 `.mes[is_system="true"] .mes_text` 和 `.mes.is_system .mes_text`。
2. 订阅 `MESSAGE_HIDDEN` / `MESSAGE_UNHIDDEN`，事件后再补画一次。
3. `forceRawWaves()`：隐藏楼有标签、但 DOM 里没有标签文本时，按 `message.mes` 原始文本自己铺一遍（**只对隐藏楼触发**）。

**限制**：`forceRawWaves()` 会铺纯文本，隐藏楼原有的 markdown / 斜体 / 引用会丢；而且如果 `<sfx>` 也被当 HTML 元素吃掉，它只补声波、不补音效按钮。真机上如果还是不行，先确认是哪一种 DOM 情况，再决定是否要保留排版。

---

## 4. 已验证 / 未验证

### 已验证

- `npm.cmd run typecheck` 0 error。
- `npm.cmd run build` 通过，`dist/version.json` = 0.4.0 / `ece70ddd638120de`。
- 用 esbuild 单独打包 `protocol.ts` 测过：
  - 3 段 / 4 段、`<tts>` / `<i-tts>`、配对 / 自由格式；
  -「原句 ⇒ 标签」+「原句 ⇒ sfx」插回顺序（sfx 在 `</tts>` 后）；
  - 只标台词 / 只标音效的模式过滤；
  - 重复原句、匹配不到时 `unmatched`。
- 用假柏宝绘接口跑过 `annotateReply()`：预设确实生成 3 条 entry（system / user `{{request}}` / user 输出要求），正文进入 `{{request}}`，两行台词都能插回。
- 用 Chrome headless + `dev/preview.html?mode=dark` 打开过：
  - `window.STVoice.version` = 0.4.0；
  - 提示词页 10 块、预览 system 里只有 `林晚：zh`（无引擎 / 无模型），user 里有样文；
  - 设置页「外观 → 正文配音」顺序正确，展开后能看到「自动标注 / 自动生成配音 / 自动挑音色」，规则列表里**没有**朗读风格。

### 未验证（下一位优先补）

1. **真实酒馆**里的隐藏楼（`/hide`）是否真能出 CC / 声波；`forceRawWaves` 是否触发、排版是否可接受。
2. **真实聊天**里的 CC 外观：深色 / 浅色 / 手机 430×900 下与其它 `.mes_button` 是否同高同色。
3. 真实柏宝绘 `generateText` 一次完整标注：模型是否稳定输出 `⇒` 行；服务端请求里是否能看到 user = 正文。
4. 自动挑音色的真实 API 调用、候选排序、写回后 `needsVoice` 是否清掉。
5. 心声 / 电话的实际听感（放慢 / 降增益 / 窄带）。
6. 长楼切块（>3500 字）多请求是否都能拼回；`unmatched` 是否会误报。

---

## 5. 下一位建议的下一步

按优先级：

1. **真机验证第 4 节的 1–4 条**，先修隐藏楼和 CC 外观，再动提示词。
2. 隐藏楼兜底如果排版损失明显：改成「按原始 HTML 保留排版、只替换标签文本节点」，不要直接 `innerHTML = escape(raw)`。
3. 给自动挑音色补：
   - 角色行 / 编辑页一个「重新挑」按钮；
   - 收藏库没有合适音色时，按引擎搜音色库（参考小手机 `core/auto-voice.js` 的 `searchRequest/parseSearch`）；
   - 候选里带上引擎名而不是 `[fish]` 这种 id。
4. `core/autoVoice.ts` 是旧的确定性打分器，**现在没有任何地方调用**；要么删掉，要么作为「AI 挑失败」的兜底，别让它继续误导搜索。
5. `pickVoiceWithAI` 的 `ensurePreset()` 会覆盖同名预设 `voice 挑音色`；如果以后想让用户改挑音色提示词，需要像标注提示词一样做成可编辑块。
6. 评测「只标注音效」时 `annotateMessage` 仍会把整楼正文走一遍 `applyPlan` / `writeBack`（只插音效、不改原文），如果原文很长，注意 `stripTags` / 原有台词是否被保留。
7. 真机上确认「朗读规则 / 朗读风格 红色」问题。代码和 Chrome 预览里都没有给它们加红色（设置页规则标题是中性灰、提示词页标题是正常文字色，源码也没有 `is-danger`）；如果用户仍看到红色，先要截图 / 确认页面，再查 `customCss`、浏览器拼写检查、旧 bundle，不要凭感觉改配色。

---

## 6. 跑起来 / 验证命令

```powershell
# 本机 PowerShell 禁止 npm.ps1，必须用 npm.cmd
npm.cmd run typecheck
npm.cmd run build
Get-Content dist\version.json
```

本地预览（如果 5199 没被旧进程占用）：

```powershell
node .shots/serve.mjs          # 静态服务器，默认 5199
# 另一个窗口：用 Chrome headless 打开 dev/preview.html
# 参考 .shots/cap.mjs（截图） / .shots/eval.mjs（执行表达式）
```

如果 5199 被占用，先查是不是上次遗留的静态服务器；**不要**再起一个换端口，容易截到旧 bundle。用 `dist/st-voice.js` 第一行的 build hash 和 `dist/version.json` 对上再测。

---

## 7. 用户硬规则（改之前先看）

来自 `WORK.md` §17 / 本轮口述：

- **楼层只留一个 CC 按钮**，不要「整楼」「配音」文字按钮；CC 外观必须跟酒馆原生按钮一致。
- 标注阶段说「标注台词 / 标注音效」，生成阶段说「生成配音」；不要混。
- 提示词只让模型输出**行**，不要重写正文；代码按**完全一样的对白**匹配。
- 「朗读规则 / 朗读风格」是普通提示词块，可开关可改，不要红色错误态。
- 设置页：外观一行、正文配音紧随其后、声波律动是挂声波按钮的二级、没有朗读风格。
- 改每个文件前先完整读；**不要用脚本删 DOM 片段**（之前把 `SettingsView.vue` 切坏过三次）。
- 构建后要同时提交 `src/` + `dist/` + `loader/voice-loader.json` + `package.json` 版本；**只在最后推一次**，不要中途推。
- 文档只写 `WORK.md`；本文件只是只读交接快照，不要在这里续写。

---

## 8. 关键文件清单（这一轮）

| 文件 | 这一轮的作用 |
|---|---|
| `src/core/model.ts` | 柏宝绘 presets / `{{request}}` 正文条目 / 切块 / `annotateReply` / `pickVoiceWithAI` |
| `src/core/protocol.ts` | `parsePlanRows` / `applyPlan` / 原句匹配 / 音效锚点 / 3–4 段解析 |
| `src/core/prompts.ts` | 新出厂提示词 / 输出契约 / 在场角色表 / `{{正文}}` 插槽 |
| `src/core/promptRules.ts` | 默认引擎 + 特殊引擎规则注入 |
| `src/core/story.ts` | CC / 楼层菜单 / 标注流程 / 角色补齐 / 进度 / 隐藏楼兜底 |
| `src/core/settings.ts` | `autoVoice` 开关、`needsVoice/autoVoice/autoReason` 字段 |
| `src/ui/SettingsView.vue` | 自动挑音色开关、批量标注、规则列表 |
| `src/ui/Prompts.vue` | 样文预览、`{{正文}}` 说明 |
| `src/ui/Roles.vue` | 「待配」/「自动挑的」徽章、保存时清标记 |
| `src/ui/RoleEditor.vue` | 待配音提醒 |
| `src/state/app.ts` | `normalizePage('prompts')` 修好 |
| `src/styles/main.css` | 删旧楼层按钮样式、CC 交还原生、进度文字 / lint |
| `WORK.md` | 权威文档；v0.4.0 工作日志 + §5.1 标注流程 + §13 新坑 |
