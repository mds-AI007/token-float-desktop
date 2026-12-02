# 开发指南

## 目录结构

```
src/
  main/        Electron 主进程：数据采集、账本、窗口、托盘、IPC
  renderer/    悬浮球（ball.*）和设置窗口（settings.*）页面，preload.js 是唯一的桥接层
  shared/      主进程、命令行自检和页面共用的模块。format.js、i18n.js 同时可作为 CommonJS 模块和普通 <script> 加载（页面在沙箱中运行，预加载脚本不能 require 本地文件）
  check.js     命令行自检（npm run check）
tools/         图标生成和各类验证脚本
assets/        图标与小猫动画素材
```

## Swift → JS 模块对照

原版每个 Swift 文件在 `src/` 下都有对应模块，算法逐行对照移植：

| macOS 原文件 | Windows 版 | 说明 |
|---|---|---|
| `CodexMeter.swift` | `src/main/codex-monitor.js` | 实时速率：扫描 `~/.codex/sessions/**/*.jsonl`（20 分钟内活跃的文件），增量读取、解析事件、估算速率 |
| `ClaudeCodeMeter.swift` | `src/main/claude-monitor.js` | 实时速率：`~/.claude/projects/**/*.jsonl`（assistant / api-request / user / system 事件） |
| `DailyTokenUsage.swift` | `src/main/codex-daily.js` | 每日总量与历史补录扫描（modern / legacy 记录，fork 继承去重） |
| `LocalUsageLedger.swift` | `src/main/ledger.js` | SQLite 账本（Node 内置的 `node:sqlite`，没有原生依赖）：事件去重表、日汇总、已导入文件断点 |
| `CodexArchiveRecovery.swift` | `src/main/codex-archive.js` | 归档恢复候选（简化版，未移植 backend 候选路径） |
| `UsageHistory.swift` | `src/main/history-store.js` | 日汇总合并（账本 + 归档桶）；热力图数据由 `src/renderer/settings.js` 生成 |
| `MeterApplication.swift` | `src/main/index.js` + `src/main/source-monitor.js` | 组装各模块；250ms 速率采样、5s 日汇总定时器；补录编排 |
| `MeterSettings.swift` | `src/main/settings-store.js` | 设置持久化（JSON 文件，替代 UserDefaults） |
| `TokenFloatUI.swift` | `src/renderer/ball.*` | 悬浮球与展开面板 UI |
| `RunningCat.swift` | `src/renderer/cat.js` | 小猫动画（8×8 = 64 帧图集，每帧 192×136） |
| `AntigravityMeter.swift`、`AntigravityProtobuf.swift`（macOS 版移植自此处） | `src/main/antigravity-monitor.js` | Antigravity 会话 SQLite 用量读取。修改解码逻辑时，请同步修改 macOS 版，并更新 `macos/checks/antigravity-check` 的用例 |
| — | `src/main/speed-stats.js` | Windows 版新增：平均速率与首字延迟统计 |

## 关键算法（修改数据解析前请先阅读）

- **速率估算**：Codex 以 `item_completed.started_at_ms` 作为输出起点（缺失时依次回退到请求边界、上次用量、turn 开始），速率 = `delta / duration`，duration 下限 0.5s；样本在 20 秒内视为新鲜。Claude 按 `message.id` 聚合流式消息，起点取同一 id 的上一条记录或请求时刻，耗时限制在 0.25s 到 20 分钟之间。总速率 = 所有未结束对话的新鲜速率之和。
- **平均速率**（`speed-stats.js`）：每个可计量的请求产生一个样本（输出 Token + 生成秒数）。平均值 = Σ Token ÷ Σ 秒，按 Token 加权，不是各速率的算术平均。样本按请求去重（Codex 用 `response_id`，Claude 用 `message.id`，Antigravity 用响应 id），同一请求后到的上报覆盖先到的。去重键保留今天和昨天，日汇总保留 90 天。
- **首字延迟 TTFT**：从发出请求到开始输出的时间。Codex = 首个 Reasoning / AgentMessage 的 `started_at_ms` − 请求边界；Claude = 首块日志时刻 − 思考或工具输入时长 − 对应 `api-request` 时刻。展示中位数，悬停可看 P90。
- **去重**：Codex 按 `response_id`（缺失时用 `时间戳:序号`），legacy `token_count` 按 `时间戳:totalTokens`；同一 turn 出现 modern 记录后，排除该 turn 的 legacy 记录。Claude 按 `message.id` 取最大 Token 数和最早时间。
- **归日**：一律按本地时区的 `yyyy-MM-dd`。

## 安全约定

- 两个窗口都开启 `contextIsolation` 和 `sandbox`、关闭 `nodeIntegration`，渲染进程只能通过 `preload.js` 暴露的 `window.api` 与主进程通信。预加载脚本只能 `require('electron')`；需要共用的代码放进 `src/shared/` 的 UMD 模块，由页面用 `<script>` 加载。
- 打包时通过 electron-builder 的 `electronFuses` 关闭 `runAsNode`、`NODE_OPTIONS` 环境变量和 `--inspect` 参数，只允许从 asar 加载应用并校验其完整性。
- Electron 跟进最新稳定版：旧版本不再收到 Chromium 的安全修复。升级后请运行全部验证脚本，并实际打开悬浮球和设置窗口检查。
- 窗口禁止跳转和打开新窗口（见 `windows.js` 的 `lockDownContents`），避免拖入的文件或链接拿到 `window.api`。
- `settings:patch` 只接受白名单内的键和取值（见 `index.js` 的 `sanitizePatch`）；数据目录只能通过文件夹选择器设置。
- `open-external` 只允许打开 `http(s)` 链接。
- 外部数据库（Codex `state_5.sqlite`、Antigravity 会话库）一律以只读方式打开。
- 渲染日志里的文本（对话标题、模型名）一律用 `textContent`，不要用 `innerHTML`。

## 已知差异

- 悬浮球窗口始终是透明无边框窗口，「设置 → 常规 → 悬浮球透明背景」只切换 CSS 绘制的背景。远程桌面和部分显卡环境下透明窗口可能无法显示。
- `.zst` 归档暂不导入。如需支持，可在 `codex-daily.js` 的 `inventory()` 中放开 `.zst` 过滤，参照 Swift 版用子进程 `zstd -d -c` 解压。
- 设置 `TOKEN_FLOAT_DEBUG=1` 后启动会输出诊断日志：4 秒后自动展开面板，随后打开设置窗口，截图保存在数据目录。
- 图标由 `tools/make-icons.js` 生成（纯 Node 实现的 PNG 编码器，无第三方依赖）。

## 发布流程

发布由 GitHub Actions 自动完成：

1. 同时更新 `windows/package.json` 和 `macos/build.sh` 中的版本号，并在 `CHANGELOG.md` 中加上对应版本的小节。
2. 提交并推送，确认 CI 通过。
3. 打标签并推送：`git tag -a v<版本> -m "..." && git push origin v<版本>`。
4. 发布流程会先检查标签与两处版本号一致，再构建 Windows 安装包、便携版和 macOS 压缩包，最后用 `CHANGELOG.md` 中该版本的内容创建 Release。

本地打包 Windows 版：在 `windows/` 下运行 `npm run dist`，产物在 `dist/` 中（该目录已被 git 忽略）。
