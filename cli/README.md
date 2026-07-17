# triochat

三人行 TrioChat 的终端版本 —— 全屏 TUI 里让多个 AI 模型同台对话。本地运行、自带 API key、无需账号。

- **交互式 TUI**（默认）：compare 模式多列并行流式输出（最多 **6 个模型**同台，超宽自动换行），roundtable/review 时间线滚动，底部输入框 + 命令
- **TUI 配置向导**：自动拉取端点的模型列表（`GET /v1/models`），↑↓ + 空格勾选即可，无需手输模型名
- **Prompt 自定义**：`~/.triochat/prompts/*.md` 覆盖每个角色的 system prompt（`triochat prompts --init` 生成默认文件），脚本可用 `LLM_PROMPT_*` 环境变量
- **`/` 命令菜单**：输入 `/` 弹出命令提示，↑↓ 选择、Tab 补全，带参命令（`/mode` `/lang` `/load`）自动展开参数选项
- **耗时与 token 统计**：每个发言者显示生成耗时和 token 数，每次生成有汇总行，状态栏显示会话累计（需网关支持 `stream_options.include_usage`）
- **一次性 / 管道模式**：`triochat "问题"`、`--json` NDJSON 事件流，适合脚本
- **纯文本 REPL**：`--plain`，无 TUI 的降级交互

