# voice 架构说明

> 给接手的人（或下一个 AI）看的。读完这一份就知道文件在哪、为什么这样分、下一步往哪加。
> 复刻范围与「去哪里抄」见上一级的 `TTS复刻清单.md`；本文只讲**这个工程本身**。
> **动 UI 之前先读 `DESIGN-RULES.md`**——那份是产品约束（手机端全屏、高频/低频分级、控件自绘、
> 角色三级作用域、渠道分组），和本文冲突时以它为准。

## 1. 它是什么

独立的**语音端**：一个酒馆助手全局脚本，内置多家 TTS 引擎、角色音色绑定、音频缓存、用量账本、密钥池与并发调度。
相册的「留声」、以后的正文配音、任何第三方脚本都通过 `window.STVoice` 调它，自己不碰网络和缓存。

命名约定（2026-12-12 定）：文件夹、仓库、脚本文件、接口、存储名一律只叫 voice，**不带任何产品前缀**——
仓库 `cone97218-alt/voice`、脚本 `dist/st-voice.js`、接口 `window.STVoice` / `window.STVoiceLoader`、
设置 `localStorage['st-voice:settings:v1']`、数据库 IndexedDB `st-voice`。以后新增的名字也照这个来。

- 引擎：**Fish Audio**（原生 `/v1/tts` 与 OpenAI 格式中转两种形态）、**MiniMax**（`/v1/t2a_v2`，hex 解码，情绪走 `voice_setting.emotion`）。
- 并发调度是自己写的（小手机没有并发概念），见 `src/core/queue.ts`。
- UI 与相册同一套视觉语言（CSS 变量 `--vv-*`），并开放自定义样式给用户。

## 2. 工作目录

```
voice/
├─ package.json            名称 st-voice；脚本 dev / build / typecheck
├─ vite.config.ts          IIFE 单文件库构建（name = STVoice）
├─ tsconfig.json           strict；@/* → src/*
├─ scripts/build.mjs       构建：vite → CSS 内联 → 计算 buildHash → 写 dist/version.json 和 loader/voice-loader.json
├─ loader/loader.js        酒馆助手里装的「远程加载器」（本地缓存启动 + 多镜像校验热更新）
├─ loader/voice-loader.json 构建生成，直接导入酒馆助手即可
├─ docs/ARCHITECTURE.md    本文
└─ src/
   ├─ main.ts              入口：挂载、暴露 window.STVoice、扩展菜单入口、热更新时的实例清理
   ├─ api.ts               对外接口的唯一来源（VoiceApi）
   ├─ core/                ★ 与界面无关的能力，任何一层都可以 import
   │  ├─ build.ts          构建期常量（版本、build hash）
   │  ├─ env.ts            宿主环境（酒馆跑在 window.parent）
   │  ├─ settings.ts       设置的唯一真相（localStorage）；出厂配置登记
   │  ├─ keys.ts           密钥清洗 / 校验 / 打码
   │  ├─ http.ts           请求：超时 + 取消 + 酒馆 /proxy/ 兜底 + 状态码人话
   │  ├─ audio.ts          字节 → 可播 Blob（PCM 封 WAV、G711、hex/base64）
   │  ├─ hash.ts           缓存 key 的计算（什么参与、什么不参与）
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
   │  └─ theme.ts          皮肤旋钮 → CSS 变量；customCss 注入
   ├─ ui/                  Vue 组件
   │  ├─ App.vue           外壳：顶栏（小图标切换卡 + 大标题 + 右侧图标）+ 内容区 + 弹层 + toast
   │  ├─ pages.ts          切换卡里的五个页面（顺序、图标、副标题、是否"建设中"）
   │  ├─ PageMenu.vue      点顶栏小图标弹出的居中切换卡（照相册的 ViewMenu）
   │  ├─ Placeholder.vue   还没做的页面占位（音色 / 音效）
   │  ├─ Engines.vue       引擎页（卡片由 EngineDef.groups 自动生成）
   │  ├─ Roles.vue         配音页（挂的还是旧"角色页"的形态，见 DESIGN-RULES §5）
   │  ├─ Library.vue       音频页：缓存历史（收藏 / 批量导出还没做）
   │  ├─ Usage.vue         用量弹层：累计 + 按天按引擎
   │  ├─ SettingsView.vue  设置弹层的内容（还是旧的那一套）
   │  ├─ Field.vue         通用字段控件（所有表单一格都是它）
   │  └─ format.ts         字节/时间/摘要格式化
   └─ styles/main.css      设计令牌与全部样式（--vv-*）
```

