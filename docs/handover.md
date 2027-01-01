# Monkey Chat 交接日志（供下一个模型接手）

> 本文件供接手者快速还原现场。仓库：https://github.com/david-crazyamber/monkey-chat （public，main 分支）。本地目录：`/Users/david/_projects/4_lab/projects/monkey-chat`。技术方案与早期里程碑见 `docs/development-plan.md`。

## 产品是什么

本地桌面应用（仅 macOS 已跑通）：每个「聊天室」挂一个「BOT」，BOT 挂若干「渠道」（元宝、豆包、DeepSeek、千问、Kimi）。用户在聊天室里跟 BOT 聊天（pi-agent-core 驱动，用户自己的 LLM API key），BOT 需要时把问题派发给渠道窗口，汇总各家回答并在回答里标注【频道名】引用，点引用打开对应渠道窗口并弹出该渠道的原始回答。

数据模型（SQLite 持久化）：
- `rooms`（聊天室：名字、`active_session_id`、`last_active_at`）
- `room_bots`（房间 ↔ BOT 多对多关系，pos 排序）
- `bots`（名字、协议 custom-anthropic / custom-openai、`base_url`、`model_id`、`api_key`、`system_prompt`）
- `channels`（渠道实例：类型、`label`、独立 profile UUID、所属 `bot_id`、上次使用会话 `last_session`）
- `sessions`（每个房间的会话，创建时间排序）
- `session_messages`（每个会话的 Agent 消息 JSON 全量覆盖存储，含 toolResult 详情，引用数据在里面）

存储位置：`~/Library/Application Support/com.monkeychat.db`（`rusqlite` + bundled，表结构见 `src-tauri/src/storage.rs`，启动时自动建表并迁移旧 `data.json`）。API key 目前明文存 `bots.api_key`（用户知情，没有接 Keychain）。

渠道登录态不在 DB 里：每个渠道实例一个 `WKWebsiteDataStore`（Tauri `profile_identifier`，macOS 14+，互相隔离可不同账号）。cookie 持久化在系统 WebKit 目录里。

## 已跑通的功能

- 配置画布（React Flow `@xyflow/react`）：房间节点 → BOT 节点 → 渠道节点，连线/断线/删除/改名（节点内输入框），BOT 设置表单（LLM 协议、base URL、模型、key、系统提示词），渠道节点「复制」（生成不挂任何 BOT 的独立副本，可改名）。
- 聊天页：房间切换、会话下拉（会话 1、2…）、新对话（渠道自动按会话 `lastSessionId` 开新对话，同会话内追问延续）。
- 侧边栏房间条目：房间名 + 最后活动时间，下面按 BOT 一行一行（BOT 名 + 各渠道 favicon 小图标 + 状态点）。
- 房间列表下面没有全局配置按钮，配置在每个聊天室聊天窗口里点「配置」进入（房间专属画布）。
- 配置、聊天历史、会话、渠道归属全部 SQLite 持久化（已彻底干掉 localStorage，见 `settings.ts` 只剩协议常量）。
- LLM 协议目前只保留自定义 Anthropic（Messages）与自定义 OpenAI（Chat Completions）两个入口，默认火山方舟 `https://ark.cn-beijing.volces.com/api/coding`、模型 `doubao-seed-evolving`，协议层通过 `eval` 适配（`src/agent.ts` 的 `buildModel` + `pi-ai`）。用户之后提供的 `/api/coding` + `ark-...` key 已实测能返回回答（`/api/plan` 那个端点曾出现每周额度超限）。
- 没有 iframe 嵌入：各家站点禁止 iframe（`X-Frame-Options` / `frame-ancestors`），所以用 Tauri webview 直接加载外部站点。
- 站点环境检测踩过的坑（都已处理）：
  - 元宝内联脚本要求 `window.__TAURI__` 或受支持浏览器 → 全局 `withGlobalTauri: true`。
  - DeepSeek 把 `window.__TAURI__` 判为异常环境 → 对 deepseek/doubao/qwen/kimi 注入脚本在页面加载前 `delete window.__TAURI__`（`src-tauri/src/init.js`），只给元宝保留。
  - `channels.json` 里每家 `stripTauriGlobal` 控制是否清理。
