# Gemini & Notebook Turbo

<p>
  <a href="https://github.com/HeidiZhang192839/gemini-notebook-turbo"><img src="https://img.shields.io/badge/%E4%B8%AD%E6%96%87-0b57d0?style=for-the-badge" height="32" alt="中文"></a>&nbsp;
  <a href="./README.en.md"><img src="https://img.shields.io/badge/English-e8edf3?style=for-the-badge" height="32" alt="English"></a>
</p>

[![v1.0.0](https://img.shields.io/badge/version-1.0.0-0b57d0?style=flat-square)](https://github.com/HeidiZhang192839/gemini-notebook-turbo/releases/tag/v1.0.0)
[![License: MIT](https://img.shields.io/badge/license-MIT-444746?style=flat-square)](./LICENSE)
[![Tests](https://img.shields.io/badge/tests-60%20passing-188038?style=flat-square)](#开发与测试)

让 **Gemini 网页端** 和 **NotebookLM** 的长对话不再卡顿的油猴脚本。单文件零依赖，界面贴近 Gemini 原生 Material 3 风格，自动跟随明暗主题。

## 功能

- **长对话不卡顿**：自动休眠屏幕外的历史对话，清理隐藏 MathML 与已折叠的思考过程，保持页面轻量。
- **冷启动加速**：首屏跳过旧轮次排版，并本地缓存 KaTeX 公式与渲染模板，二次打开长对话更快。
- **对话栏宽度调节**：面板滑块实时调整宽度（`560–2000 px`），支持一键恢复默认。
- **右侧快捷拉条**：悬停预览每轮问题，拖拽或点击快速跳转，自动避让侧栏与 Canvas。
- **全文内存闪搜（`Alt+F`）**：直接搜索所有轮次（包括已休眠的历史），点击即定位唤醒。
- **Notebook 专注模式**：一键隐藏两侧栏或内联来源卡片。

## 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)。
2. 点击 **[一键安装 gemini-notebook-turbo.user.js](https://raw.githubusercontent.com/HeidiZhang192839/gemini-notebook-turbo/main/gemini-notebook-turbo.user.js)**，在扩展弹窗中确认安装即可（支持自动更新）。
3. 刷新 [gemini.google.com](https://gemini.google.com/) / [notebooklm.google.com](https://notebooklm.google.com/)，右下角出现 `✦ Gemini Turbo` 即生效。

## 工作原理

![四层优化流水线](./docs/images/architecture.svg)

全部逻辑仅在本地运行，不发起任何网络请求；在面板切到「关闭」即可完整还原页面原始状态。

## 实测效果（10 万+ 节点长公式对话）

**右侧快捷拉条：悬停预览 & 一键唤醒跳转**

![右侧快捷拉条跳转演示](./docs/images/demo-rail.gif)

**原生输入框打字：省下 123k 节点，中文输入零延迟**

![长对话原生输入框流畅打字](./docs/images/demo-typing.gif)

**多公式长对话丝滑滚动**

![多公式长对话滚动演示](./docs/images/demo-scroll.gif)

**浅色 / 深色原生界面、控制面板与全文内存闪搜（`Alt+F`）**

![浅色模式实测：节省 92.9k 节点](./docs/images/overview-light.png)
![深色模式实测：全文内存闪搜与控制面板](./docs/images/overview-dark.png)

## 快捷键

| 按键 | 说明 |
| --- | --- |
| `Alt + F` | 全文闪搜 |
| `Alt + ↑` / `Alt + ↓` | 上一轮 / 下一轮 |
| 右下角胶囊 / `Esc` | 打开或关闭设置面板 |

## 开发与测试

```bash
node --check gemini-notebook-turbo.user.js
node --test tests/gemini-notebook-turbo.test.cjs
```
