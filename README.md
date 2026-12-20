# TrioChat CLI

> ## ⚠️ 本仓库已归档（2026-07-30）
>
> TrioChat CLI 的源码已并入 TrioChat 主仓的 monorepo，路径 `packages/cli/`。
> 本仓库转为**只读归档**，不再接受改动，也不再同步。
>
> - 源码与 issue：<https://github.com/gejiliang/trio>
> - npm 包不受影响，安装方式不变：`npx triochat` / `brew install gejiliang/tap/triochat`
>
> 合并原因：本仓库与主仓之前靠单向脚本同步同一份代码，两边各存一份
> `prompt-safety.ts` 与 `security-core.ts`（安全核心），有静默分叉风险；
> 而两个 repo 的存在只为不同的分发渠道，分发渠道不需要 repo 边界。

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

[MITNC-1.0](LICENSE) (`LicenseRef-MITNC-1.0`) — MIT + NO CLAUDE License.
