# 参与贡献 / Contributing

欢迎提交 Issue 和 Pull Request。

## 仓库结构

```
windows/   Windows 版（Electron），说明见 windows/README.md
macos/     macOS 版（Swift / SwiftUI），说明见 macos/README.md
.github/   CI、发布流程和 Issue 模板
```

## 报告问题

提交 Issue 时请附上：

- 平台（Windows / macOS）和系统版本
- 应用版本（「设置 → 关于」）
- 复现步骤，以及预期与实际的表现

**请不要上传会话日志原文**，里面可能包含你的对话内容、代码和路径。如果问题和某条日志的解析有关，请先删掉内容字段，只保留结构和用量字段。

## 提交代码

1. Fork 仓库，从 `main` 创建分支。
2. 保持改动聚焦：一个 PR 只解决一件事。
3. 提交前在本地验证：

   **Windows**（在 `windows/` 目录下）：

   ```powershell
   npm ci
   npm run check
   node tools/verify-windows.js
   node tools/verify-speed-stats.js
   node tools/verify-codex-rate.js
   node tools/verify-cat.js
   node tools/verify-wsl.js
   ```

   **macOS**：

   ```sh
   swiftc macos/AntigravityProtobuf.swift macos/checks/antigravity-check/main.swift -o /tmp/antigravity-check && /tmp/antigravity-check
   bash macos/build.sh
   ```

4. 改了界面就附上截图（中文和英文界面各一张）。
5. 新增界面文字时同时提供中文和英文：Windows 写在 `windows/src/shared/i18n.js`，macOS 用 `tr("中文", "English")`。
6. 修改数据解析或去重逻辑前，先阅读 [windows/docs/DEVELOPMENT.md](windows/docs/DEVELOPMENT.md) 中的「关键算法」。两个版本的算法应保持一致。

CI 会在每个 PR 上运行 Windows 的验证脚本并编译 macOS 版。

## 代码约定

- Windows 主进程使用 CommonJS 和 `'use strict'`，不引入运行时第三方依赖。
- 渲染日志中的文本一律用 `textContent`，不要用 `innerHTML`。
- 渲染进程的新能力必须通过 `preload.js` 暴露，主进程要校验收到的参数。
- 不要提交构建产物（`windows/dist/`、`macos/build/`）、`node_modules/`，也不要提交任何个人数据或日志。

提交贡献即表示你同意以 [MIT 许可](LICENSE) 发布你的代码。