Web 版：[triochat.me](https://triochat.me)

## 安装

```bash
npx triochat                          # 直接运行
npm i -g triochat                     # 或全局安装
brew install gejiliang/tap/triochat   # 或 Homebrew
```

首次运行进入 TUI 配置向导：**支持配置多个 provider**（one-api / new-api / SiliconFlow / OpenRouter / ollama / vLLM 均可），每个 provider 填 baseURL + API key 后自动拉取模型列表，模型槽位（**1-6 个**）可**跨 provider 混用**（如槽位 A 走网关、槽位 B 走本地 ollama），写入 `~/.triochat/config.json`。**启动前配置已完整（配置文件或环境变量）则不会进入向导**——适合脚本和 CI：

```bash
LLM_BASE_URL=https://your-gateway.com/v1 LLM_API_KEY=sk-xxx LLM_MODEL_A=your-model \
  npx triochat "问题"
```

## 三种模式

| 模式 | 说明 | 用哪些槽位 |
|------|------|-----------|
| `compare` | 所有槽位模型并行回答同一问题，选出最佳回复继续多轮对话 | 全部（最多 6 个） |
| `roundtable` | 圆桌辩论：正方 → 反方 → 综合者多轮讨论，轮间可插入主持引导，最后生成结论 | 前 3 个 |
| `review` | 生成 → 审查 → 修订三阶段流水线 | 前 2 个 |

## 用法

```bash
triochat                              # 交互式 TUI
triochat "用一句话解释 TCP 和 UDP 的区别"   # 一次性提问（compare 模式）
triochat -m roundtable "远程办公利大于弊吗" --rounds 2
triochat -m review "写一段产品简介" --export intro.md
echo "问题" | triochat --json          # NDJSON 事件流，便于管道处理
triochat config                       # 查看配置（key 打码）
triochat config --init                # 重新配置
```

TUI 内输入 `/` 弹出命令菜单（↑↓ 选择、Tab 补全、Enter 执行）：`/mode` `/new` `/list` `/load` `/export` `/model`（重新选模型）`/config`（重新配置）`/lang` 等。生成中 Esc 或 Ctrl+C 中断当前生成；compare 完成后输入数字选择最佳回复继续多轮。

**每场对话可选模型阵容**：`/new` 或 `/mode` 开新会话时弹出选择器，空格按顺序勾选本场要用的模型（勾选顺序 = compare 列顺序 / roundtable 的支持者→批判者→综合者 / review 的生成者→审查者），直接 Enter 或 Esc 一键沿用当前阵容。只影响本场（不写配置），重启回到 config.json 的默认槽位。

## 配置

`~/.triochat/config.json`（目录可用 `TRIOCHAT_HOME` 覆盖）：

```jsonc
{
  "version": 1,
  "language": "zh",           // zh | en
  "providers": [              // 1 个或多个 OpenAI 兼容端点
    { "name": "my-gateway", "baseUrl": "https://your-gateway.com/v1", "apiKey": "sk-..." },
    { "name": "ollama", "baseUrl": "http://localhost:11434/v1", "apiKey": "ollama" }
  ],
  "slots": [                  // 模型槽位 1-6 个，不足 3 个循环复用；可跨 provider
    { "model": "deepseek-v4", "provider": "my-gateway" },
    { "model": "llama3.3", "provider": "ollama" }
  ],
  "maxTokens": 4000,          // 推理模型（思考型）建议 ≥4000（128-32768）
  "exportDir": "~/Downloads", // 手动 /export 的默认目录（可选，默认 ~/Downloads）
  "autoExport": true,                      // 自动导出开关（可选，默认开启；false 关闭）
  "autoExportDir": "~/Documents/TrioChat", // 自动导出目录（可选，默认 ~/Documents/TrioChat）
  "answerRange": "200-400"    // 默认回答字数区间（可选）；问题中明确要求篇幅时以用户为准
}
```

旧版单端点格式（顶层 `baseUrl`/`apiKey`/`models`）会自动迁移，无需手工改。

环境变量优先于配置文件（免配置文件直接运行）：

| 变量 | 说明 |
|------|------|
| `LLM_BASE_URL` / `LLM_API_KEY` | 全局端点与共享 key |
| `LLM_MODEL_A` ... `LLM_MODEL_F` | 最多 6 个槽位的模型名；只设 A-C 中的部分会循环补齐到 3，D-F 需连续设置（`_LABEL` 可选显示名） |
| `LLM_MODEL_A_BASE_URL` / `_API_KEY` 等 | 槽位专属端点/key（多 provider 场景，优先于全局） |
| `LLM_MAX_TOKENS` / `LLM_ANSWER_RANGE` | 输出上限 / 回答字数区间 |
| `LLM_PROMPT_COMPARE` 等 | 角色 prompt 覆盖（见下节），优先于 prompt 文件 |

会话自动保存到 `~/.triochat/sessions/`（JSON，`/load` 可回放），同时**自动导出 Markdown** 到 `autoExportDir`（默认 `~/Documents/TrioChat`，一场对话一个文件、随对话进行实时更新，含 AI 生成内容标注；`"autoExport": false` 可关闭）。`/export [路径]` 仍可手动导出一份到任意位置（默认 `exportDir`）。

## 自定义 Prompt

每个角色的 system prompt 都可以整体替换——放一个同名 Markdown 文件到 `~/.triochat/prompts/` 即可，下次启动生效：

```bash
triochat prompts --init    # 把内置默认 prompt 生成为文件（已有的不覆盖）
triochat prompts           # 查看每个角色当前用的是 默认 / 自定义 / env
```

| 文件 | 覆盖的角色 |
|------|-----------|
| `compare.md` | compare 模式全部回答者共用 |
| `roundtable.advocate.md` / `roundtable.critic.md` / `roundtable.synthesizer.md` | 圆桌三角色（正方/反方/综合者） |
| `review.generator.md` / `review.reviewer.md` | 审查模式的生成者/审查者 |

说明：

- 自定义 prompt **整体替换**默认值，包括默认里的篇幅指令（`answerRange` 不再自动注入，需要就写进你的 prompt）
- roundtable 的互相引用协议（「引用@角色」等讨论规则）由编排层追加，不受覆盖影响——你只定义角色人设
- 删除文件即恢复内置默认；脚本场景可用 `LLM_PROMPT_ROUNDTABLE_CRITIC` 等 env 直接注入（优先于文件）

## 开发

源码在 [triochat-cli](https://github.com/gejiliang/triochat-cli) 仓库：`cli/` 是 CLI 本体，`src/lib` 是与 TrioChat Web 版共享的核心编排层（模式编排、多 provider、安全校验，由主仓单向同步）。tsup 打包为单文件；TUI 基于 ink + React，运行时依赖为 `openai` / `ink` / `react` / `ink-text-input`。

```bash
cd cli
npm install
npm run build       # 打包 dist/index.js
npm run typecheck
```

完整测试套件（Web + CLI 共 380+ 用例）在主仓运行，每个发布版本发版前全量通过。