带 ★ 的是最该先读的五个文件。

## 3. 数据长什么样

全部存在 `localStorage['st-voice:settings:v1']`，音频和账本在 IndexedDB `st-voice`。

```jsonc
{
  "version": 1,
  "general": { "theme": "system", "accent": "#ff9d7a", "radius": 26, "density": "comfy",
               "defaultLanguage": "zh", "concurrency": 2, "timeoutMs": 60000,
               "proxyFallback": true, "cacheEnabled": true, "cacheLimitMB": 200, "customCss": "" },
  "connections": {
    "fish": { "keys": ["…"], "current": 0, "model": "s2.1-pro", "relay": "", "relayApi": "fish",
              "params": { "speed": 1, "volume": 0, "format": "mp3", "sampleRate": 44100, "…": "…" } }
  },
  "roles": [ { "id": "role_x", "name": "柏宝", "engine": "fish", "model": "", "voice": "<音色 id>",
               "language": "zh", "volume": 1 } ]
}
```

约定：**连接配置里只有 `keys / current / model`（以及引擎自己的 `relay` 之类）是平级字段，所有"影响声音的参数"都放在 `params` 下**，并且每一个都必须对应 `groups` 里声明的一个控件。这样缓存签名可以统一取 `params` 整块。

## 4. 请求是怎么走完的

```
synthesize({ role, text, emotion })
  → findRole()                      没有角色就直接给 engine + voice
  → engine.build(conn, req, key)    引擎只负责"拼出要发的请求"
  → cacheKeyOf()                    引擎/模型/音色/情绪/文本/格式/采样率/params 参与；密钥、中转不参与
  → cacheGet()  命中直接返回
  → queue.submit()                  同 key 合并；按引擎限流；优先级高的先走
      ↳ 逐个密钥发请求               401/402/403/429 换下一个密钥（被拒 10 分钟）；5xx / 网络错误不换
      ↳ engine.decode()             特殊返回格式在这里解
      ↳ toBlob()                    PCM 封 WAV、G711 解码
  → ledgerVoice() + cachePut()      只在新生成时记账
```

试听 `audition()` 是同一条路的精简版：不排队、不落缓存、不记账。

## 5. 怎么加东西

### 加一家引擎
1. 新建 `src/engines/xxx.ts`，实现 `EngineDef`：
   - `groups`：参数控件声明（界面自动生成，不用写 UI）；
   - `build()`：必须；`decode()` / `voices()` / `balance()` / `validate()` / `decorate()` 按需；
   - 如果有控件管不到的连接字段（中转之类），写 `defaults: () => ({ relay: '' })`。
2. 在 `src/engines/index.ts` 里 `registerEngine(xxxEngine)`。
3. 完了。设置页会出现新卡片，默认配置自动进入设置，密钥池 / 缓存 / 账本 / 并发全部自动生效。

### 加一个页签
1. `src/state/app.ts` 的 `PageId` 加一项（旧页签名要在 `normalizePage()` 里给个映射，别让 `open({ tab })` 失效）；
2. `src/ui/pages.ts` 的 `PAGES` 加一行（顺序就是切换卡里的顺序；没做完的加 `soon: true`）；
3. `src/ui/App.vue` 的 `VIEWS` 加一行映射；
4. `src/ui/` 下新建组件。

设置和用量**不是**页面，是顶栏右侧图标打开的弹层（`app.sheet`），别往 `PAGES` 里塞。

### 加一种表单控件
`src/engines/types.ts` 的 `FieldType` 加类型，`src/ui/Field.vue` 加一个分支。所有引擎和设置页同时受益。

### 加一个对外方法
只在 `src/api.ts` 的 `VoiceApi` 里加。内部模块随时可以重排，这个对象的方法只增不改名。

### 让用户能自定义外观
不要在组件里写死颜色，一律用 `--vv-*` 变量；新变量加在 `styles/main.css` 的 `.vv-root`，并在 `[data-mode='light']` 里给亮色值。
**注意（v0.2.2 起改了）**：设置页的 `customCss` 输入框要删掉，改成**导入主题文件**（css / 可选 js）。
不提供在线编辑，只提供文件导入；导入的内容仍然注入在所有样式之后，可以覆盖任何 `.vv-*`。

## 6. 构建与安装

```bash
npm install
npm run typecheck     # vue-tsc
npm run build         # → dist/st-voice.js + dist/version.json + loader/voice-loader.json
```

