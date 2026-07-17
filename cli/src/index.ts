// CLI 入口。职责：解析参数 → 加载/引导配置 → 注入 env → 动态加载业务代码。
// 严禁在此静态 import ../src 核心模块（security-core 的常量在模块加载时读 env）。
import { parseArgs } from 'node:util'
import type { ChatMode } from '@/lib/modes/types'
import { setColorEnabled } from './ansi'
import {
  applyConfigToEnv,
  formatConfigForDisplay,
  isEnvConfigComplete,
  loadConfig,
  normalizeModelEnv,
  runSetupWizard,
  type CliConfig,
} from './config'
import {
  applyPromptFilesToEnv,
  getPromptsDir,
  promptEnvName,
  promptStatuses,
  PROMPT_KEYS,
  scaffoldPromptFiles,
} from './prompts'

const VERSION = '0.1.0'

const HELP = `triochat v${VERSION} — 三人行 TrioChat 多模型 AI 对话 CLI

用法:
  triochat                          进入交互式 TUI
  triochat "问题"                    一次性提问（默认 compare 模式）
  triochat -m roundtable "问题"      指定模式（compare | roundtable | review | solo）
  triochat -m solo --persona socrates "问题"  单聊模式，指定角色
  echo "问题" | triochat -m review   从 stdin 读入
  triochat config                   查看当前配置（key 打码）
  triochat config --init            重新运行配置向导
  triochat prompts                  查看各角色 prompt 的自定义状态
  triochat prompts --init           生成默认 prompt 文件供修改（~/.triochat/prompts/）

选项:
  -m, --mode <mode>    模式: compare | roundtable | review | solo（默认 compare）
      --persona <id或名>  角色（仅 solo one-shot 生效，如 socrates / 苏格拉底）
      --rounds <n>     roundtable 轮数 1-3（默认 3）
      --json           以 NDJSON 输出原始事件流（配合管道）
      --export [路径]  结束后导出 Markdown
      --no-save        不保存本地会话
      --no-color       关闭彩色输出
      --plain          用纯文本 REPL 代替 TUI
      --lang <zh|en>   界面语言（覆盖配置）
  -v, --version        版本
  -h, --help           帮助

配置任意 OpenAI 兼容端点（one-api / new-api / SiliconFlow / OpenRouter / ollama ...）。
配置文件: ~/.triochat/config.json（TRIOCHAT_HOME 可覆盖目录）
环境变量优先于配置文件: LLM_BASE_URL / LLM_API_KEY / LLM_MODEL_A..F / LLM_MAX_TOKENS
模型槽位最多 6 个，选几个用几个：compare 全部并行、roundtable 依次担任圆桌角色、
review 首位生成+其余审查、solo 只用第一个。TUI 内 /new /mode 可选角色（内置 10 位历史智者
或自定义），review 多个审查者投票决定是否自动修订
自定义 prompt: ~/.triochat/prompts/*.md 或 LLM_PROMPT_* 环境变量（见 triochat prompts）
启动前配置完整（配置文件或环境变量）则不会进入向导`

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: {
      mode: { type: 'string', short: 'm' },
      persona: { type: 'string' },
      rounds: { type: 'string' },
      json: { type: 'boolean', default: false },
      export: { type: 'string' },
      'no-save': { type: 'boolean', default: false },
      'no-color': { type: 'boolean', default: false },
      plain: { type: 'boolean', default: false },
      lang: { type: 'string' },
      init: { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  })

  if (values.help) {
    process.stdout.write(HELP + '\n')
    return 0
  }
  if (values.version) {
    process.stdout.write(`triochat v${VERSION}\n`)
    return 0
  }
  if (values['no-color'] || values.json) setColorEnabled(false)

  // config 子命令
  if (positionals[0] === 'config') {
    if (values.init) {
      if (!values.plain && process.stdin.isTTY && process.stdout.isTTY) {
        const { runSetupWizardTui } = await import('./tui/run-wizard')
        await runSetupWizardTui(loadConfig())
      } else {
        await runSetupWizard(loadConfig())
      }
      return 0
    }
    const config = loadConfig()
    if (!config) {
      process.stderr.write('未找到配置，运行 triochat config --init 初始化\n')
      return 1
    }
    process.stdout.write(formatConfigForDisplay(config) + '\n')
    return 0
  }

  // prompts 子命令：自定义 prompt 状态 / 生成默认文件
  if (positionals[0] === 'prompts') {
    return runPromptsCommand(Boolean(values.init))
  }

  // 配置来源优先级：env > config.json > 向导。
  // 启动前已配置完整（含纯 env、无 config.json 的场景）则不进向导。
  let config: CliConfig | null = loadConfig()
  if (config) applyConfigToEnv(config)
  normalizeModelEnv()

  if (!isEnvConfigComplete()) {
    if (!process.stdin.isTTY) {
      process.stderr.write(
        '配置不完整：需要 baseURL、API key 和模型。请运行 triochat config --init，' +
        '或设置 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL_A 环境变量\n'
      )
      return 1
    }
    if (!values.plain && process.stdout.isTTY) {
      const { runSetupWizardTui } = await import('./tui/run-wizard')
      config = await runSetupWizardTui(config)
      if (!config) return 1 // 向导被取消
    } else {
      config = await runSetupWizard(config)
    }
    applyConfigToEnv(config)
    normalizeModelEnv()
  }

  // 纯 env 启动（无 config.json）时用默认元配置
  if (!config) {
    config = { version: 1, region: 'cn', language: 'zh', providers: [], slots: [], apiKeys: {} }
  }
  if (values.lang === 'zh' || values.lang === 'en') {
    config = { ...config, language: values.lang }
  }

  // 校验参数（env 已注入，此处才能动态 import 核心模块）
  const mode = values.mode || 'compare'
  const { CLI_MODES } = await import('@/lib/modes/registry')
  if (!CLI_MODES.includes(mode as ChatMode)) {
    process.stderr.write(`无效模式: ${mode}（可选 ${CLI_MODES.join(' | ')}）\n`)
    return 1
  }
  const rounds = values.rounds ? Number.parseInt(values.rounds, 10) : 3
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 3) {
    process.stderr.write('--rounds 取值 1-3\n')
    return 1
  }

  // 问题来源：位置参数 > stdin 管道 > 无（进入 REPL）
  let question: string | undefined = positionals[0]
  if (question === undefined && !process.stdin.isTTY) {
    question = await readStdin()
  }

  // 自定义 prompt 文件注入（已设的真实 env 优先）
  applyPromptFilesToEnv()

  // env 注入完成后再加载业务代码（core 常量在模块加载时读 env）
  const { runApp } = await import('./app')
  return runApp({
    config,
    mode: mode as ChatMode,
    question,
    rounds,
    json: values.json,
    noSave: values['no-save'],
    exportPath: values.export,
    plain: values.plain,
    persona: values.persona,
  })
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf-8').trim()
}

