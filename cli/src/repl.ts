// 交互式 REPL 循环
import readline from 'node:readline/promises'
import type { ChatMode } from '@/lib/modes/types'
import { checkContentSafety } from '@/lib/security-core'
import type { ConversationMeta, SavedConversation } from '@/lib/session-types'
import { bold, dim, red, yellow } from './ansi'
import { parseReplCommand } from './commands'
import {
  applyEnvSlots,
  envSlotLabel,
  getConfigPath,
  loadConfig,
  readEnvSlots,
  saveConfig,
  type CliConfig,
} from './config'
import { autoExportSession, exportSessionToFile } from './export'
import { getHelpText, getLabels, type CliLanguage } from './i18n'
import { runCompareTurn, runReview, runRevise, runRoundtable, type SessionIO } from './session'
import { listSessions, newConversationMeta, saveSession } from './storage'

export interface ReplOptions {
  config: CliConfig
  mode: ChatMode
  rounds: number
  noSave: boolean
}

interface CurrentConversation {
  meta: ConversationMeta
  content: SavedConversation
  /** review 模式 /revise 所需上下文 */
  review?: { question: string; generatorOutput: string; reviewerOutput: string }
}

const CHAT_MODES: ChatMode[] = ['compare', 'roundtable', 'review']

export async function startRepl(options: ReplOptions): Promise<void> {
  let mode = options.mode
  let lang: CliLanguage = options.config.language
  let labels = getLabels(lang)
  let current: CurrentConversation | null = null
  let abortController: AbortController | null = null
  let interruptArmed = false

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const out = process.stdout

  const onInterrupt = () => {
    if (abortController) {
      abortController.abort()
      out.write(`\n${dim(labels.interrupted)}\n`)
      return
    }
    if (interruptArmed) {
      out.write(`\n${labels.bye}\n`)
      process.exit(0)
    }
    interruptArmed = true
    out.write(`\n${dim(labels.exitHint)}\n${promptText()}`)
  }
  rl.on('SIGINT', onInterrupt)
  process.on('SIGINT', onInterrupt)

  const promptText = () => `${dim(`[${mode}]`)} > `

  let progressSaveWarned = false
  let autoExportWarned = false

  // 自动导出 Markdown（与落盘同节奏，静默）；失败只警告一次，成功后复位
  const autoExportQuiet = (): void => {
    if (options.noSave || !current) return
    try {
      autoExportSession(loadConfig(), current.meta, current.content)
      autoExportWarned = false
    } catch (error) {
      if (!autoExportWarned) {
        autoExportWarned = true
        out.write(`${yellow(labels.autoExportFailed((error as Error).message))}\n`)
      }
    }
  }

  const makeIO = (): SessionIO => ({
    promptUser: async question => {
      const answer = await rl.question(question)
      return answer
    },
    out,
    json: false,
    labels,
    signal: abortController?.signal,
    // 逐 speaker 增量落盘（静默）：中断/崩溃时已完成内容不丢
    onProgress: content => {
      if (options.noSave || !current) return
      current.content = content
      try {
        saveSession(current.meta, current.content)
        progressSaveWarned = false
      } catch (error) {
        if (!progressSaveWarned) {
          progressSaveWarned = true
          out.write(`${red(`✖ ${(error as Error).message}`)}\n`)
        }
      }
      autoExportQuiet()
    },
  })

  const persist = (): void => {
    if (options.noSave || !current) return
    const file = saveSession(current.meta, current.content)
    out.write(`${dim(labels.saved(file))}\n`)
    autoExportQuiet()
  }

  const startConversation = (question: string): CurrentConversation => ({
    meta: newConversationMeta(mode, question),
    content: { userMessage: question, mode },
  })

  /** 新会话的模型选择（readline 版）：列出当前槽位，输序号重排，回车沿用 */
  const pickSessionModels = async (): Promise<void> => {
    const slots = readEnvSlots()
    if (slots.length === 0) return
    out.write(`${labels.picker.title}\n`)
    slots.forEach((slot, i) => out.write(`  ${i + 1}. ${envSlotLabel(slot)}\n`))
    const answer = (await rl.question(labels.picker.replAsk)).trim()
    if (!answer) return
    const selection = answer
      .split(/[,，]/)
      .map(part => Number.parseInt(part.trim(), 10))
      .filter(n => Number.isInteger(n) && n >= 1 && n <= slots.length)
      .map(n => slots[n - 1])
    if (selection.length === 0) return
    applyEnvSlots(selection)
    out.write(`${dim(labels.picker.sessionModels(selection.map(envSlotLabel).join(' · ')))}\n`)
  }

  const handleMessage = async (content: string): Promise<void> => {
    const safety = checkContentSafety(content)
    if (!safety.ok) {
      out.write(`${yellow(labels.contentWarning)}\n`)
      return
    }

    abortController = new AbortController()
    const io = makeIO()
    try {
      if (mode === 'compare') {
        if (!current || current.meta.mode !== 'compare') current = startConversation(content)
        if (!current.content.compareHistory) current.content.compareHistory = []
        const turn = await runCompareTurn(current.content.compareHistory, content, io)
        current.content.compareHistory.push(turn)
      } else if (mode === 'roundtable') {
        current = startConversation(content)
        const result = await runRoundtable(content, options.rounds, io)
        current.content = result.content
      } else {
        current = startConversation(content)
        const result = await runReview(content, io)
        current.content.messages = result.messages
        current.review = { question: content, ...result }
        if (result.generatorOutput && result.reviewerOutput) {
          out.write(`${dim(labels.revisePrompt)}\n`)
        }
      }
      persist()
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        out.write(`${red(`✖ ${(error as Error).message}`)}\n`)
      }
    } finally {
      abortController = null
    }
  }

  const handleRevise = async (): Promise<void> => {
    if (!current?.review?.generatorOutput || !current.review.reviewerOutput) {
      out.write(`${dim(labels.noConversation)}\n`)
      return
    }
    abortController = new AbortController()
    try {
      const revised = await runRevise(
        current.review.question,
        current.review.generatorOutput,
        current.review.reviewerOutput,
        makeIO(),
      )
      current.content.messages = [...(current.content.messages || []), ...revised]
      persist()
    } finally {
      abortController = null
    }
  }

  out.write(`${bold(labels.welcome)}\n${dim(labels.helpHint)}\n\n`)

  for (;;) {
    let line: string
    try {
      line = await rl.question(promptText())
    } catch {
      break // stdin 关闭
    }
    if (interruptArmed) interruptArmed = false

    const cmd = parseReplCommand(line)
    switch (cmd.kind) {
      case 'empty':
        break
      case 'message':
        await handleMessage(cmd.content)
        break
      case 'mode': {
        if (!CHAT_MODES.includes(cmd.mode as ChatMode)) {
          out.write(`${labels.invalidMode}\n`)
          break
        }
        mode = cmd.mode as ChatMode
        current = null
        await pickSessionModels()
        out.write(`${dim(labels.modeSwitched(mode))}\n`)
        break
      }
      case 'new':
        current = null
        await pickSessionModels()
        out.write(`${dim(labels.modeSwitched(mode))}\n`)
        break
      case 'list': {
        const sessions = listSessions()
        if (sessions.length === 0) {
          out.write(`${dim(labels.noSessions)}\n`)
          break
        }
        out.write(`${labels.sessionList}\n`)
        sessions.forEach((s, i) => {
          const date = new Date(s.meta.updatedAt).toLocaleString()
          out.write(`  ${i + 1}. [${s.meta.mode}] ${s.meta.title} ${dim(date)}\n`)
        })
        break
      }
      case 'load': {
        const { loadSession } = await import('./storage')
        const session = loadSession(cmd.target)
        if (!session) {
          out.write(`${labels.loadNotFound}\n`)
          break
        }
        mode = session.meta.mode
        current = { meta: session.meta, content: session.content }
        out.write(`${dim(labels.loaded(session.meta.title))}\n`)
        break
      }
      case 'export': {
        if (!current) {
          out.write(`${dim(labels.noConversation)}\n`)
          break
        }
        const file = exportSessionToFile(current.meta, current.content, cmd.path)
        out.write(`${labels.exported(file)}\n`)
        break
      }
      case 'config':
      case 'model':
        out.write(`${dim('TUI only — run without --plain / 此命令仅在 TUI 模式可用')}\n`)
        break
      case 'lang': {
        if (cmd.lang !== 'zh' && cmd.lang !== 'en') {
          out.write(`${labels.unknownCommand('/lang ' + cmd.lang)}\n`)
          break
        }
        lang = cmd.lang
        labels = getLabels(lang)
        const config = loadConfig()
        if (config) saveConfig({ ...config, language: lang })
        out.write(`${dim(labels.langSwitched)}\n`)
        break
      }
      case 'conclude':
        // roundtable 的 /conclude 在轮间引导提示中生效
        out.write(`${dim(labels.guidancePrompt)}\n`)
        break
      case 'revise':
        await handleRevise()
        break
      case 'help':
        out.write(`${getHelpText(lang)}\n${dim(getConfigPath())}\n`)
        break
      case 'exit':
        out.write(`${labels.bye}\n`)
        rl.close()
        return
      case 'unknown':
        out.write(`${labels.unknownCommand(cmd.raw)}\n`)
        break
    }
  }
}
