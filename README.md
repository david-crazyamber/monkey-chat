# Monkey Chat

本地多 AI 汇总聊天软件。分级结构：**聊天室 → BOT → 渠道**。你在聊天室里和一个 BOT 对话，BOT 需要多方求证时把问题派发给它挂的 AI 聊天站（元宝、豆包、DeepSeek、千问）渠道，再对比汇总，回答里带【频道名】引用，点击可查看该频道的原始回答。

## 现在的样子

- **技术栈**：Tauri 2（Rust 壳）+ React/TS/Vite 前端 + `@mariozechner/pi-agent-core` / `pi-ai` + `@xyflow/react`（配置画布）+ 注入 JS 适配器
- **BOT**：有名字、LLM 配置（自定义 Anthropic / 自定义 OpenAI 协议、Base URL、模型、API Key）、系统提示词（可回显编辑）
- **渠道**：内置 4 种渠道类型（元宝、豆包、DeepSeek、千问）。渠道实例挂在某个 BOT 下面，可以建多个（不同账号各建一个）；每个实例有独立窗口和独立浏览器数据（登录状态互不影响）。支持断开（保留登录）、重连、删除（清除登录数据）
- **聊天室**：一个有名字的专题对话，绑定一个 BOT（首期）。每个聊天室有会话列表，可「新对话」；同一会话内追问，渠道那边延续同一个对话；新会话再派发时，渠道会先开新对话
- **配置（按聊天室隔离）**：聊天面板里每个聊天室旁有「配置」按钮，进入这个聊天室专属的配置画布；画布上画该聊天室节点、它关联的 BOT 节点、渠道节点（含复制出来的未连接渠道），连线用拖拽手柄，删线选中连线后按 Backspace/Delete
- **聊天界面**（侧边栏「聊天」）：右侧侧边栏列出当前聊天室 BOT 的渠道和状态（加载中 / 未登录 / 已登录 / 工作中）；点渠道可放大窗口登录或直接对话，点「聊天」收回
- **平台**：目前只做 macOS

## 开发

前提：Rust 工具链（1.97+）、Node 22+、pnpm。

```bash
pnpm install
pnpm tauri dev     # 开发模式
pnpm tauri build   # 打包 dmg
```

首次使用是空状态引导：新建聊天室 → 选 BOT（没有就新建 BOT，表单会带入旧设置里的 Base URL / 模型 / API Key）→ 给 BOT 加渠道 → 点渠道节点放大窗口登录。BOT 的协议只有两个选项：自定义 Anthropic（Messages）和自定义 OpenAI（Chat Completions）。

## 结构

```
src/                     前端
  App.tsx                聊天视图（聊天室 / 会话 / 侧边栏）、状态管理
  ConfigCanvas.tsx       配置画布（React Flow 节点 + BOT 表单 + 房间模态框）
  agent.ts               Agent 配置 + ask_channels 工具（调用 Rust 的 ask_channel）
  settings.ts            协议常量与默认值（不使用 localStorage）
src-tauri/
  channels.json          4 种渠道类型的 URL 与适配器配置（选择器、超时、新对话地址）
  src/driver.js          通用页面自动化脚本（逐字模拟输入、发送、等回答、提取）
  src/reset.js           开新对话脚本（点新对话按钮，或跳转到新对话地址）
  src/probe.js           登录状态探测 + 处理 __TAURI__ 全局
  src/lib.rs             Rust 壳：Tauri 命令、子 webview、ask_channel、会话对齐
  src/storage.rs         SQLite 持久层（rusqlite，配置 + 会话 + 聊天历史）
  capabilities/          Tauri 权限（主窗口、频道页面的 IPC）
```

数据保存在 `~/Library/Application Support/com.monkeychat.app/data.json`（房间、BOT、渠道及每个渠道的 profile UUID 和上次使用的会话）。每个渠道实例用 `profile_identifier` 分配独立的持久化 cookie/storage。

## 适配器怎么调

站点改版导致某个渠道失效时，只需要改选择器配置：`src-tauri/channels.json`。
不想重新编译的话，把它复制到 `~/Library/Application Support/com.monkeychat.app/channels.json` 再改，程序会优先读这份。

每个渠道类型的配置项：

- `input`：输入框（textarea 或 contenteditable）
- `send`：发送按钮（找不到时退回模拟 Enter 键）
- `assistant`：每条 AI 回答的容器，脚本对比发送前后的数量变化取最新一条（找不到时退回整页文本增量）
- `loggedIn`：登录后页面上才有的元素（侧边栏登录状态显示）
- `newChat` / `newChatUrl`：开新对话的按钮选择器 / 新对话地址（当前默认走地址）

## 已知事项

- 4 个站点的默认选择器基于公开页面结构写的，未经逐个登录实测，首次使用可能要按上面的方法核对一次。
- 画布节点自动布局，暂不支持拖拽记忆位置。
- LLM 请求经 Tauri HTTP 插件发出（绕过 webview 的 CORS 限制）。