- 页面自动化驱动（`src-tauri/src/driver.js`）：找输入框（textarea 或 contenteditable），逐字符模拟键盘事件写入、点发送按钮（或回车）、等回答稳定后取文本；找不到回答容器选择器时退化为整页 `innerText` 增量兜底。结果通过 `eval_with_callback`（WKWebView 原生 evaluateJavaScript 回调，异步 Promise 也支持）直接回传 Rust，**不依赖 remote IPC 权限**。
- 登录状态显示改成按「页面里有没有可见的聊天输入框」（2 秒探测一次）：就绪 / 未就绪 / 工作中 / 检测中，不再猜「已登录」头像选择器（原来那个一直「加载中」的根因是远程窗口的 IPC 权限没放行，后来已移除）。
- 渠道图标：`src/assets/favicons/` 是 5 家官网下载的 favicon 本地文件，`src/favicons.ts` 映射渠道类型。
- Kimi 是后加的渠道类型，DOM 实测确认：输入框 `div.chat-input-editor`，发送容器 `.send-button-container`，回答容器 `.markdown-container` / `.segment-content`。

## 开发方式

```bash
pnpm install && pnpm tauri dev   # 开发（自动重建 Rust + vite 热更新）
pnpm tauri build                 # 打包 dmg（未跑过）
cargo test --lib                 # SQLite 持久层往返测试（通过）
```

`pnpm` 的构建脚本白名单在 `pnpm-workspace.yaml`（`allowBuilds`），不然 pnpm 会因 ignored builds 报 exit 1。

验证手段（我这边**看不到 app 界面**，无桌面自动化/截图权限）：
- 类型检查 `tsc --noEmit`、前端 `vite build`、Rust `cargo check/build` 全过。
- `cargo test --lib` 持久层测试通过。
- 用 /tmp/pwtest 里的 `playwright-core`（临时装的，不进仓库）+ 缓存的 headless Chromium，配 `mock.html`（临时给 `window.__TAURI_INTERNALS__` 假 invoke）跑过配置画布、侧栏、复制、改名、拖动连线等交互测试；测试文件跑完已删除，没有提交进仓库。

## 当前正在进行但**未完成的改造**（接手从这里读起）

上一条用户反馈：小渠道窗口是独立原生窗口，有原生关闭/最小化按钮，蒙版半透明错位，而且切聊天室小窗口不跟着切，还会被别的窗口盖住。准备中的方案是 **macOS 原生 NSView 蒙版**，但用户随后明确提出「不要写 macOS 专属原生代码，要跨平台」，所以改成现在这套**纯 Tauri 跨平台 + 页面内 DOM 蒙版**的方案：

目标形态：
- 渠道子 webview 直接 `main_window.add_child(...)` 嵌在主窗口右侧竖向槽位（16:9，宽度 380，右边 240 是聊天室列表），**没有系统窗口边框**，不会因为被遮挡/点叉/最小化而消失。
- 小窗上盖的是**注入到该渠道页面里的 HTML 蒙版**（`src-tauri/src/overlay.js`：不透明卡片 = 色点 + 频道名 + 「点击放大操作」），不是原生窗口蒙版；这不会引起 WebKit 的遮挡暂停，所以页面一直可见激活、能正常收发消息。
- 点击蒙版 → 该渠道放大为主窗口里的大块浮动子 webview，顶部注入「收回小窗 + 频道名」HTML 工具栏，点收回退回右侧原槽位。
- 点击走自定义伪 URL `monkeychat://enlarge/<id>` 或 `monkeychat://collapse/<id>`，在 `WebviewBuilder::on_navigation` 闭包里拦下来（返回 `false` 禁止导航，然后在异步任务里切布局），**完全不依赖 remote IPC**。
- 停靠槽位**只放当前聊天室的渠道**：`set_room_strip(channel_ids)` 切换房间时重设；切到另一个房间，不在这个房间的子 webview `hide()`（登录态保留），引用点击会把非本房间渠道临时插入槽位并放大。

## 已落地但未编译验证的代码（新写好的文件）

