// TUI 控制器：持有全部界面状态，桥接 session 驱动器（Renderer → 状态更新，
// promptUser → 输入框）。React 组件只订阅和渲染，业务都在这里。
import type { ChatMode, SpeakerConfig, StreamEvent } from '@/lib/modes/types'
import { CLI_MODES, getModeConfig } from '@/lib/modes/registry'
import { checkContentSafety } from '@/lib/security-core'
import { getRegionModels } from '@/lib/region'
import type { ConversationMeta, SavedConversation } from '@/lib/session-types'
import { parseReplCommand } from '../commands'
import {
  applyConfigToEnvForce,
  getConfigPath,
  loadConfig,
  saveConfig,
  type CliConfig,
} from '../config'
import { autoExportSession, exportSessionToFile } from '../export'
import { getHelpText, getLabels, type CliLabels, type CliLanguage } from '../i18n'
import {
  buildSpeakers,
  participantsFromSelection,
  participantsSummary,
  type Participant,
  type ParticipantRecord,
} from '../participants'
import type { Renderer } from '../render'
import {
  runCompareTurn,
  runReview,
  runRevise,
  runRoundtable,
  runSoloTurn,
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

/**
 * compare 全部列生成完毕、等待用户选择时的浏览态：不立即把全文推进
 * <Static> 历史，而是先给一个固定高度、可 Tab 切换 focus / 放大 / 滚动
 * 的浏览视图（§6）。选择完成（或非交互兜底选定）后清空，全文才进历史。
 */
export interface CompareBrowseState {
  columns: CompareColumn[]
  /** 当前 focus 的列下标；null = 未 focus（尚未按过 Tab） */
  focus: number | null
  /** 每列独立记忆的滚动 offset（逻辑行数，未按终端宽度换行） */
  offsets: number[]
  /** focus 列是否放大占满宽度 */
  zoomed: boolean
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
  /** 请求 App 显示会话级参与者选择器（/new、/mode 开新会话时） */
  modelPickerRequest = false
  /**
   * ParticipantPicker 选定的本场参与者组装出的 speakers（含角色 systemPrompt）。
   * 传给各 run* 覆盖默认阵容；null = 未经过选择器自定义，沿用
   * getModeConfig(mode).speakers 默认阵容。
   */
  sessionSpeakers: SpeakerConfig[] | null = null
  /** sessionSpeakers 对应的参与者摘要（label/model/persona），写入 SavedConversation.participants */
  sessionParticipants: ParticipantRecord[] | null = null
  /** compare 全部列完成、等待用户选择时的浏览态；选定后清空（见 §6） */
  compareBrowse: CompareBrowseState | null = null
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
        if (!CLI_MODES.includes(cmd.mode as ChatMode)) {
          this.pushSystem(this.labels.invalidMode, 'warn')
          return
        }
        this.mode = cmd.mode as ChatMode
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

  /** 开新会话：重置状态并弹出会话级参与者选择器（Enter/Esc 可一键沿用） */
  private startNewConversation(): void {
    this.current = null
    this.sessionUsage = { prompt: 0, completion: 0 }
    this.sessionSpeakers = null
    this.sessionParticipants = null
    this.modelPickerRequest = true
    this.notify(true)
  }

  /**
   * 会话级参与者选择完成：participants 为 null = 沿用当前阵容（不改 env、
   * 不设 sessionSpeakers）。buildSpeakers 内部会把选中的模型顺序写回 env，
   * 组好的 speakers 传给各 run* 调用；sessionParticipants 是同一份选择的
   * 摘要（label/model/persona），写入 SavedConversation.participants。
   */
  completeModelPicker(participants: Participant[] | null): void {
    this.modelPickerRequest = false
    if (participants) {
      this.sessionSpeakers = buildSpeakers(this.mode, participants)
      this.sessionParticipants = participantsFromSelection(participants)
    }
    this.pushSystem(this.labels.modeSwitched(this.mode))
    if (participants) this.pushSystem(this.labels.picker.sessionModels(this.modelSummary()))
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

  // ─── compare 浏览态交互（§6，App 层 useInput 调用） ───

  /** Tab/Shift+Tab：在列间循环 focus；已放大时放大视图跟随新 focus 列 */
  cycleCompareFocus(delta: 1 | -1): void {
    const browse = this.compareBrowse
    if (!browse || browse.columns.length === 0) return
    const count = browse.columns.length
    const current = browse.focus ?? (delta > 0 ? -1 : 0)
    browse.focus = (current + delta + count) % count
    this.notify(true)
  }

  /** Space：放大/还原当前 focus 列；未 focus 过时先 focus 第一列再放大 */
  toggleCompareZoom(): void {
    const browse = this.compareBrowse
    if (!browse || browse.columns.length === 0) return
    if (browse.focus === null) browse.focus = 0
    browse.zoomed = !browse.zoomed
    this.notify(true)
  }

  /** ↑↓/PgUp/PgDn：滚动 focus 列（无 focus 列时忽略）；上限由渲染时 sliceWindow clamp */
  scrollCompareFocus(delta: number): void {
    const browse = this.compareBrowse
    if (!browse || browse.focus === null) return
    const offsets = [...browse.offsets]
    offsets[browse.focus] = Math.max(0, offsets[browse.focus] + delta)
    browse.offsets = offsets
    this.notify(true)
  }

  /** Esc（仅放大态）：还原并排，保留 focus */
  restoreCompareLayout(): void {
    const browse = this.compareBrowse
    if (!browse || !browse.zoomed) return
    browse.zoomed = false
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
      const speakers = this.sessionSpeakers ?? undefined
      if (this.mode === 'compare') {
        if (!this.current || this.current.meta.mode !== 'compare') {
          this.current = this.startConversation(content)
        }
        if (!this.current.content.compareHistory) this.current.content.compareHistory = []
        const turn = await runCompareTurn(this.current.content.compareHistory, content, io, speakers)
        this.current.content.compareHistory.push(turn)
        // 浏览态在全部列完成时已经攒好了列数据（含颜色/统计）；选择完成
        // （或非交互兜底选定）后才把全文推进 <Static> 历史区，浏览态清空
        this.pushHistory({
          type: 'compare-turn',
          columns: this.compareBrowse?.columns ?? [],
          selectedIndex: turn.selectedIndex,
        })
        this.compareBrowse = null
        if (turn.selectedIndex !== null) {
          const selected = turn.responses[turn.selectedIndex]
          this.pushSystem(this.labels.selectedAnswer(turn.selectedIndex + 1, selected.speakerLabel))
        }
      } else if (this.mode === 'roundtable') {
        this.current = this.startConversation(content)
        const result = await runRoundtable(content, this.rounds, io, speakers)
        this.current.content = { ...result.content, participants: this.current.content.participants }
      } else if (this.mode === 'solo') {
        if (!this.current || this.current.meta.mode !== 'solo') {
          this.current = this.startConversation(content)
        }
        const history = this.current.content.soloHistory || []
        // onProgress（runSoloTurn 内部触发一次）已经把 this.current.content 更新为
        // 含新一轮的完整 soloHistory，这里不需要再手动拼接
        await runSoloTurn(history, content, io, speakers?.[0])
      } else {
        this.current = this.startConversation(content)
        const result = await runReview(content, io, speakers)
        this.current.content.messages = result.messages
        this.current.review = { question: content, generatorOutput: result.generatorOutput, reviewerOutput: result.reviewerOutput }
        if (result.decision) {
          this.pushSystem(this.labels.reviewVote(result.approve ?? 0, result.revise ?? 0, result.decision))
        }
        if (result.decision === 'approve' && result.generatorOutput && result.reviewerOutput) {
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
      // 中断/异常兜底：浏览态可能停在「全部列完成、等待选择」，不清理会
      // 让下一轮生成前残留一份过期的浏览视图
      this.compareBrowse = null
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
        this.sessionSpeakers ?? undefined,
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
    // session.ts 的快照不携带 participants（CLI 层专属元数据），合并回去，
    // 否则每次增量落盘都会把会话开始时记下的参与者摘要覆盖掉
    this.current.content = { ...content, participants: this.current.content.participants }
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
        // 全部列完成后不再立即把全文推进历史区：进入浏览态（固定高度
        // 窗口，Tab 切换 focus / Space 放大 / ↑↓ 滚动），等用户选定
        // （handleMessage 里 runCompareTurn resolve 之后）才整块进历史。
        if (columns.every(c => c.done)) {
          this.compareBrowse = {
            columns: columns.map(c => ({ ...c })),
            focus: null,
            offsets: columns.map(() => 0),
            zoomed: false,
          }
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

    if (content.participants?.length) {
      this.pushSystem(this.labels.picker.sessionModels(content.participants.map(p => p.label).join(' · ')))
    }

    if (content.mode === 'solo') {
      const history = content.soloHistory || []
      const soloSpeaker = getModeConfig('solo').speakers[0]
      const soloLabel = content.participants?.[0]?.label || soloSpeaker.label
      for (const message of history) {
        if (message.role === 'user') {
          this.pushHistory({ type: 'user', text: message.content })
        } else {
          this.pushHistory({
            type: 'speaker',
            block: {
              speakerId: soloSpeaker.id,
              label: soloLabel,
              color: inkColor(soloSpeaker.color),
              text: message.content,
            },
          })
        }
      }
      return
    }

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
      content: { userMessage: question, mode: this.mode, participants: this.participantsForSave() },
    }
  }

  /** 本场参与者摘要：sessionSpeakers 来自选择器则用其精确记录（含角色名），
   * 否则从默认阵容推导（无角色）——所有模式都记录，供 /load 回放显示 */
  private participantsForSave(): ParticipantRecord[] {
    if (this.sessionParticipants) return this.sessionParticipants
    return participantsSummary(getModeConfig(this.mode).speakers)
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
