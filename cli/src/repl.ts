// 交互式 REPL 循环
import readline from 'node:readline/promises'
import type { ChatMode, SpeakerConfig } from '@/lib/modes/types'
import { CLI_MODES, getModeConfig } from '@/lib/modes/registry'
import { checkContentSafety } from '@/lib/security-core'
import type { ConversationMeta, SavedConversation } from '@/lib/session-types'
import { bold, dim, red, yellow } from './ansi'
import { parseReplCommand } from './commands'
import {
  envSlotLabel,
  getConfigPath,
  loadConfig,
  MAX_SLOTS,
  readEnvSlots,
  saveConfig,
  type CliConfig,
} from './config'
import { autoExportSession, exportSessionToFile } from './export'
import { getHelpText, getLabels, type CliLanguage } from './i18n'
import { listPersonas } from './personas'
import { buildSpeakers, participantsFromSelection, participantsSummary, type Participant, type ParticipantRecord } from './participants'
import { runCompareTurn, runReview, runRevise, runRoundtable, runSoloTurn, type SessionIO } from './session'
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

/**
 * 解析 REPL 降级选择器的模型序号输入：过滤非法/越界序号，并把结果截断到
 * MAX_SLOTS（6）个——participants.ts 的 MODEL_IDS 固定长度 6，超出会取到
 * undefined modelId，编排层会报出与真实问题无关的 "Unknown model: undefined"。
 * 允许重复序号（如 review 场景故意让生成者与审查者用同一模型），只按数量
 * 上限截断，不去重。
 */
export function parseModelSelection(
  answer: string,
  slotsCount: number,
): { indices: number[]; truncated: boolean } {
  const parsed = answer
    .split(/[,，]/)
    .map(part => Number.parseInt(part.trim(), 10))
    .filter(n => Number.isInteger(n) && n >= 1 && n <= slotsCount)
  const truncated = parsed.length > MAX_SLOTS
  return { indices: truncated ? parsed.slice(0, MAX_SLOTS) : parsed, truncated }
}

export async function startRepl(options: ReplOptions): Promise<void> {
  let mode = options.mode
  let lang: CliLanguage = options.config.language
  let labels = getLabels(lang)
  let current: CurrentConversation | null = null
  let abortController: AbortController | null = null
  let interruptArmed = false
  /** /new、/mode 的角色选择器（REPL 降级版）产出的本场 speakers；null = 沿用默认阵容 */
  let sessionSpeakers: SpeakerConfig[] | null = null
  /** sessionSpeakers 对应的参与者摘要，写入 SavedConversation.participants */
  let sessionParticipants: ParticipantRecord[] | null = null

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
      // session.ts 的快照不携带 participants（CLI 层专属元数据），合并回去
      current.content = { ...content, participants: current.content.participants }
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

  /** 本场参与者摘要：sessionParticipants 来自选择器则用其精确记录，否则从默认阵容推导 */
  const participantsForSave = (): ParticipantRecord[] =>
    sessionParticipants ?? participantsSummary(getModeConfig(mode).speakers)

  const startConversation = (question: string): CurrentConversation => ({
    meta: newConversationMeta(mode, question),
    content: { userMessage: question, mode, participants: participantsForSave() },
  })

  /**
   * 新会话的模型 + 角色选择（readline 降级版）：列出当前槽位，输序号重排，
   * 回车沿用；随后追加一问角色分配（格式 <模型序号>:<角色序号>，回车全部
   * 无角色）。实现从简，能配即可——完整体验见 TUI 的 ParticipantPicker。
   */
  const pickSessionModels = async (): Promise<void> => {
    // 每次进入都先清空：mode 可能已切换，沿用上一模式的 speakers 会 id 错配
    sessionSpeakers = null
    sessionParticipants = null

    const slots = readEnvSlots()
    if (slots.length === 0) return
    out.write(`${labels.picker.title}\n`)
    slots.forEach((slot, i) => out.write(`  ${i + 1}. ${envSlotLabel(slot)}\n`))
    const answer = (await rl.question(labels.picker.replAsk)).trim()
    if (!answer) return
    const { indices, truncated } = parseModelSelection(answer, slots.length)
    if (indices.length === 0) return
    if (truncated) out.write(`${yellow(labels.picker.tooMany(MAX_SLOTS))}\n`)
    const selection = indices.map(n => slots[n - 1])

    const catalog = listPersonas()
    out.write(`${catalog.map((p, i) => `${i + 1}=${p.name}`).join(' ')}\n`)
    const personaAnswer = (await rl.question(labels.picker.replAskPersona)).trim()
    const personaByIndex = new Map<number, (typeof catalog)[number]>()
    if (personaAnswer) {
      for (const pair of personaAnswer.split(/[,，]/)) {
        const [modelPart, personaPart] = pair.split(':').map(s => s.trim())
        const modelIndex = Number.parseInt(modelPart, 10)
        const personaIndex = Number.parseInt(personaPart, 10)
        if (
          Number.isInteger(modelIndex) && modelIndex >= 1 && modelIndex <= selection.length &&
          Number.isInteger(personaIndex) && personaIndex >= 1 && personaIndex <= catalog.length
        ) {
          personaByIndex.set(modelIndex - 1, catalog[personaIndex - 1])
        }
      }
    }

    const participants: Participant[] = selection.map((slot, i) => ({ slot, persona: personaByIndex.get(i) }))
    sessionSpeakers = buildSpeakers(mode, participants)
    sessionParticipants = participantsFromSelection(participants)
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
    const speakers = sessionSpeakers ?? undefined
    try {
      if (mode === 'compare') {
        if (!current || current.meta.mode !== 'compare') current = startConversation(content)
        if (!current.content.compareHistory) current.content.compareHistory = []
        const turn = await runCompareTurn(current.content.compareHistory, content, io, speakers)
        current.content.compareHistory.push(turn)
      } else if (mode === 'roundtable') {
        current = startConversation(content)
        const result = await runRoundtable(content, options.rounds, io, speakers)
        current.content = { ...result.content, participants: current.content.participants }
      } else if (mode === 'solo') {
        if (!current || current.meta.mode !== 'solo') current = startConversation(content)
        const history = current.content.soloHistory || []
        // onProgress（runSoloTurn 内部触发一次）已经把 current.content 更新为
        // 含新一轮的完整 soloHistory，这里不需要再手动拼接
        await runSoloTurn(history, content, io, speakers?.[0])
      } else {
        current = startConversation(content)
        const result = await runReview(content, io, speakers)
        current.content.messages = result.messages
        current.review = { question: content, generatorOutput: result.generatorOutput, reviewerOutput: result.reviewerOutput }
        if (result.decision) {
          out.write(`${dim(labels.reviewVote(result.approve ?? 0, result.revise ?? 0, result.decision))}\n`)
        }
        if (result.decision === 'approve' && result.generatorOutput && result.reviewerOutput) {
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
        sessionSpeakers ?? undefined,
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
        if (!CLI_MODES.includes(cmd.mode as ChatMode)) {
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
        // 载入的会话有自己的参与者阵容；本场（若已选过）不再适用，清空回退到默认
        sessionSpeakers = null
        sessionParticipants = null
        out.write(`${dim(labels.loaded(session.meta.title))}\n`)
        if (session.content.participants?.length) {
          out.write(`${dim(labels.picker.sessionModels(session.content.participants.map(p => p.label).join(' · ')))}\n`)
        }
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
