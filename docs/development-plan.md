# Monkey Chat 开发计划

> 输入依据：`docs/prd.md`。本计划供评估，确认后按里程碑推进。

## 1. 目标

做一个本地桌面聊天软件。用户只面对自己的 Agent（harness），把同一个问题派发给多个免费 AI 聊天站（channel），把各家的回答汇总成一条带引用的回答。点击引用可以弹出对应站点的窗口，看到那次真实发生的对话。每个站点的登录状态持久保留。

## 2. 先说的关键结论

**iframe 嵌入不可行。** 实测响应头：`chat.qwen.ai` 带 `X-Frame-Options: SAMEORIGIN`；`chat.deepseek.com` 带 `Content-Security-Policy: frame-ancestors 'none'`；豆包 CSP `frame-ancestors` 只允许字节系域名。而且现代 WebKit 对第三方 iframe 的 cookie 限制会让"登录一次永久保留"无法成立。所以"纯网页 + iframe"这条路走不通，必须用一个桌面壳。

**结论：Tauri 2（Rust 壳）+ 每个 channel 一个独立 webview 窗口。** UI 本身仍然是 HTML/TS，符合"初期就是一个网页"的感觉；Rust 负责窗口、存储、系统能力，整体体量远小于 Electron（包体约 10–20 MB 量级，具体以后续实测为准）。

## 3. 技术栈

| 层 | 选型 | 理由 |
|---|---|---|
| 桌面壳 | Tauri 2（Rust） | 用系统 webview（macOS 上是 WKWebView），无内置浏览器，体积小 |
| UI | React + TypeScript + Vite | 常规选择，生态成熟 |
| Agent | `@mariozechner/pi-agent-core` + `@mariozechner/pi-ai` | 用户指定的 harness 框架；TS 库，跑在前端里，自己填 LLM API key |
| Channel 窗口 | 每个站点一个 Tauri Webview（加载外部 URL） | 保留真实登录态，互相隔离（cookie 按域名天然分开） |
| 站点驱动 | 注入 JS 适配器（逐站点脚本） | 不改站点、不逆向接口，模拟真实用户在页面上输入、发送、读回复 |
| 本地存储 | SQLite（rusqlite） | 存对话、channel 回合、引用记录，方便点击引用回溯 |
| 密钥存储 | macOS Keychain（`keyring` crate）或 tauri-plugin-stronghold | API key 不进明文文件 |
| 打包 | Tauri bundler（dmg） | 标准流程 |

Rust 与 TS 的分工：**Rust 管窗口、IPC、存储、Keychain、LLM 请求转发；TS 管 UI、Agent 逻辑、适配器脚本。**

## 4. 架构与数据流

```
用户输入问题
   │
   ▼
UI (React) ──对话──► pi-agent-core Agent（TS，跑在主 webview 里）
                          │
                          │ 调用工具 dispatch(question, channels[])
                          ▼
                    Rust 命令（Tauri IPC）
                          │ 对每个选中的 channel webview 注入 JS 适配器：
                          │   1. 找到输入框 → 写入问题 → 点发送
                          │   2. 等流式回答结束 → 提取答案文本
                          │   3. 回传 { 文本, 会话URL, 定位到该条消息的方法 }
                          ▼
              WKWebView × N（元宝 / 豆包 / DeepSeek / 千问…），
              平时是小格子窗口或隐藏，点引用时显示出来
                          │
                          ▼
              各 channel 的答案回传给 Agent
                          │
                          ▼
              Agent 对比各家回答，生成汇总回答
              回答里内联引用 [元宝] [豆包] [DeepSeek]
                          点击引用 → 弹出对应 channel 窗口，滚到那条消息
```

**适配器接口**（每个站点一个 TS 文件，编译成字符串注入）：

- `isLoggedIn()`：页面加载后判断是否登录，未登录显示提示并允许手动点开窗口登录
- `send(prompt)`：定位输入框（textarea / contenteditable），用原生 setter + input 事件写入（绕过 React 受控组件），点击发送
- `waitReply()`：轮询或 MutationObserver 等回答稳定（停止按钮消失 + 文本 N 秒不变）
- `extract()`：取最新回答文本、会话 URL、消息节点定位方式
- 每个站点的选择器和等待参数集中在一个配置文件里，站点改版时只改这个文件，不改主程序

