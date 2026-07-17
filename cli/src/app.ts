// 主流程分发：REPL 或 one-shot。
// 本模块（及其依赖的核心模块）必须经 index.ts 完成 env 注入后动态 import。
import type { ChatMode } from '@/lib/modes/types'
import { checkContentSafety } from '@/lib/security-core'
import { yellow } from './ansi'
import { isEnvConfigComplete, type CliConfig } from './config'
import { autoExportSession, exportSessionToFile } from './export'
import { getLabels } from './i18n'
import { runCompareTurn, runReview, runRevise, runRoundtable, type SessionIO } from './session'
import { newConversationMeta, saveSession } from './storage'
import { startRepl } from './repl'
import type { SavedConversation } from '@/lib/session-types'

export interface AppOptions {
  config: CliConfig
  mode: ChatMode
  question?: string
  rounds: number
  json: boolean
  noSave: boolean
  exportPath?: string
  /** 用旧版 readline REPL 代替 TUI */
  plain?: boolean
}

export async function runApp(options: AppOptions): Promise<number> {
  const labels = getLabels(options.config.language)

  if (!isEnvConfigComplete()) {
    process.stderr.write(`${yellow(labels.configIncomplete)}\n`)
    return 1
  }

  if (options.question === undefined) {
    // 交互模式默认 TUI；--plain 或非 TTY 环境降级为 readline REPL
    if (!options.plain && process.stdout.isTTY && process.stdin.isTTY) {
      const { runTui } = await import('./tui/run')
      await runTui({
        config: options.config,
        mode: options.mode,
        rounds: options.rounds,
        noSave: options.noSave,
      })
      return 0
    }
    await startRepl({
      config: options.config,
      mode: options.mode,
      rounds: options.rounds,
      noSave: options.noSave,
    })
    return 0
  }

  return runOneShot(options, labels)
}

async function runOneShot(options: AppOptions, labels: ReturnType<typeof getLabels>): Promise<number> {
  const question = options.question!.trim()
  if (!question) {
    process.stderr.write('empty question\n')
    return 1
  }

  const safety = checkContentSafety(question)
  if (!safety.ok) {
    process.stderr.write(`${yellow(labels.contentWarning)}\n`)
    return 1
  }

  const meta = newConversationMeta(options.mode, question)
  let content: SavedConversation = { userMessage: question, mode: options.mode }

  const io: SessionIO = {
    promptUser: null,
    out: process.stdout,
    json: options.json,
    labels,
    // 逐 speaker 增量落盘 + 自动导出：进程被杀时已完成内容不丢。中途失败
    // 静默（结束时会再写一次并显式报告）
    ...(options.noSave
      ? {}
      : {
          onProgress: (snapshot: SavedConversation) => {
            content = snapshot
            try {
              saveSession(meta, content)
              autoExportSession(options.config, meta, content)
            } catch {
              /* 末尾的落盘/导出会再试并显式报错 */
            }
          },
        }),
  }

  if (options.mode === 'compare') {
    const turn = await runCompareTurn([], question, io)
    content.compareHistory = [turn]
  } else if (options.mode === 'roundtable') {
    const result = await runRoundtable(question, options.rounds, io)
    content = result.content
  } else {
    // review one-shot：generate → review → revise 完整流水线
    const result = await runReview(question, io)
    content.messages = result.messages
    if (result.generatorOutput && result.reviewerOutput) {
      const revised = await runRevise(question, result.generatorOutput, result.reviewerOutput, io)
      content.messages = [...content.messages, ...revised]
    }
  }

  // 提示信息走 stderr，保证 stdout 在 --json 管道下只有事件流
  if (!options.noSave) {
    const file = saveSession(meta, content)
    process.stderr.write(`${labels.saved(file)}\n`)
    try {
      autoExportSession(options.config, meta, content)
    } catch (error) {
      process.stderr.write(`${yellow(labels.autoExportFailed((error as Error).message))}\n`)
    }
  }
  if (options.exportPath !== undefined) {
    const file = exportSessionToFile(meta, content, options.exportPath || undefined)
    process.stderr.write(`${labels.exported(file)}\n`)
  }
  return 0
}
