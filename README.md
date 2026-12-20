# Token 悬浮球 · Token Float

简体中文 · [English](README.en.md)

一个桌面小工具，实时查看 AI 编程助手的**输出速率（T/s）**和 **Token 用量**。提供 **Windows** 和 **macOS** 两个版本，界面支持**中文 / English** 切换。

| | Windows | macOS（测试版） |
|---|---|---|
| 实现 | Electron | 原生 Swift / SwiftUI |
| 数据来源 | ChatGPT（Codex）、Claude Code、Antigravity | Codex、Claude Code、Antigravity |
| 显示位置 | 悬浮球 / 系统托盘 | 悬浮球 / 菜单栏 |
| 系统要求 | Windows 10 / 11（x64） | macOS 13+（Apple 芯片和 Intel 通用） |
| 源码 | [`windows/`](windows/) | [`macos/`](macos/) |

> **macOS 版目前是测试版**：在 GitHub 的 Mac 机器上编译和自动检查都已通过，但还没有在真实 Mac 上完整测试过。遇到问题欢迎[提交 Issue](https://github.com/mds-AI007/token-float-desktop/issues)。

## 截图

<p align="center">
  <img src="docs/images/panel-zh-dark.png" alt="展开面板" width="300">
  <img src="docs/images/history-zh-dark.png" alt="用量统计（深色）" width="480">
</p>
<p align="center">
  <img src="docs/images/history-zh-light.png" alt="用量统计（浅色）" width="400">
  <img src="docs/images/general-zh-dark.png" alt="设置：常规" width="400">
</p>

> 截图为 Windows 版，使用的是演示数据。macOS 版是原生界面，功能一致；macOS 截图待补充。界面同样支持英文，见 [English README](README.en.md)。

## 功能

- **悬浮球**：始终置顶，显示所有来源的总输出速率；可选小猫动画，跑步速度随速率变化。
- **展开面板**：每个来源的实时速率和今日累计 Token，以及每个对话的时间、模型和速率。Windows 版还显示今日均速和首字延迟（TTFT）。
- **Antigravity 统计**：读取本机会话数据库中的用量元数据，累计输入、输出、缓存读取和缓存写入 Token，速率按请求的输出量和耗时估算。两个版本都支持。
- **用量统计**：Token 活动热力图（每日 / 每周 / 累计），可按来源筛选。
- **本地账本**：历史用量保存在本机 SQLite 中，原日志删除后统计仍保留。
- **浅色 / 深色 / 跟随系统**：「设置 → 常规 → 外观」中选择，悬浮球和设置窗口一起切换；选「跟随系统」时会随系统的自动明暗切换变化。
- **中英双语**：「设置 → 常规 → 语言 / Language」中可选跟随系统、中文或 English，切换后立即生效。

## 下载

从 [Releases](https://github.com/mds-AI007/token-float-desktop/releases) 下载最新版本：

| 文件 | 说明 |
|---|---|
| `token-float-<版本>-setup.exe` | Windows 安装包。不需要管理员权限，会创建开始菜单快捷方式和卸载入口。 |
| `token-float-<版本>-portable.exe` | Windows 便携版。单文件，双击即可运行。 |
| `token-float-<版本>-macos-universal.zip` | macOS 版（测试版），同时支持 Apple 芯片和 Intel。解压后把「Token 悬浮球.app」拖进「应用程序」。 |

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

应用按**当前用户的用户目录**定位数据，和这些工具安装在哪个盘、哪个文件夹无关，所以不同用户名、不同安装位置都能自动识别。Codex 和 Claude Code 也会读取环境变量 `CODEX_HOME`、`CLAUDE_CONFIG_DIR`（修改后需重启应用）。

每个来源都可以在「设置 → 数据来源」中关闭，或改用自定义目录：

- **找不到数据时**：该来源下会提示默认位置里没有数据，并说明应该选择包含哪个文件夹的目录（如 Codex 的 `sessions`）。
- **工具装在 WSL 里（Windows）**：检测到本机装有 WSL 时，可以点「在 WSL 中查找」，应用会搜索各个发行版的用户目录，找到后点「使用」即可。查找会启动 WSL，所以只在你点击时进行。

### 校验下载文件（可选）

GitHub 会自动为每个发布文件计算 SHA-256 值，显示在 Release 页面文件名右侧。想确认文件没被篡改，可以自己算一遍再对比：

```powershell
Get-FileHash .\token-float-0.8.0-setup.exe -Algorithm SHA256
```

```sh
shasum -a 256 token-float-0.8.0-macos-universal.zip
```

## 隐私

- **只读本机数据**：只读取上述工具在本机写下的日志和数据库，从不修改它们，也不上报任何数据。
- **最少存储**：用量账本只保存每日汇总和用于去重的哈希值，不保存对话内容、标题和文件路径。
- **网络访问**：Windows 版完全不联网。macOS 版会定期请求 GitHub API，检查本仓库是否有新版本（不需要登录，不发送个人数据）。

## 声明

- **非官方项目**：本项目是独立的开源工具，与 OpenAI、Anthropic、Google 及其产品（ChatGPT、Codex、Claude、Claude Code、Gemini、Antigravity）**没有任何关联、授权或背书**。这些名称和商标归各自所有者所有，这里仅用于说明本工具读取哪些来源。
- **统计仅供参考**：Token 数和速率是根据本机日志推算的估计值，可能与服务商的实际计量和账单不一致，**不能作为计费、对账或限额依据**。
- **依赖第三方的数据格式**：各工具的日志和数据库格式没有公开保证，它们更新后本工具可能暂时无法读取。
- **无担保**：按 [MIT 许可](LICENSE)「按现状」提供，不附带任何形式的担保；使用风险由使用者自行承担。
- **安装包未签名**：见上文「下载」。
- **第三方组件**：见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 参与贡献

欢迎提交 Issue 和 Pull Request，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，并遵守[行为准则](CODE_OF_CONDUCT.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 致谢

macOS 版和 Windows 版的数据解析算法都基于 [sixiaohanle/token-float](https://github.com/sixiaohanle/token-float)，小猫动画素材也来自该项目。

## 许可证

[MIT](LICENSE)。原作者的版权声明保留在 LICENSE 中。
