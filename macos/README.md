# Token 悬浮球 · macOS 版

原生 Swift / SwiftUI 实现的 macOS 版本，基于 [sixiaohanle/token-float](https://github.com/sixiaohanle/token-float)。下载、功能和隐私说明见[仓库首页](../README.md)。

> **测试版**：编译和自动检查已在 GitHub 的 Mac 机器上通过，但尚未在真实 Mac 上完整测试。

## 从源码构建

需要 macOS 13 或更新版本，以及支持 Swift 5.9 或更新版本的 Xcode 命令行工具（`xcode-select --install`）。在仓库根目录运行：

```sh
bash macos/build.sh
```

生成的应用位于 `macos/build/Token 悬浮球.app`，默认只包含当前 Mac 的架构。要生成同时支持 Apple 芯片和 Intel 的通用版：

```sh
ARCHS="arm64 x86_64" bash macos/build.sh
```

构建脚本会：

1. 用 `GenerateIcon.swift` 生成应用图标；
2. 用 `swiftc` 编译全部源文件；
3. 写入 `Info.plist`（Bundle ID `io.github.mds-ai007.token-float`）；
4. 使用临时签名（ad-hoc）签名。

## 文件说明

| 文件 | 作用 |
|---|---|
| `main.swift`、`MeterApplication.swift` | 应用入口；组装数据源、菜单栏、悬浮球和设置窗口 |
| `TokenFloatUI.swift`、`DetailSessionScroll.swift`、`RunningCat.swift` | 悬浮球、展开面板和小猫动画 |
| `MeterSettings.swift` | 设置项与设置窗口 |
| `UsageHistory.swift` | 用量统计页与热力图 |
| `CodexMeter.swift`、`ClaudeCodeMeter.swift`、`DailyTokenUsage.swift` | 会话日志解析、速率估算、每日用量 |
| `AntigravityMeter.swift`、`AntigravityProtobuf.swift` | Antigravity：读取会话 SQLite、解码 protobuf 用量记录、速率与每日用量（移植自 Windows 版 `antigravity-monitor.js`） |
| `LocalUsageLedger.swift`、`CodexArchiveRecovery.swift` | SQLite 用量账本、Codex 归档恢复 |
| `GitHubUpdateChecker.swift` | 检查本仓库的最新 Release |
| `Localization.swift` | 中英文切换（`tr("中文", "English")`） |
| `checks/` | 独立验证程序：账本、更新检查，以及 Antigravity protobuf 解码（`checks/antigravity-check`，用例的预期值由 Windows 版的 JS 实现生成） |

## Antigravity

读取 `~/.gemini/antigravity/conversations` 下每个会话的 SQLite 数据库（只读），解码每一步的用量元数据，累计输入、输出、缓存读取和缓存写入 Token；标题和运行状态来自 `conversation_summaries.db`。旧版 `.pb` 会话暂不支持。只解码白名单内的 protobuf 字段，文本内容不会被读取。

独立检查 protobuf 解码：

```sh
swiftc macos/AntigravityProtobuf.swift macos/checks/antigravity-check/main.swift -o /tmp/antigravity-check
/tmp/antigravity-check
```

## 多语言

界面文字用 `tr("中文", "English")` 书写，按「设置 → 常规 → 语言 / Language」的选择返回对应语言。新增界面文字时请同时提供两种语言。日志解析器内部产生的固定短语（如「对话 · xxxxxx」）保持中文，显示前由 `Localization.monitorText` 转换。

## 数据与更新

- 设置保存在 UserDefaults 中，用量账本保存在 `~/Library/Application Support/Token Float/usage.sqlite3`。
- 应用启动时及之后每 24 小时，向 GitHub API 查询本仓库的最新正式版本。「设置 → 关于」中也可以手动检测。
