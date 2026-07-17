// TUI 控制器：持有全部界面状态，桥接 session 驱动器（Renderer → 状态更新，
// promptUser → 输入框）。React 组件只订阅和渲染，业务都在这里。
import type { ChatMode, SpeakerConfig, StreamEvent } from '@/lib/modes/types'
import { getModeConfig } from '@/lib/modes/registry'
import { checkContentSafety } from '@/lib/security-core'
import { getRegionModels } from '@/lib/region'
import type { ConversationMeta, SavedConversation } from '@/lib/session-types'
import { parseReplCommand } from '../commands'
import {
  applyConfigToEnvForce,
  applyEnvSlots,
  getConfigPath,
  loadConfig,
  saveConfig,
  type CliConfig,
  type EnvSlot,
} from '../config'
import { autoExportSession, exportSessionToFile } from '../export'
import { getHelpText, getLabels, type CliLabels, type CliLanguage } from '../i18n'
import type { Renderer } from '../render'
import {
  runCompareTurn,
  runReview,
  runRevise,
  runRoundtable,
  type RendererFactoryContext,
  type RendererKind,
  type SessionIO,
} from '../session'
import { listSessions, loadSession, newConversationMeta, saveSession } from '../storage'

// ─── 状态模型 ───────────────────────────────────────────────────

export interface BlockStats {
  durationMs?: number
  completionTokens?: number
}

export interface CompareColumn {
  speakerId: string
  label: string
  color: string
  text: string
  done: boolean
  error?: string
  stats?: BlockStats
}

export interface LiveBlock {
  speakerId: string
  label: string
  color: string
  model?: string
  phase?: string
  round?: number
  text: string
  stats?: BlockStats
}

export type HistoryItem =
  | { type: 'welcome'; mode: ChatMode }
  | { type: 'banner'; title: string; subtitle: string }
  | { type: 'user'; text: string }
  | { type: 'round-marker'; text: string }
  | { type: 'speaker'; block: LiveBlock }
  | { type: 'conclusion'; label: string; text: string; stats?: BlockStats }
  | { type: 'compare-turn'; columns: CompareColumn[]; selectedIndex: number | null }
  | { type: 'error'; label: string; message: string }
  | { type: 'system'; text: string; tone: 'info' | 'warn' | 'error' }

export interface LiveState {
  kind: 'idle' | 'sequential' | 'compare'
  block: LiveBlock | null
  columns: CompareColumn[]
}

export interface PromptRequest {
  question: string
  resolve: (answer: string) => void
}

// Tailwind 色名 → ink 色名
const INK_COLORS: Record<string, string> = {
  emerald: 'green', green: 'green', orange: 'yellow', amber: 'yellow', yellow: 'yellow',
  blue: 'blue', sky: 'cyan', cyan: 'cyan', purple: 'magenta', violet: 'magenta', red: 'red',
  white: 'white',
}

export function inkColor(tailwind: string): string {
  return INK_COLORS[tailwind] || 'cyan'
}

const NOTIFY_THROTTLE_MS = 33

interface CurrentConversation {
  meta: ConversationMeta
  content: SavedConversation
  review?: { question: string; generatorOutput: string; reviewerOutput: string }
}

export interface TuiControllerOptions {
  config: CliConfig
  mode: ChatMode
  rounds: number
  noSave: boolean
  onExit: () => void
}

export class TuiController {
  history: HistoryItem[] = []
  live: LiveState = { kind: 'idle', block: null, columns: [] }
  prompt: PromptRequest | null = null
  generating = false
  mode: ChatMode
  labels: CliLabels
  note = ''
  /** 请求 App 切换到配置向导视图（'model' = 只改模型） */
  wizardRequest: 'config' | 'model' | null = null
  /** 请求 App 显示会话级模型选择器（/new、/mode 开新会话时） */
  modelPickerRequest = false
  /** 会话累计 token 消耗（/new、/mode 重置） */
  sessionUsage = { prompt: 0, completion: 0 }
  /** 当前生成开始时刻（用于界面计时） */
  generatingSince: number | null = null

