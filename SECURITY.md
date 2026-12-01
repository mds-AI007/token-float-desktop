# 安全策略 / Security Policy

## 支持的版本

只有最新发布的版本会收到安全修复。

## 报告漏洞

**请不要在公开 Issue 中报告安全漏洞。**

请通过 GitHub 的[私密漏洞报告](https://github.com/mds-AI007/token-float-desktop/security/advisories/new)提交，并尽量包含：

- 平台（Windows / macOS）、应用版本和系统版本
- 复现步骤或概念验证
- 可能造成的影响

我们会尽快确认；修复发布后，如果你愿意，会公开致谢。

## 项目的安全边界

- 两个版本都只读取本机文件，不上报数据；第三方工具的日志和数据库一律只读打开。
- Windows 版完全不联网。渲染进程开启 `contextIsolation`、关闭 `nodeIntegration`，只能通过 `preload.js` 暴露的有限接口与主进程通信；窗口禁止跳转和打开新窗口。
- macOS 版只访问 `api.github.com` 查询本仓库的最新版本，请求不带身份信息。
- 发布的安装包没有代码签名。请只从本仓库的 Releases 页面下载。

---

**Please do not report security vulnerabilities in public issues.** Use GitHub's [private vulnerability reporting](https://github.com/mds-AI007/token-float-desktop/security/advisories/new) instead. Only the latest release receives security fixes.