装进酒馆：把 `loader/voice-loader.json` 导入酒馆助手（它会从 GitHub 拉取 bundle 并热更新）。
**仓库是 `cone97218-alt/voice`（公开——加载器用到的几个镜像源都要求仓库公开）。**
发布的完整动作：改 `package.json` 的版本号 → `npm run build` → 把 `dist/` 和 `loader/voice-loader.json` 一起提交并推送；
加载器按 `version.json` 里的版本号和 buildHash 决定要不要更新，所以**只推源码不推 dist 等于没发布**。
换仓库只需要改加载器里的 `OWNER / REPO / BRANCH` 三行。

本地预览（不需要酒馆）：`npx vite` 后用一个带 `window.SillyTavern.getContext()` 桩的页面加载 `dist/st-voice.js` 即可。

## 7. 已经踩过的坑（别再踩）

| 坑 | 后果 | 现在的做法 |
|---|---|---|
| 构建占位符写成裸标识符 `typeof __X__` | 替换后变成 `typeof 0.1.0`，整份 bundle 语法错误 | 占位符放在字符串里、用正则判断格式（`core/build.ts`） |
| 引擎参数平铺在连接配置里 | 缓存签名要逐个字段枚举，漏一个就会"改了参数还听到旧声音" | 统一放 `params`，签名取整块 |
| 同一句话连点两次 | 两次都排队、都计费 | `queue` 的 inflight 索引覆盖"排队中 + 运行中" |
| 被拒的密钥永久拉黑 | 一次 429 之后这把密钥整个会话都不再用 | 被拒状态 10 分钟过期 |
| 面板容器 `pointer-events: none` | 面板和遮罩点不动 | 遮罩 / 面板 / toast 显式 `pointer-events: auto` |
| 酒馆的全局样式渗进面板 | 字体、行高被宿主改掉 | `.vv-root { all: initial }` 后再设自己的 |
| MiniMax 把错误藏在 200 里 | `base_resp.status_code = 1004` 时不换密钥，整池只有第一把在挨骂 | `decode()` 把它包成 `HttpError(401/402/429)`，密钥轮换照常生效 |
| MiniMax 的 `whisper` / `fluent` 只有 2.6 系列认 | 发给 2.8 会报参数不合法 | `gateEmotion()` 里按模型降级成 `calm` |
| 被拒密钥的状态"要维持整个页面生命周期" | 一次 429 之后这把密钥本会话都不能用，用户手动加回来的也一直被跳过 | **有意偏离清单**：被拒状态 10 分钟过期，且 `useKey()` 会主动解除该密钥的被拒状态 |

## 8. 还没做的

**引擎**：ElevenLabs / MiMo / 豆包 / 自定义接口模板 —— **只留接口，不做 UI**（用户只用过 Fish）。
当前引擎页应该按引擎折叠、默认收起；渠道分「官方」和「自定义渠道」两组，不要平铺混在一起。
**现状与这条不符**：`Engines.vue` 是平铺的、参数分组默认展开第一组，MiniMax 的卡片也露在界面上。

**界面（2026-12-12 对照代码核对）**：导航（顶栏 / 切换卡 / 弹层 / 记住当前页）和用量弹层**已经做完**；
音色、音效两页是 `Placeholder` 占位；设置弹层挂上了但内容还是旧的（主题色 / 圆角 / 密度 / 自定义 CSS 都还在）。
逐节状态见 `DESIGN-RULES.md` 每节标题后的标记。

**功能**（2026-12-12 用户逐条核对后确认还没做）：

- 音色库（列引擎下全部音色、试听、收藏）—— 整页未开始
- 角色三级作用域（角色 / 聊天档 / 全局）—— 数据模型，见 `DESIGN-RULES.md` §5，**先定再写**；`RoleRoute` 还没有 `scope / cardId / chatId`
- 角色字段补齐：语速、别名（音量已有）
- 试听体系：全局默认台词 + 多语种 + 每角色自定义 + 外语角色中文一键翻译
- 正文配音层：台词格式、朗读规则提示词
- 提示词编辑
- 发音词典 / 参考音频（声音克隆）
- 音效库（小手机自带 445 条 / 141 个名字，`_refs/ST-iPhonie/sounds/` 32MB）—— 整页未开始
- 音频收藏 / 批量导出
- 底部选择器（自绘下拉，`DESIGN-RULES.md` §3）、页面滑动手势（§12）、长列表优化（§13）

**工程**：GitHub Actions 自动构建（现在是在本地构建后手动提交 `dist/`）。

相册留声已经切过来了（相册 v0.15.54 的 `core/tts.ts` 优先找 `window.STVoice`，找不到才退回小手机）。
