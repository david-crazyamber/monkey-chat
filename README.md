# Monkey Chat

本地多 AI 汇总聊天软件。你只和自己的 Agent 对话（pi-agent-core + 你自己的 LLM API key），Agent 把同一个问题派发给多个 AI 聊天站（channel），再对比它们的回答给出汇总。回答里带【频道名】引用，点击引用可以查看该频道当时给出的原始回答。

## 现在的样子

- **技术栈**：Tauri 2（Rust 壳）+ React/TS/Vite 前端 + `@mariozechner/pi-agent-core` / `pi-ai` + 注入 JS 适配器
- **渠道**：内置 4 种渠道类型（腾讯元宝、豆包、DeepSeek、千问）。渠道实例由你自己建：侧边栏「＋ 新建渠道」选类型，可以给不同账号各建一个（比如两个 DeepSeek 渠道用不同手机号登录）。每个渠道实例有独立窗口和独立的浏览器数据（登录状态互不影响），也可删除（同时清除其登录数据）
- **绑定**：每个渠道前面的勾选框表示「参与这个 Agent 聊天的汇总」，勾上的渠道才会被派发问题
- **布局**：左侧是 Agent 聊天界面，右侧是 Agent 和渠道实例按钮列表，每个显示状态（加载中 / 未登录 / 已登录 / 工作中）。点频道按钮把它放大铺满左侧区域，可以登录或直接打字对话；点「Agent」按钮回到自己的聊天。点回答里的引用也会弹出对应渠道窗口并弹出原始回答
- **平台**：目前只做 macOS

## 开发

前提：Rust 工具链（1.97+）、Node 22+、pnpm。

```bash
pnpm install
pnpm tauri dev     # 开发模式
pnpm tauri build   # 打包 dmg
```

首次使用：右上角「设置」里填 LLM 配置。接口协议只有两个选项：自定义 Anthropic（Messages）和自定义 OpenAI（Chat Completions）；默认是 Anthropic，Base URL 默认 `https://ark.cn-beijing.volces.com/api/coding`，模型 ID 预置 `doubao-seed-evolving`（也可手输其他 ID），只需填入 API key。右侧频道窗口第一次打开时，如需登录请直接在窗口内登录。

## 结构

```
src/                     前端：聊天 UI、pi-agent-core Agent、引用渲染
  agent.ts               Agent 配置 + ask_channels 工具（调用 Rust 的 ask_channel）
  settings.ts            设置读写（目前存在 localStorage）
  App.tsx                页面布局与状态
src-tauri/
  channels.json          4 种渠道类型的 URL 与适配器配置（选择器、超时）
  src/driver.js          通用页面自动化脚本（找输入框、写入、发送、等回答、提取）
  src/lib.rs             Rust 壳：渠道实例管理（建/删/持久化）、子 webview、ask_channel
  capabilities/          Tauri 权限（主窗口、频道页面的 IPC）
```

渠道实例列表保存在 `~/Library/Application Support/com.monkeychat.app/instances.json`，每个实例记着类型、显示名和一个独立的 profile UUID（`profile_identifier` 让每个 webview 用独立的持久化 cookie/storage）。

## 适配器怎么调

站点改版导致某个频道失效时，只需要改选择器配置：`src-tauri/channels.json`。
不想重新编译的话，把它复制到 `~/Library/Application Support/com.monkeychat.app/channels.json` 再改，程序会优先读这份。

每个频道的 CSS 选择器候选：

- `input`：输入框（textarea 或 contenteditable）
- `send`：发送按钮（找不到时退回模拟 Enter 键）
- `assistant`：每条 AI 回答的容器，脚本对比发送前后的数量变化取最新一条
- `loggedIn`：登录后页面上才有的元素（用于侧边栏的登录状态显示）

## 已知事项

- 4 个站点的默认选择器基于公开页面结构写的，未经逐个登录实测，首次使用可能要按上面的方法核对一次。
- API key 目前保存在 localStorage，后续会迁到 Keychain。
- LLM 请求经 Tauri HTTP 插件发出（绕过 webview 的 CORS 限制）。