- `src-tauri/src/lib.rs`：已整体重写为 child-webview 结构，包含 `set_room_strip`、布局函数 `apply_layout`、蒙版注入 `set_overlay`、`set_active_channel`（Some=放大，None=收回）、`create_child_channel_webview`（带 `on_navigation` 拦截 enlarge/collapse）。**还没编译过**，需要 `cargo check`。
- `src-tauri/src/overlay.js`：注入渠道页面的蒙版和工具栏（自修复定时器每 1 秒重建被清掉的元素）。
- `src-tauri/src/init.js`、`driver.js`、`reset.js` 仍是之前的实现。

## 还没做完的收尾（接手必做）

1. **前端对接没改完**：`src/App.tsx` 里仍残留上一版「独立窗口 + 鼠标穿透 + React 卡片槽」的实现：
   - 目前前端还在调 `set_dock_channels`（旧命令，新 Rust 里已无此命令），且 `dockIds` 计算是「全部渠道」，现在要改为**只当前房间 BOT 的渠道**，并调用新命令 `set_room_strip(channel_ids)`（聊天室切换/渠道变化时）。
   - `dock-cards` 的 React 点击卡片那一层要删掉（现在点击走页面内蒙版 enlarge，不再需要卡片兜底）；但保留主窗口右侧 380px 槽位留白（`.app.with-strip .chat, .config-view { margin-right: 620px }` = 380 槽位 + 240 侧栏，Rust 的 `slot_rects_logical` 按同一套尺寸计算槽位坐标，和 CSS 对齐）。
   - `src/slots.ts` 的数学和 Rust `slot_rects_logical` 一致，React 只是留白和可能的小标题，不用再画可点槽位卡片。
2. **编译验证**：`cargo check` + `cargo build`（dev 会自动重启）。预期可能的小问题：`tauri::Webview::set_focus` 对子 webview 的调用时机（在 `on_navigation` 里已包成 async 任务防重入）、`add_child` 的 `LogicalSize/Position` 与 CSS 留白对齐。
3. **发消息和登录效果实测**（用户验证过才能算完成）：
   - 小窗蒙版点击 → 放大；工具栏「收回小窗」→ 回原槽位；无系统叉，无最小化。
   - 房间 A（3 渠道）→ 房间 B（1 渠道），槽位只显示对应渠道的子窗口，隐藏的房间渠道保留登录。
   - 点回答里的【频道】引用 → 该渠道放大，即使它不在当前房间也会临时插槽。
   - BOT 发消息时 `ask_channel_inner` 会先 `set_overlay(hidden)` 让输入区域干净，再 `set_focus()` 激活渠道子 webview（200ms 后注入脚本），发完 3.5 秒焦点还给主窗口。
4. **跨平台注意**：现在所有 UI 逻辑都只用 Tauri 跨平台接口（`add_child` / `set_position` / `set_size` / `show` / `hide` / `eval` / `on_navigation`）+ 页面内 HTML，**不要再引入 NSView / NSButton 等 macOS 原生层**。后续接 Windows WebView2 时要重点验证 child webview 的位置和导航拦截是否一致。
5. **driver 输入可靠性**（核心遗留问题）：`driver.js` 的逐字符输入对 contenteditable 富文本（Kimi 的 Vue `chat-input-editor`、元宝等）可靠性没有端到端实测过。隐藏窗口发送失败的根因已经修过（窗口不再隐藏），但各站富文本编辑器模型同步问题还需要真登录实测（必要时换 `execCommand('insertText')` 整段插入或 synthetic paste 事件，**不要用系统剪贴板**，用户不接受污染）。
6. 其他未竟事项：Windows 支持未做；`tauri build` 打包未跑；API key 明文存 SQLite 未迁 Keychain（用户知情）；聊天历史虽然 SQLite 存了，但前端切会话的「会话 N」下拉按创建顺序编号，名字不能自定义；未接「一个房间多 BOT 同时 @」的 harness 编排（数据层支持，聊天只用了房间第一个 BOT）。

## 当前 git 状态

最近几个提交都在 origin/main。本轮重写 lib.rs + overlay.js 之后**还没提交**（本地工作区改动未编译、未提交，接手要先编译、对接前端再提交）。如果看到 `src/App.tsx` 还引用 `set_dock_channels` / `dock-cards`，那就是还没收尾的部分。
