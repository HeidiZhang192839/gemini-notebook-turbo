# Gemini & Notebook Turbo

<p>
  <a href="https://github.com/HeidiZhang192839/gemini-notebook-turbo"><img src="https://img.shields.io/badge/%E4%B8%AD%E6%96%87-e8edf3?style=for-the-badge" height="32" alt="中文"></a>&nbsp;
  <a href="./README.en.md"><img src="https://img.shields.io/badge/English-0b57d0?style=for-the-badge" height="32" alt="English"></a>
</p>

[![v1.0.0](https://img.shields.io/badge/version-1.0.0-0b57d0?style=flat-square)](https://github.com/HeidiZhang192839/gemini-notebook-turbo/releases/tag/v1.0.0)
[![License: MIT](https://img.shields.io/badge/license-MIT-444746?style=flat-square)](./LICENSE)
[![Tests](https://img.shields.io/badge/tests-60%20passing-188038?style=flat-square)](#development--tests)

A zero-dependency userscript that eliminates lag in long **Gemini Web** and **NotebookLM** conversations. Single file, native Gemini Material 3 UI, automatic light/dark theme sync.

## Features

- **Smooth Long Conversations**: Parks offscreen turns in detached `DocumentFragment`s, trims hidden MathML and collapsed `<model-thoughts>`, and keeps active DOM lightweight.
- **Faster Cold Start**: Skips initial offscreen layout and caches KaTeX formulas & sanitized templates locally in `IndexedDB`.
- **Custom Chat Column Width**: Live slider (`560–2000 px`) with one-click reset to native width.
- **Right-Side Timeline Rail**: Hover to preview any turn, click or drag to jump instantly, auto-adjusting around sidebars and Canvas.
- **Instant Memory Search (`Alt+F`)**: Search across both live and hibernated turns and jump straight to the match.
- **Notebook Focus Options**: One-click toggles to hide side panels or inline source cards.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. Click **[Install gemini-notebook-turbo.user.js](https://raw.githubusercontent.com/HeidiZhang192839/gemini-notebook-turbo/main/gemini-notebook-turbo.user.js)** and confirm in your extension (auto-updates enabled).
3. Refresh [gemini.google.com](https://gemini.google.com/) or [notebooklm.google.com](https://notebooklm.google.com/) — look for `✦ Gemini Turbo` in the bottom-right corner.

## How It Works

![Four-Layer Optimization Pipeline](./docs/images/architecture.svg)

Runs 100% locally with zero network requests; switch the preset to Off at any time to restore the page cleanly.

## Live Demos (100k+ Node Math Chat)

**Right-Side Timeline Rail: Hover preview & instant jump across hibernated turns**

![Timeline rail jump demo](./docs/images/demo-rail.gif)

**Zero-Lag Native Typing (123k DOM nodes offloaded)**

![Smooth native IME typing demo](./docs/images/demo-typing.gif)

**Smooth Scrolling Through Heavy KaTeX Equations**

![Smooth scrolling demo](./docs/images/demo-scroll.gif)

**Light / Dark Native UI, Control Panel & Instant Full-Chat Search (`Alt+F`)**

![Light mode: 92.9k nodes saved](./docs/images/overview-light.png)
![Dark mode: instant memory search and control panel](./docs/images/overview-dark.png)

## Shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt + F` | Open instant full-chat search |
| `Alt + ↑` / `Alt + ↓` | Jump to previous / next turn |
| Bottom-right pill / `Esc` | Toggle settings panel |

## Development & Tests

```bash
node --check gemini-notebook-turbo.user.js
node --test tests/gemini-notebook-turbo.test.cjs
```
