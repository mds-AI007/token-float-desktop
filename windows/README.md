# Token 悬浮球 · Windows 版

Electron 实现的 Windows 版本。下载、功能和隐私说明见[仓库首页](../README.md)。

## 从源码运行

需要 [Node.js](https://nodejs.org/) 22.13 或更新版本。在 `windows/` 目录下运行：

```powershell
npm install
npm start
```

国内网络下载 Electron 较慢，可以先设置镜像：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
```

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm start` | 启动应用 |
| `npm run check` | 命令行自检：打印实时速率快照和今日累计，不打开窗口 |
| `npm run check:history` | 全量历史补录测试（写入临时账本，结束后删除） |
| `npm run icons` | 重新生成 `assets/` 下的 PNG / ICO 图标 |
| `npm run dist` | 打包到 `dist/`：便携版 `token-float-<版本>-portable.exe` 和安装包 `token-float-<版本>-setup.exe` |

验证脚本：

```powershell
node tools/verify-windows.js
node tools/verify-speed-stats.js
node tools/verify-codex-rate.js
node tools/verify-cat.js
```

## 使用提示

- 悬浮球默认出现在鼠标所在显示器的右上角，可拖动。点击展开面板，按 `Esc` 或点右上角 ⌃ 收起；右键打开快捷菜单。
- 托盘图标：左键显示或隐藏悬浮球，右键打开菜单。Windows 10 默认把新图标收进任务栏右下角的 `^` 溢出区，可以把图标拖到任务栏上常驻。
- 首次启动会在后台补录本机已有的历史日志，进度显示在「用量统计」页。
- 数据目录：`%APPDATA%\Token 悬浮球\`，包括 `settings.json`、`usage.db` 和 `speed-stats.json`。退出应用后删除该目录即可重置。
- 环境变量 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 可覆盖 Codex 和 Claude Code 的默认目录；Claude 桌面版在 `%LOCALAPPDATA%` 下的本地会话也会自动读取。
- 工具装在 WSL 里时，在「数据来源」中点「在 WSL 中查找」（逻辑见 `src/main/wsl.js`，测试为 `tools/verify-wsl.js`）。
- 设置 `TOKEN_FLOAT_DEBUG=1` 后启动会输出窗口几何和渲染诊断日志。

## 多语言

界面文字集中在 [`src/shared/i18n.js`](src/shared/i18n.js)，中英文各一份词条表，主进程（托盘、菜单、对话框）和两个页面共用。新增界面文字时，请同时补上 `zh` 和 `en` 两条。

## 开发文档

代码结构、与 Swift 原版的模块对照、关键算法和安全约定见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。