**引用机制**：每次派发记录 `{channelId, 问题, 回答文本, 会话URL, 消息定位, 时间}` 写入 SQLite。汇总回答里内联引用绑定到这条记录；点击时显示该 channel 窗口并执行滚动定位。

**登录保持**：WKWebView 的默认数据存储随 app 持久化在磁盘，站点按域名存 cookie，重启后通常仍在登录态。这是在 M0 里程碑里要实测确认的第一件事。

## 5. 备选方案与取舍

1. **Tauri webview（推荐）**：体积小、原生、登录持久、窗口可控。代价：驱动站点靠注入脚本，站点改版会破，需要维护适配器；WKWebView 与 Chrome 内核有差异，个别站点可能异常。
2. **外置 Chrome + CDP 驱动**（Playwright / chromiumoxide）：稳定性更好、调试工具强。代价：依赖用户装了 Chrome，多一层进程管理，登录态存在单独的浏览器 profile 里，和方案 1 比体量、复杂度都更高；留作个别站点搞不定时的兜底。
3. **纯网页 + iframe**：已被响应头实测排除。
4. **逆向各站 HTTP 接口**：省去窗口驱动但签名/风控/接口变动都不可控，且偏离"真实发生对话"的需求，不采用。

## 6. 里程碑

| 里程碑 | 内容 | 验收标准 | 预估 |
|---|---|---|---|
| M0 技术验证 | Tauri 壳里开 3 个 channel webview（元宝、豆包、DeepSeek），注入脚本完成"输入→发送→读回答"；重启 app 确认登录还在；验证隐藏/小窗状态下页面是否正常响应 | 3 个站点各成功拿到一条回答；重启后不用重新登录 | 1–2 天 |
| M1 Channel 层 | channel 注册表（站点配置）、窗口生命周期、登录状态检测与手动登录入口、统一适配器接口、先做 DeepSeek 一个完整适配器、适配器自检页面 | UI 里能看到各 channel 的登录状态；能对单个 channel 发一句话并拿回回答 | 3–5 天 |
| M2 Harness Agent | 接入 pi-agent-core，聊天 UI、API key 配置（Keychain）、`dispatch` 工具（多 channel 派发 + 等待 + 超时）、汇总提示词、引用展示与点击跳转 | 一次提问选 2–3 个 channel，拿到带引用的汇总回答，点引用能弹出对应窗口 | 3–5 天 |
| M3 多站点与稳健性 | 补 千问、豆包、元宝 适配器；每个 channel 的进度/失败/超时展示；重试；适配器健康检查；把选择器配置抽出 | 4 个 channel 各自可独立工作，任一 channel 失败不影响汇总 | 3–5 天 |
| M4 打包发布 | dmg 打包、首次启动引导（配 key、登录各 channel）、图标 | 双击安装即可用 | 1–2 天 |

总计约 2–3 周（单人 + AI 辅助的开发量级）。

**站点范围建议**：第一阶段做 元宝、豆包、DeepSeek、千问 四个。WorkBuddy 是办公 Agent 形态、回答慢且偏任务型，可作为后续可选项；百炼是开发者控制台不是聊天页，先排除。

## 7. 风险与对策

- **站点改版导致适配器失效**（最主要的长期成本）：选择器/等待参数集中在每站一个配置文件，配一个"自检"入口可以当场调；坏一个站点不影响其他。
- **隐藏窗口被 WebKit 节流**：优先把 channel 做成可见的小格子窗口（PRD 里也提到窗口很小），隐藏方案在 M0 实测后再定。
- **风控与频率限制**：派发有节流与并发上限，同一时间每站只有一条进行中的请求；遇到验证码/异常就提示用户手动处理（弹出窗口）。
- **WKWebView 个别站点兼容问题**：若某站点在 WKWebView 里无法工作，该站点单独切到 CDP 兜底方案（方案 2）。
- **pi-agent-core 的 LLM 请求跨域**：LLM 调用经 Rust 命令转发，避免 webview 里的 CORS 限制；如果接入受限，退路是开一个 Bun 伴生进程跑 Agent。

## 8. 待你确认的点

1. 首期平台只做 macOS，还是同时考虑 Windows？（Tauri 两边都支持，但适配器要各验一遍）
2. 首期 channel 范围是否就是 元宝、豆包、DeepSeek、千问 这四个？
3. channel 窗口形态：默认平铺成小格子始终可见，还是默认隐藏、点引用才弹出？