async function runPromptsCommand(init: boolean): Promise<number> {
  const config = loadConfig()
  const isZh = (config?.language || 'zh') === 'zh'

  if (init) {
    // 默认 prompt 文本来自核心 mode config（受 answerRange 等 env 影响，
    // 先注入配置保证脚手架内容与当前运行时一致）；清掉 LLM_PROMPT_*
    // 以免已有覆盖被当成"默认"写进文件
    if (config) applyConfigToEnv(config)
    normalizeModelEnv()
    for (const key of PROMPT_KEYS) delete process.env[promptEnvName(key)]
    const { getModeConfig } = await import('@/lib/modes/registry')
    const speakerPrompt = (mode: 'compare' | 'roundtable' | 'review' | 'solo', speakerId?: string): string => {
      const speakers = getModeConfig(mode).speakers
      const speaker = speakerId ? speakers.find(s => s.id === speakerId) : speakers[0]
      return speaker?.systemPrompt || ''
    }
    const written = scaffoldPromptFiles({
      compare: speakerPrompt('compare'),
      'roundtable.advocate': speakerPrompt('roundtable', 'advocate'),
      'roundtable.critic': speakerPrompt('roundtable', 'critic'),
      'roundtable.synthesizer': speakerPrompt('roundtable', 'synthesizer'),
      'review.generator': speakerPrompt('review', 'generator'),
      'review.reviewer': speakerPrompt('review', 'reviewer'),
      solo: speakerPrompt('solo'),
    })
    for (const file of written) process.stdout.write(`+ ${file}\n`)
    process.stdout.write(
      written.length === 0
        ? (isZh ? '所有 prompt 文件已存在，未改动\n' : 'All prompt files already exist; nothing written\n')
        : (isZh
            ? `\n默认 prompt 已生成到 ${getPromptsDir()}\n编辑即生效（下次启动加载）；删除文件恢复内置默认。\n`
            : `\nDefault prompts written to ${getPromptsDir()}\nEdits take effect on next start; delete a file to restore the built-in default.\n`),
    )
    return 0
  }

  for (const status of promptStatuses()) {
    const label = status.source === 'env' ? 'env' : status.source === 'file' ? (isZh ? '自定义' : 'custom') : isZh ? '默认' : 'default'
    const suffix = status.source === 'file' ? `  ${status.file}` : ''
    process.stdout.write(`${status.key.padEnd(24)} ${label}${suffix}\n`)
  }
  process.stdout.write(
    isZh
      ? `\nprompt 目录: ${getPromptsDir()}\n生成默认文件: triochat prompts --init；env 覆盖: ${promptEnvName('compare')} 等\n`
      : `\nPrompts dir: ${getPromptsDir()}\nScaffold defaults: triochat prompts --init; env override: ${promptEnvName('compare')} etc.\n`,
  )
  return 0
}

main()
  .then(code => {
    if (code !== 0) process.exitCode = code
  })
  .catch(error => {
    process.stderr.write(`✖ ${(error as Error).message}\n`)
    process.exitCode = 1
  })
