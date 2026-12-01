# 第三方组件声明 / Third-Party Notices

## 项目本身

- 本项目以 [MIT 许可](LICENSE)发布。
- 数据解析算法、macOS 版代码和小猫动画素材（`KittenRun60.png`、`KittenStart60.png`、`KittenStop60.png`、`KittenRest.png`）来自 [sixiaohanle/token-float](https://github.com/sixiaohanle/token-float)，该项目同样使用 MIT 许可，版权声明保留在 [LICENSE](LICENSE) 中。
- Windows 版图标（`windows/assets/icon-source.png` 及由它生成的 `icon*.png`、`icon.ico`）由项目维护者使用 AI 图像生成工具创作，在维护者享有的权利范围内随本项目以 MIT 许可发布。AI 生成内容的版权归属在不同国家和地区尚无统一规定，如你认为其中有侵权内容，请通过 Issue 告知，我们会及时处理。

## Windows 版打包的组件

Windows 安装包和便携版由 [Electron](https://www.electronjs.org/) 打包，包含：

| 组件 | 许可 | 说明 |
|---|---|---|
| Electron | MIT | 应用运行时 |
| Chromium | BSD-3-Clause 及其他 | 内含大量第三方组件，完整许可文本见安装目录中的 `LICENSES.chromium.html` |
| Node.js | MIT 及其他 | 内置于 Electron；本项目使用其内置的 `node:sqlite` 模块 |

打包出的应用中附带 Electron 的 `LICENSE` 和 `LICENSES.chromium.html`，请勿删除。

本项目**没有任何运行时第三方 npm 依赖**。开发依赖只有 `electron` 和 `electron-builder`（均为 MIT），不会进入发布的应用。

## macOS 版

macOS 版用 Swift 编写，只使用系统自带的框架（Foundation、AppKit、SwiftUI、SQLite3、CryptoKit 等），不包含第三方代码库。

## 商标

OpenAI、ChatGPT、Codex、Anthropic、Claude、Claude Code、Google、Gemini、Antigravity 等名称和商标归各自所有者所有。本项目与它们没有关联，也未获得其授权或背书。
