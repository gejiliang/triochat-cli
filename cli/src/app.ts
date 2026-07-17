// 主流程分发：REPL 或 one-shot。
// 本模块（及其依赖的核心模块）必须经 index.ts 完成 env 注入后动态 import。
import type { ChatMode, SpeakerConfig } from '@/lib/modes/types'
import { getModeConfig } from '@/lib/modes/registry'
import { checkContentSafety } from '@/lib/security-core'
import { yellow } from './ansi'
import { isEnvConfigComplete, readEnvSlots, type CliConfig } from './config'
import { autoExportSession, exportSessionToFile } from './export'
import { getLabels } from './i18n'
import { listPersonas } from './personas'
import { buildSpeakers, participantsFromSelection, participantsSummary, type ParticipantRecord } from './participants'
import { runCompareTurn, runReview, runRoundtable, runSoloTurn, type SessionIO } from './session'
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
  /** --persona <id或名>：solo one-shot 场景下第一个参与者的角色（其余组合场景不支持，见 README） */
  persona?: string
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

  // --persona 只对 solo one-shot 生效（单模型场景的第一个参与者；其余组合
  // 场景 one-shot 不支持角色，见 README，用 TUI 配置）
  let speakers: SpeakerConfig[] | undefined
  let participants: ParticipantRecord[] | undefined
  if (options.mode === 'solo' && options.persona) {
    const persona = listPersonas().find(p => p.id === options.persona || p.name === options.persona)
    const slot = readEnvSlots()[0]
    if (persona && slot) {
      const selection = [{ slot, persona }]
      speakers = buildSpeakers('solo', selection)
      participants = participantsFromSelection(selection)
    }
  }

  let content: SavedConversation = {
    userMessage: question,
    mode: options.mode,
    participants: participants ?? participantsSummary(speakers ?? getModeConfig(options.mode).speakers),
  }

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
            // session.ts 的快照不携带 participants（CLI 层专属元数据），合并回去
            content = { ...snapshot, participants: content.participants }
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
    const turn = await runCompareTurn([], question, io, speakers)
    content.compareHistory = [turn]
  } else if (options.mode === 'roundtable') {
    const result = await runRoundtable(question, options.rounds, io, speakers)
    content = { ...result.content, participants: content.participants }
  } else if (options.mode === 'solo') {
    const result = await runSoloTurn([], question, io, speakers?.[0])
    content.soloHistory = [
      { role: 'user', content: question },
      { role: 'assistant', content: result.content },
    ]
  } else {
    // review one-shot：generate → review →（多数 REVISE 时自动修订，见 runReview）
    const result = await runReview(question, io, speakers)
    content.messages = result.messages
    if (result.decision) {
      process.stderr.write(`${labels.reviewVote(result.approve ?? 0, result.revise ?? 0, result.decision)}\n`)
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
