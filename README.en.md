# Token Float

[简体中文](README.md) · English

A desktop widget that shows the live **output speed (tokens/s)** and **token usage** of AI coding assistants. Available for **Windows** and **macOS**, with a **Chinese / English** UI.

| | Windows | macOS (beta) |
|---|---|---|
| Built with | Electron | Native Swift / SwiftUI |
| Sources | ChatGPT (Codex), Claude Code, Antigravity | Codex, Claude Code, Antigravity |
| Shows in | Floating ball / system tray | Floating ball / menu bar |
| Requires | Windows 10 / 11 (x64) | macOS 13+ (universal: Apple silicon and Intel) |
| Source | [`windows/`](windows/) | [`macos/`](macos/) |

> **The macOS version is a beta**: it builds and passes the automated checks on GitHub's Mac runners but has not been fully tested on a real Mac yet. Please [open an issue](https://github.com/mds-AI007/token-float-desktop/issues) if something goes wrong.

## Screenshots

<p align="center">
  <img src="docs/images/panel-en-dark.png" alt="Expanded panel" width="300">
  <img src="docs/images/history-en-dark.png" alt="Usage statistics (dark)" width="480">
</p>
<p align="center">
  <img src="docs/images/history-en-light.png" alt="Usage statistics (light)" width="400">
  <img src="docs/images/general-en-dark.png" alt="Settings: General" width="400">
</p>

> Screenshots show the Windows version with demo data. The macOS version has a native UI with the same features; macOS screenshots are still to be added. The UI also comes in Chinese, see the [Chinese README](README.md).

## Features

- **Floating ball**: always on top and shows the combined output speed. An optional running cat speeds up with the rate.
- **Expanded panel**: live speed and today's token total for each source, plus a list of conversations. The Windows version also shows today's average speed and time to first token (TTFT).
- **Antigravity statistics**: reads the usage metadata from the local conversation databases and counts input, output, cache-read and cache-write tokens; speed is estimated from the output size and duration of each request. Both versions support it.
- **Usage statistics**: a token activity heatmap (daily / weekly / cumulative) with a per-source filter.
- **Local ledger**: usage history lives in a local SQLite database and survives deletion of the original logs.
- **Light / dark / system theme**: choose in Settings → General → Appearance. The floating ball and the settings window switch together; "System" follows the OS, including its automatic light/dark switching.
- **Bilingual**: choose System, 中文 or English in Settings → General → 语言 / Language. The change applies immediately.

## Download

Get the latest version from [Releases](https://github.com/mds-AI007/token-float-desktop/releases):

| File | Description |
|---|---|
| `token-float-<version>-setup.exe` | Windows installer. No admin rights needed. |
| `token-float-<version>-portable.exe` | Windows portable build, a single file. |
| `token-float-<version>-macos-universal.zip` | macOS app (beta) for Apple silicon and Intel. Unzip and move "Token 悬浮球.app" to Applications. |

The builds are **not code-signed**:

- **Windows**: if SmartScreen warns you, click "More info → Run anyway".
- **macOS**: if the first launch is blocked, right-click the app in Finder and choose Open, or run `xattr -dr com.apple.quarantine "/Applications/Token 悬浮球.app"`.

You can also build from source: see [windows/README.md](windows/README.md) and [macos/README.md](macos/README.md).

## Data sources

| Source | Windows default | macOS default |
|---|---|---|
| Codex / ChatGPT | `%USERPROFILE%\.codex\sessions` | `~/.codex/sessions` |
| Claude Code | `%USERPROFILE%\.claude\projects` | `~/.claude/projects` |
| Antigravity | `%USERPROFILE%\.gemini\antigravity\conversations` | `~/.gemini/antigravity/conversations` |

The app locates data through **the current user's home folder**, not through where the tools are installed, so any user name or install location is detected automatically. Codex and Claude Code also honour the `CODEX_HOME` and `CLAUDE_CONFIG_DIR` environment variables (restart the app after changing them).

Each source can be turned off or pointed at a custom folder in Settings → Data Sources:

- **No data found**: the source shows that its default folder has no data and which folder to pick (for example the one containing `sessions` for Codex).
- **Tools running in WSL (Windows)**: when WSL is installed, click "Search WSL" to search the home folders of every distribution, then click "Use" on a result. The search starts WSL, so it only runs when you click.

### Verify your download (optional)

GitHub computes a SHA-256 digest for every release file and shows it next to the file name on the Release page. To check that a file was not tampered with, compute it yourself and compare:

```powershell
Get-FileHash .\token-float-0.8.0-setup.exe -Algorithm SHA256
```

```sh
shasum -a 256 token-float-0.8.0-macos-universal.zip
```

## Privacy

- **Local, read-only**: the app only reads the logs and databases these tools write on your machine. It never modifies them and sends no telemetry.
- **Minimal storage**: the ledger keeps daily totals and hashed dedup keys only. No conversation text, titles or paths are stored.
- **Network**: the Windows version makes no network requests. The macOS version periodically asks the GitHub API whether this repository has a newer release (no login, no personal data).

## Disclaimer

- **Unofficial**: this is an independent open-source tool. It is **not affiliated with, authorized by or endorsed by** OpenAI, Anthropic or Google, or their products (ChatGPT, Codex, Claude, Claude Code, Gemini, Antigravity). These names and trademarks belong to their owners and are used only to say which sources the tool reads.
- **Estimates only**: token counts and speeds are estimated from local logs. They may differ from the provider's real metering and billing and **must not be used for billing, reconciliation or quota decisions**.
- **Third-party data formats**: the log and database formats of those tools are not guaranteed to be stable; an update may break reading until this tool is updated.
- **No warranty**: provided "as is" under the [MIT License](LICENSE), without warranty of any kind. Use at your own risk.
- **Unsigned builds**: see "Download" above.
- **Third-party components**: see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and follow the [Code of Conduct](CODE_OF_CONDUCT.md) first, and report security issues privately as described in [SECURITY.md](SECURITY.md).

## Acknowledgements

Both versions build on [sixiaohanle/token-float](https://github.com/sixiaohanle/token-float): the parsing algorithms and the cat animation assets come from that project.

## License

[MIT](LICENSE). The original author's copyright notice is kept in the license file.