  private lang: CliLanguage
  private readonly rounds: number
  private readonly noSave: boolean
  private readonly onExit: () => void
  private current: CurrentConversation | null = null
  private abortController: AbortController | null = null
  private listeners = new Set<() => void>()
  private notifyTimer: ReturnType<typeof setTimeout> | null = null
  /** 增量落盘失败只警告一次（成功后复位），避免生成过程中刷屏 */
  private progressSaveWarned = false
  /** 自动导出失败只警告一次（成功后复位） */
  private autoExportWarned = false

  constructor(options: TuiControllerOptions) {
    this.mode = options.mode
    this.rounds = options.rounds
    this.noSave = options.noSave
    this.onExit = options.onExit
    this.lang = options.config.language
    this.labels = getLabels(this.lang)
    // 欢迎屏作为历史第一条一次性打印（全屏高）：把输出推到屏底，
    // 让输入框/状态栏从启动起就贴在终端底部（Claude Code 式行为），
    // 且欢迎屏保留在 scrollback 中可回看。
    this.pushHistory({ type: 'welcome', mode: this.mode })
  }

  // ─── 订阅 ───

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(immediate = false): void {
    if (immediate) {
      if (this.notifyTimer) {
        clearTimeout(this.notifyTimer)
        this.notifyTimer = null
      }
      for (const listener of this.listeners) listener()
      return
    }
    if (this.notifyTimer) return
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      for (const listener of this.listeners) listener()
    }, NOTIFY_THROTTLE_MS)
  }

  modelSummary(): string {
    return getRegionModels().map(m => m.label).join(' · ')
  }

  // ─── 输入分发 ───

  async submit(raw: string): Promise<void> {
    // 交互点（引导/选择/修订提示）优先
    if (this.prompt) {
      const { resolve } = this.prompt
      this.prompt = null
      this.notify(true)
      resolve(raw)
      return
    }
    if (this.generating) return

    const cmd = parseReplCommand(raw)
    switch (cmd.kind) {
      case 'empty':
        return
      case 'message':
        await this.handleMessage(cmd.content)
        return
      case 'mode':
        if (cmd.mode !== 'compare' && cmd.mode !== 'roundtable' && cmd.mode !== 'review') {
          this.pushSystem(this.labels.invalidMode, 'warn')
          return
        }
        this.mode = cmd.mode
        this.startNewConversation()
        return
      case 'new':
        this.startNewConversation()
        return
      case 'list': {
        const sessions = listSessions()
        if (sessions.length === 0) {
          this.pushSystem(this.labels.noSessions)
          return
        }
        const lines = sessions.map((s, i) => {
          const date = new Date(s.meta.updatedAt).toLocaleString()
          return `${i + 1}. [${s.meta.mode}] ${s.meta.title}  ${date}`
        })
        this.pushSystem(`${this.labels.sessionList}\n${lines.join('\n')}`)
        return
      }
      case 'load': {
        const session = loadSession(cmd.target)
        if (!session) {
          this.pushSystem(this.labels.loadNotFound, 'warn')
          return
        }
        this.mode = session.meta.mode
        this.current = { meta: session.meta, content: session.content }
        this.sessionUsage = { prompt: 0, completion: 0 }
        this.renderSavedConversation(session.content)
        this.pushSystem(this.labels.loaded(session.meta.title))
        return
      }
      case 'export': {
        if (!this.current) {
          this.pushSystem(this.labels.noConversation, 'warn')
          return
        }
        try {
          const file = exportSessionToFile(this.current.meta, this.current.content, cmd.path)
          this.pushSystem(this.labels.exported(file))
        } catch (error) {
          this.pushSystem(`✖ ${(error as Error).message}`, 'error')
        }
        return
      }
      case 'config':
        this.wizardRequest = 'config'
        this.notify(true)
        return
      case 'model':
        this.wizardRequest = 'model'
        this.notify(true)
        return
      case 'lang':
        if (cmd.lang !== 'zh' && cmd.lang !== 'en') {
          this.pushSystem(this.labels.unknownCommand('/lang ' + cmd.lang), 'warn')
          return
        }
        this.lang = cmd.lang
        this.labels = getLabels(this.lang)
        {
          const config = loadConfig()
          if (config) saveConfig({ ...config, language: this.lang })
        }
        this.pushSystem(this.labels.langSwitched)
        return
      case 'conclude':
        this.pushSystem(this.labels.guidancePrompt)
        return
      case 'revise':
        await this.handleRevise()
        return
      case 'help':
        this.pushSystem(`${getHelpText(this.lang)}\n${getConfigPath()}`)
        return
      case 'exit':
        this.onExit()
        return
      case 'unknown':
        this.pushSystem(this.labels.unknownCommand(cmd.raw), 'warn')
        return
    }
  }

  /** 开新会话：重置状态并弹出会话级模型选择器（Enter/Esc 可一键沿用） */
  private startNewConversation(): void {
    this.current = null
    this.sessionUsage = { prompt: 0, completion: 0 }
    this.modelPickerRequest = true
    this.notify(true)
  }

  /** 会话级模型选择完成：selection 为 null = 沿用当前阵容 */
  completeModelPicker(selection: EnvSlot[] | null): void {
    this.modelPickerRequest = false
    if (selection) applyEnvSlots(selection)
    this.pushSystem(this.labels.modeSwitched(this.mode))
    if (selection) this.pushSystem(this.labels.picker.sessionModels(this.modelSummary()))
    this.notify(true)
  }

  /** 向导（/config、/model）完成：强制刷新 env，界面提示 */
  completeWizard(config: CliConfig): void {
    this.wizardRequest = null
    applyConfigToEnvForce(config)
    this.lang = config.language
    this.labels = getLabels(this.lang)
    this.pushSystem(`${this.labels.currentModels} ${getRegionModels().map(m => m.label).join(' · ')}`)
    this.notify(true)
  }

  cancelWizard(): void {
    this.wizardRequest = null
    this.notify(true)
  }

  /** 中断当前生成；返回是否有生成被中断 */
  interrupt(): boolean {
    if (this.abortController) {
      this.abortController.abort()
      this.pushSystem(this.labels.interrupted, 'warn')
      return true
    }
    return false
  }

  // ─── 消息处理 ───

  private async handleMessage(content: string): Promise<void> {
    const safety = checkContentSafety(content)
    if (!safety.ok) {
      this.pushSystem(this.labels.contentWarning, 'warn')
      return
    }

    this.pushHistory({ type: 'user', text: content })
    this.generating = true
    this.generatingSince = Date.now()
    this.abortController = new AbortController()
    this.notify(true)

    const turnStart = Date.now()
    const usageBefore = { ...this.sessionUsage }
    const io = this.makeIO()
    try {
      if (this.mode === 'compare') {
        if (!this.current || this.current.meta.mode !== 'compare') {
          this.current = this.startConversation(content)
        }
        if (!this.current.content.compareHistory) this.current.content.compareHistory = []
        const turn = await runCompareTurn(this.current.content.compareHistory, content, io)
        this.current.content.compareHistory.push(turn)
        // 全文三列已在流式完成时进入历史区，这里只补一行选择结果
        if (turn.selectedIndex !== null) {
          const selected = turn.responses[turn.selectedIndex]
          this.pushSystem(this.labels.selectedAnswer(turn.selectedIndex + 1, selected.speakerLabel))
        }
      } else if (this.mode === 'roundtable') {
        this.current = this.startConversation(content)
        const result = await runRoundtable(content, this.rounds, io)
        this.current.content = result.content
      } else {
        this.current = this.startConversation(content)
        const result = await runReview(content, io)
        this.current.content.messages = result.messages
        this.current.review = { question: content, ...result }
        if (result.generatorOutput && result.reviewerOutput) {
          this.pushSystem(this.labels.revisePrompt)
        }
      }
      this.pushTurnSummary(turnStart, usageBefore)
      this.persist()
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        this.pushSystem(`✖ ${(error as Error).message}`, 'error')
      }
    } finally {
      this.generating = false
      this.generatingSince = null
      this.abortController = null
      this.live = { kind: 'idle', block: null, columns: [] }
      this.notify(true)
    }
  }

  /** turn 完成后的汇总行：耗时 + 本次 prompt/completion token 增量 */
  private pushTurnSummary(turnStart: number, usageBefore: { prompt: number; completion: number }): void {
    const seconds = (Date.now() - turnStart) / 1000
    const promptDelta = this.sessionUsage.prompt - usageBefore.prompt
    const completionDelta = this.sessionUsage.completion - usageBefore.completion
    this.pushSystem(this.labels.turnSummary(seconds, promptDelta, completionDelta))
  }

  /** 从 speaker-done/conclusion 事件提取统计并累计到会话 */
  private statsFrom(event: StreamEvent): BlockStats | undefined {
    const { usage, durationMs } = event.metadata || {}
    if (usage) {
      this.sessionUsage = {
        prompt: this.sessionUsage.prompt + usage.promptTokens,
        completion: this.sessionUsage.completion + usage.completionTokens,
      }
    }
    if (!usage && durationMs === undefined) return undefined
    return {
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(usage ? { completionTokens: usage.completionTokens } : {}),
    }
  }

  private async handleRevise(): Promise<void> {
    if (!this.current?.review?.generatorOutput || !this.current.review.reviewerOutput) {
      this.pushSystem(this.labels.noConversation, 'warn')
      return
    }
    this.generating = true
    this.generatingSince = Date.now()
    this.abortController = new AbortController()
    this.notify(true)
    const turnStart = Date.now()
    const usageBefore = { ...this.sessionUsage }
    try {
      const revised = await runRevise(
        this.current.review.question,
        this.current.review.generatorOutput,
        this.current.review.reviewerOutput,
        this.makeIO(),
      )
      this.current.content.messages = [...(this.current.content.messages || []), ...revised]
      this.pushTurnSummary(turnStart, usageBefore)
      this.persist()
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        this.pushSystem(`✖ ${(error as Error).message}`, 'error')
      }
    } finally {
      this.generating = false
      this.generatingSince = null
      this.abortController = null
      this.live = { kind: 'idle', block: null, columns: [] }
      this.notify(true)
    }
  }

  // ─── session 桥接 ───

  private makeIO(): SessionIO {
    return {
      promptUser: question =>
        new Promise<string>(resolve => {
          this.prompt = { question, resolve }
          this.notify(true)
        }),
      out: process.stdout,
      json: false,
      labels: this.labels,
      signal: this.abortController?.signal,
      makeRenderer: (kind, ctx) => this.makeTuiRenderer(kind, ctx),
      onProgress: content => this.persistProgress(content),
    }
  }

  /** 逐 speaker 增量落盘：静默写盘（不打印保存行），中断/崩溃时已完成内容不丢 */
  private persistProgress(content: SavedConversation): void {
    if (this.noSave || !this.current) return
    this.current.content = content
    try {
      saveSession(this.current.meta, this.current.content)
      this.progressSaveWarned = false
    } catch (error) {
      if (!this.progressSaveWarned) {
        this.progressSaveWarned = true
        this.pushSystem(`✖ ${(error as Error).message}`, 'error')
      }
    }
    this.autoExportQuiet()
  }

  /** 自动导出 Markdown（与落盘同节奏，静默）；失败只警告一次，成功后复位 */
  private autoExportQuiet(): void {
    if (this.noSave || !this.current) return
    try {
      autoExportSession(loadConfig(), this.current.meta, this.current.content)
      this.autoExportWarned = false
    } catch (error) {
      if (!this.autoExportWarned) {
        this.autoExportWarned = true
        this.pushSystem(this.labels.autoExportFailed((error as Error).message), 'warn')
      }
    }
  }

  private makeTuiRenderer(kind: RendererKind, ctx: RendererFactoryContext): Renderer {
    if (kind === 'compare') return this.makeCompareRenderer(ctx.speakers, ctx.modelNames)
    return this.makeSequentialRenderer(ctx.speakers, ctx.modelNames)
  }

  private makeSequentialRenderer(speakers: SpeakerConfig[], modelNames: Record<string, string>): Renderer {
    this.live = { kind: 'sequential', block: null, columns: [] }
    const blockFor = (event: StreamEvent): LiveBlock => {
      const speaker = speakers.find(s => s.id === event.speakerId)
      return {
        speakerId: event.speakerId,
        label: event.metadata?.phase === 'conclusion' ? this.labels.conclusion : (event.speakerLabel || event.speakerId),
        color: inkColor(speaker?.color || ''),
        model: speaker ? modelNames[speaker.modelId] : undefined,
        phase: event.metadata?.phase,
        round: event.metadata?.round,
        text: '',
      }
    }

    return {
      handle: (event: StreamEvent) => {
        switch (event.type) {
          case 'round-start': {
            const { round = 1, totalRounds = 1 } = event.metadata || {}
            this.pushHistory({ type: 'round-marker', text: this.labels.round(round, totalRounds) })
            break
          }
          case 'host-interjection':
            this.pushSystem(`[${this.labels.hostInterjection}] ${event.content}`)
            break
          case 'chunk': {
            const key = `${event.speakerId}:${event.metadata?.phase || ''}`
            const currentKey = this.live.block ? `${this.live.block.speakerId}:${this.live.block.phase || ''}` : ''
            if (!this.live.block || key !== currentKey) {
              // 前一块没等到 done（如阶段切换）也要入历史
              if (this.live.block?.text) this.pushHistory({ type: 'speaker', block: this.live.block })
              this.live.block = blockFor(event)
            }
            this.live.block.text += event.content
            break
          }
          case 'speaker-done': {
            const stats = this.statsFrom(event)
            this.pushHistory({
              type: 'speaker',
              block: this.live.block
                ? { ...this.live.block, text: event.content || this.live.block.text, stats }
                : { ...blockFor(event), text: event.content, stats },
            })
            this.live.block = null
            break
          }
          case 'conclusion':
            this.pushHistory({
              type: 'conclusion',
              label: this.labels.conclusion,
              text: event.content,
              stats: this.statsFrom(event),
            })
            this.live.block = null
            break
          case 'error':
            this.pushHistory({
              type: 'error',
              label: event.speakerLabel || event.speakerId,
              message: event.error?.message || 'error',
            })
            this.live.block = null
            break
          default:
            break
        }
        this.notify()
      },
      finish: () => {
        if (this.live.block?.text) {
          this.pushHistory({ type: 'speaker', block: this.live.block })
          this.live.block = null
        }
        this.notify(true)
      },
    }
  }

  private makeCompareRenderer(speakers: SpeakerConfig[], modelNames: Record<string, string>): Renderer {
    const columns: CompareColumn[] = speakers.map(s => ({
      speakerId: s.id,
      label: modelNames[s.modelId] || s.label,
      color: inkColor(s.color),
      text: '',
      done: false,
    }))
    this.live = { kind: 'compare', block: null, columns }

    const columnOf = (event: StreamEvent) => columns.find(c => c.speakerId === event.speakerId)

    return {
      handle: (event: StreamEvent) => {
        const column = columnOf(event)
        if (!column) return
        switch (event.type) {
          case 'chunk':
            column.text += event.content
            break
          case 'speaker-done':
            column.done = true
            column.stats = this.statsFrom(event)
            break
          case 'error':
            column.done = true
            column.error = event.error?.message || 'error'
            break
          default:
            break
        }
        // 全部列完成即把全文推进历史区（正好显示在输入框上方），
        // 随后的选择提示阶段动态区归零 —— 避免全文三列超视口高度
        if (columns.every(c => c.done)) {
          this.pushHistory({
            type: 'compare-turn',
            columns: columns.map(c => ({ ...c })),
            selectedIndex: null,
          })
          this.live = { kind: 'idle', block: null, columns: [] }
        }
        this.notify()
      },
      finish: () => this.notify(true),
    }
  }

  /** /load 后把已保存的会话完整回放到历史区 */
  private renderSavedConversation(content: SavedConversation): void {
    const COMPARE_PALETTE = ['green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

    if (content.mode === 'compare') {
      for (const turn of content.compareHistory || []) {
        this.pushHistory({ type: 'user', text: turn.userMessage })
        this.pushHistory({
          type: 'compare-turn',
          columns: turn.responses.map((response, i) => ({
            speakerId: response.speakerId,
            label: response.speakerLabel,
            color: COMPARE_PALETTE[i % COMPARE_PALETTE.length],
            text: response.content,
            done: true,
          })),
          selectedIndex: turn.selectedIndex,
        })
      }
      return
    }

    if (content.mode === 'roundtable') {
      this.pushHistory({ type: 'user', text: content.originalQuestion || content.userMessage })
      const speakers = getModeConfig('roundtable').speakers
      const history = content.roundtableHistory || []
      const guidances = content.roundtableGuidances || []
      const totalRounds = content.roundtableRound || Math.max(1, ...history.map(h => h.round))
      let lastRound = 0
      for (const entry of history) {
        if (entry.round !== lastRound) {
          lastRound = entry.round
          this.pushHistory({ type: 'round-marker', text: this.labels.round(entry.round, totalRounds) })
          const guidance = guidances.find(g => g.round === entry.round)
          if (guidance) {
            this.pushHistory({
              type: 'system',
              text: `[${this.labels.hostInterjection}] ${guidance.content}`,
              tone: 'info',
            })
          }
        }
        const speaker = speakers.find(s => s.id === entry.speakerId)
        this.pushHistory({
          type: 'speaker',
          block: {
            speakerId: entry.speakerId,
            label: entry.speakerLabel,
            color: inkColor(speaker?.color || ''),
            round: entry.round,
            text: entry.content,
          },
        })
      }
      if (content.conclusion) {
        this.pushHistory({ type: 'conclusion', label: this.labels.conclusion, text: content.conclusion })
      }
      return
    }

    // review
    this.pushHistory({ type: 'user', text: content.userMessage })
    const reviewSpeakers = getModeConfig('review').speakers
    for (const message of content.messages || []) {
      const speaker = reviewSpeakers.find(s => s.id === message.speakerId)
      this.pushHistory({
        type: 'speaker',
        block: {
          speakerId: message.speakerId,
          label: message.speakerLabel,
          color: inkColor(speaker?.color || ''),
          phase: message.phase,
          text: message.content,
        },
      })
    }
  }

  // ─── 会话持久化 ───

  private startConversation(question: string): CurrentConversation {
    return {
      meta: newConversationMeta(this.mode, question),
      content: { userMessage: question, mode: this.mode },
    }
  }

  private persist(): void {
    if (this.noSave || !this.current) return
    try {
      const file = saveSession(this.current.meta, this.current.content)
      this.pushSystem(this.labels.saved(file))
    } catch (error) {
      this.pushSystem(`✖ ${(error as Error).message}`, 'error')
    }
    this.autoExportQuiet()
  }

  /** ink <Static> 按引用比较 items，必须不可变更新 */
  private pushHistory(item: HistoryItem): void {
    this.history = [...this.history, item]
  }

  private pushSystem(text: string, tone: 'info' | 'warn' | 'error' = 'info'): void {
    this.pushHistory({ type: 'system', text, tone })
    this.notify(true)
  }
}
