# TrioChat CLI

三人行 TrioChat 的终端版本 —— 全屏 TUI 里让多个 AI 模型（最多 6 个）同台对话：并行对比、圆桌辩论、生成审查。本地运行、纯 BYOK（自带 API key）、无需账号。

Multi-model AI roundtable in your terminal: compare answers side by side, run structured debates, and review drafts — fully local, bring your own OpenAI-compatible API keys, no account required.

```bash
npx triochat
# 或
brew install gejiliang/tap/triochat
```

**完整文档 / Full docs: [cli/README.md](cli/README.md)** · Web 版: [triochat.me](https://triochat.me)

## 仓库结构

| 目录 | 说明 |
|------|------|
| `cli/` | CLI 本体（npm 包 [`triochat`](https://www.npmjs.com/package/triochat)）：ink TUI、配置向导、会话存储 |
| `src/lib` | 核心编排层：三种模式的编排器、多 provider 解析、prompt 安全与输入校验（与 TrioChat Web 版同源） |
| `src/types` | 共享类型 |

本仓库由 TrioChat 主仓（Web + CLI monorepo）**单向同步**：`src/lib` 与 `cli/` 的改动以主仓为准。欢迎提 issue；PR 会被人工回灌主仓后随下次同步发布。

## 本地构建

```bash
cd cli
npm install
npm run build     # 产出 dist/index.js（单文件，含核心层）
node dist/index.js --help
```

## License

[MIT](LICENSE)
