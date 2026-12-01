# Token 悬浮球 · Token Float

简体中文 · [English](README.en.md)

一个桌面小工具，实时查看 AI 编程助手的**输出速率（T/s）**和 **Token 用量**。提供 **Windows** 和 **macOS** 两个版本，界面支持**中文 / English** 切换。

| | Windows | macOS |
|---|---|---|
| 实现 | Electron | 原生 Swift / SwiftUI |
| 数据来源 | ChatGPT（Codex）、Claude Code、Antigravity | Codex、Claude Code、Antigravity |
| 显示位置 | 悬浮球 / 系统托盘 | 悬浮球 / 菜单栏 |
| 系统要求 | Windows 10 / 11（x64） | macOS 13+（Apple 芯片） |
| 源码 | [`windows/`](windows/) | [`macos/`](macos/) |

## 功能

- **悬浮球**：始终置顶，显示所有来源的总输出速率；可选小猫动画，跑步速度随速率变化。
- **展开面板**：每个来源的实时速率和今日累计 Token，以及每个对话的时间、模型和速率。Windows 版还显示今日均速和首字延迟（TTFT）。
- **Antigravity 统计**：读取本机会话数据库中的用量元数据，累计输入、输出、缓存读取和缓存写入 Token，速率按请求的输出量和耗时估算。两个版本都支持。
- **用量统计**：Token 活动热力图（每日 / 每周 / 累计），可按来源筛选。
- **本地账本**：历史用量保存在本机 SQLite 中，原日志删除后统计仍保留。
- **中英双语**：「设置 → 常规 → 语言 / Language」中可选跟随系统、中文或 English，切换后立即生效。

## 下载

从 [Releases](https://github.com/mds-AI007/token-float-desktop/releases) 下载最新版本：

| 文件 | 说明 |
|---|---|
| `token-float-<版本>-setup.exe` | Windows 安装包。不需要管理员权限，会创建开始菜单快捷方式和卸载入口。 |
| `token-float-<版本>-portable.exe` | Windows 便携版。单文件，双击即可运行。 |
| `token-float-<版本>-macos-arm64.zip` | macOS 版。解压后把「Token 悬浮球.app」拖进「应用程序」。 |

安装包**没有经过代码签名**：

- **Windows**：SmartScreen 可能拦截，点「更多信息 → 仍要运行」。
- **macOS**：首次打开可能被阻止。在 Finder 中右键点 App 选「打开」，或者在终端运行 `xattr -dr com.apple.quarantine "/Applications/Token 悬浮球.app"`。

不放心的话，也可以按 [windows/README.md](windows/README.md) 或 [macos/README.md](macos/README.md) 从源码构建。

## 数据来源

| 来源 | Windows 默认目录 | macOS 默认目录 |
|---|---|---|
| Codex / ChatGPT | `%USERPROFILE%\.codex\sessions` | `~/.codex/sessions` |
| Claude Code | `%USERPROFILE%\.claude\projects` | `~/.claude/projects` |
| Antigravity | `%USERPROFILE%\.gemini\antigravity\conversations` | `~/.gemini/antigravity/conversations` |

每个来源都可以在「设置 → 数据来源」中关闭，或改用自定义目录。

## 隐私

- **只读本机数据**：只读取上述工具在本机写下的日志和数据库，从不修改它们，也不上报任何数据。
- **最少存储**：用量账本只保存每日汇总和用于去重的哈希值，不保存对话内容、标题和文件路径。
- **网络访问**：Windows 版完全不联网。macOS 版会定期请求 GitHub API，检查本仓库是否有新版本（不需要登录，不发送个人数据）。

## 参与贡献

欢迎提交 Issue 和 Pull Request，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 致谢

macOS 版和 Windows 版的数据解析算法都基于 [sixiaohanle/token-float](https://github.com/sixiaohanle/token-float)，小猫动画素材也来自该项目。

## 许可证

[MIT](LICENSE)。原作者的版权声明保留在 LICENSE 中。
