// 三种模式的会话驱动器：调用编排层、消费事件流、在交互点收集用户输入。
// promptUser 为 null 时（one-shot / 管道）自动跳过所有交互点。
import type { ChatMessage } from '@/types'
import type { SpeakerConfig, StreamEvent } from '@/lib/modes/types'
import { getModeConfig, getOrchestrator } from '@/lib/modes/registry'
import { getRegionModels } from '@/lib/region'
import type { DiscussionEntry } from '@/lib/modes/roundtable/orchestrator'
import type { SavedCompareTurn, SavedConversation, SoloMessage } from '@/lib/session-types'
import { createCompareRenderer, createSequentialRenderer, type Renderer } from './render'
import type { CliLabels } from './i18n'

export type RendererKind = 'sequential' | 'compare'

export interface RendererFactoryContext {
  speakers: SpeakerConfig[]
  modelNames: Record<string, string>
}

export interface SessionIO {
  /** 交互点回调；null 表示非交互（自动跳过） */
  promptUser: ((question: string) => Promise<string>) | null
  out: NodeJS.WriteStream
  json: boolean
  labels: CliLabels
  signal?: AbortSignal
  /** 自定义渲染器工厂（TUI 注入）；缺省用 ANSI 流式渲染 */
  makeRenderer?: (kind: RendererKind, ctx: RendererFactoryContext) => Renderer
  /**
   * 增量落盘回调：sequential 模式（roundtable/review）每个发言者完成后
   * 携带当前累积内容调用，消费方应立即写盘 —— 中断/崩溃时最后一次快照
   * 即已完成部分。compare 保持 turn 粒度（未完成 turn 没有合法存储结构）；
   * solo 只有一个 speaker，同样在 turn 粒度调用一次（见 runSoloTurn）。
   */
  onProgress?: (content: SavedConversation) => void
}

function modelNames(): Record<string, string> {
  return Object.fromEntries(getRegionModels().map(m => [m.id, m.label]))
}

function rendererFor(io: SessionIO, kind: RendererKind, speakers: SpeakerConfig[]): Renderer {
  const ctx = { speakers, modelNames: modelNames() }
  if (io.makeRenderer) return io.makeRenderer(kind, ctx)
  const renderCtx = { speakers, labels: io.labels, out: io.out, json: io.json, modelNames: ctx.modelNames }
  return kind === 'compare' ? createCompareRenderer(renderCtx) : createSequentialRenderer(renderCtx)
}

async function consume(
  events: AsyncGenerator<StreamEvent>,
  renderer: Renderer,
  onEvent?: (event: StreamEvent) => void,
): Promise<void> {
  for await (const event of events) {
    renderer.handle(event)
    onEvent?.(event)
  }
}

// ─── Roundtable ─────────────────────────────────────────────────

export interface RoundtableResult {
  content: SavedConversation
  aborted: boolean
}

export async function runRoundtable(
  question: string,
  totalRounds: number,
  io: SessionIO,
  speakers?: SpeakerConfig[],
): Promise<RoundtableResult> {
  const activeSpeakers = speakers ?? getModeConfig('roundtable').speakers
  const orchestrator = getOrchestrator('roundtable')!
  const history: DiscussionEntry[] = []
  const guidances: { round: number; content: string }[] = []
  const messages: ChatMessage[] = [{ role: 'user', content: question }]

  const renderer = rendererFor(io, 'sequential', activeSpeakers)

  let conclusion: string | null = null
  let userGuidance: string | undefined
  let concludeEarly = false
  let roundsRun = 0

  // 当前累积内容快照（history/guidances 为引用，消费方须立即序列化）
  const progressSnapshot = (roundtableRound: number): SavedConversation => ({
    userMessage: question,
    mode: 'roundtable',
    originalQuestion: question,
    roundtableHistory: history,
    roundtableGuidances: guidances,
    roundtableRound,
    conclusion,
  })

  for (let round = 1; round <= totalRounds; round++) {
    if (io.signal?.aborted) break
    await consume(
      orchestrator.run({
        messages,
        speakers: activeSpeakers,
        signal: io.signal,
        options: {
          round,
          totalRounds,
          discussionHistory: history, // orchestrator 会向该数组追加本轮发言
          originalQuestion: question,
          ...(userGuidance ? { userGuidance } : {}),
        },
      }),
      renderer,
      event => {
        // 发言者完成即快照落盘：中断/崩溃时已完成的发言不丢
        if (event.type === 'speaker-done') io.onProgress?.(progressSnapshot(round))
      },
    )
    roundsRun = round
    userGuidance = undefined
    if (io.signal?.aborted) break

    if (round < totalRounds && io.promptUser) {
      const answer = (await io.promptUser(io.labels.guidancePrompt)).trim()
      if (answer === '/conclude') {
        concludeEarly = true
        break
      }
      if (answer) {
        userGuidance = answer
        guidances.push({ round: round + 1, content: answer })
      }
    }
  }

  if (!io.signal?.aborted && history.length > 0) {
    await consume(
      orchestrator.run({
        messages,
        speakers: activeSpeakers,
        signal: io.signal,
        options: {
          conclude: true,
          discussionHistory: history,
          originalQuestion: question,
        },
      }),
      renderer,
      event => {
        if (event.type === 'conclusion') {
          conclusion = event.content
          io.onProgress?.(progressSnapshot(concludeEarly ? roundsRun : totalRounds))
        }
      },
    )
  }
  renderer.finish()

  return {
    aborted: Boolean(io.signal?.aborted),
    content: {
      userMessage: question,
      mode: 'roundtable',
      originalQuestion: question,
      roundtableHistory: history,
      roundtableGuidances: guidances,
      roundtableRound: concludeEarly ? roundsRun : totalRounds,
      conclusion,
    },
  }
}

// ─── Compare ────────────────────────────────────────────────────

/** 由已选分支历史构建上下文（对应 Web 端 contextBuilder: 'selected-branch'） */
export function buildCompareContext(history: SavedCompareTurn[], question: string): ChatMessage[] {
  const messages: ChatMessage[] = []
  for (const turn of history) {
    messages.push({ role: 'user', content: turn.userMessage })
    const selected = turn.selectedIndex !== null ? turn.responses[turn.selectedIndex] : undefined
    if (selected?.content) messages.push({ role: 'assistant', content: selected.content })
  }
  messages.push({ role: 'user', content: question })
  return messages
}

export async function runCompareTurn(
  history: SavedCompareTurn[],
  question: string,
  io: SessionIO,
  speakers?: SpeakerConfig[],
): Promise<SavedCompareTurn> {
  const activeSpeakers = speakers ?? getModeConfig('compare').speakers
  const orchestrator = getOrchestrator('compare')!
  const messages = buildCompareContext(history, question)

  const renderer = rendererFor(io, 'compare', activeSpeakers)

  const contents = new Map<string, string>(activeSpeakers.map(s => [s.id, '']))
  await consume(
    orchestrator.run({ messages, speakers: activeSpeakers, signal: io.signal }),
    renderer,
    event => {
      if (event.type === 'chunk') {
        contents.set(event.speakerId, (contents.get(event.speakerId) || '') + event.content)
      }
    },
  )
  renderer.finish()

  const responses = activeSpeakers.map(s => ({
    speakerId: s.id,
    speakerLabel: s.label,
    content: contents.get(s.id) || '',
  }))

  let selectedIndex: number | null = null
  const answerable = responses.filter(r => r.content).length
  if (io.promptUser && answerable > 0 && !io.signal?.aborted) {
    const answer = (await io.promptUser(io.labels.selectPrompt(responses.length))).trim()
    const picked = answer === '' ? 1 : Number.parseInt(answer, 10)
    if (Number.isInteger(picked) && picked >= 1 && picked <= responses.length && responses[picked - 1].content) {
      selectedIndex = picked - 1
    }
  } else if (answerable > 0) {
    // 非交互：默认选第一个有内容的回复，保证多轮上下文可用
    selectedIndex = responses.findIndex(r => r.content)
  }

  return { userMessage: question, responses, selectedIndex }
}

// ─── Review ─────────────────────────────────────────────────────

export interface ReviewResult {
  messages: NonNullable<SavedConversation['messages']>
  generatorOutput: string
  /** 全部审查者意见拼接（含各自署名与 verdict），供 /revise 手动重触发复用 */
  reviewerOutput: string
  /** 投票统计（review-vote phase-done 事件），单审查者兼容旧行为同样有效 */
  approve?: number
  revise?: number
  /** revise 票 ≥ approve 票则为 revise（平票从严）；decision === 'revise' 时本函数已自动跑完修订 */
  decision?: 'approve' | 'revise'
}

/** 单个审查者的一条意见（拼接 reviewerOutput 用） */
interface ReviewerEntry {
  label: string
  verdict: string
  content: string
}

/** 拼接全部审查者意见：【署名｜VERDICT】+ 正文，供修订输入与 /revise 手动重触发复用 */
function joinReviewerOutput(entries: ReviewerEntry[]): string {
  return entries.map(r => `【${r.label}｜${r.verdict.toUpperCase()}】\n${r.content}`).join('\n\n')
}

export async function runReview(question: string, io: SessionIO, speakers?: SpeakerConfig[]): Promise<ReviewResult> {
  const activeSpeakers = speakers ?? getModeConfig('review').speakers
  const orchestrator = getOrchestrator('review')!
  const chatMessages: ChatMessage[] = [{ role: 'user', content: question }]

  const renderer = rendererFor(io, 'sequential', activeSpeakers)

  const result: ReviewResult = { messages: [], generatorOutput: '', reviewerOutput: '' }
  const reviewerEntries: ReviewerEntry[] = []
  await consume(
    orchestrator.run({ messages: chatMessages, speakers: activeSpeakers, signal: io.signal }),
    renderer,
    event => {
      if (event.type === 'phase-done' && event.metadata?.phase === 'review-vote') {
        result.approve = event.metadata.approve
        result.revise = event.metadata.revise
        result.decision = event.metadata.decision
        return
      }
      if (event.type !== 'speaker-done') return
      const phase = event.metadata?.phase
      result.messages.push({
        speakerId: event.speakerId,
        speakerLabel: event.speakerLabel,
        content: event.content,
        ...(phase ? { phase } : {}),
      })
      if (phase === 'generate') result.generatorOutput = event.content
      if (phase === 'review') {
        reviewerEntries.push({
          label: event.speakerLabel,
          verdict: event.metadata?.verdict || 'unknown',
          content: event.content,
        })
      }
      // 每个阶段完成即快照落盘（生成→审查，中断时已完成阶段不丢）
      io.onProgress?.({ userMessage: question, mode: 'review', messages: result.messages })
    },
  )
  result.reviewerOutput = joinReviewerOutput(reviewerEntries)
  renderer.finish()

  // 多数 REVISE 时自动进入修订（合并原 one-shot 的自动修订逻辑）：
  // 修订输入用拼接后的全部审查者意见，而非仅最后一位
  if (result.decision === 'revise' && result.generatorOutput && result.reviewerOutput && !io.signal?.aborted) {
    const revised = await runRevise(question, result.generatorOutput, result.reviewerOutput, io, activeSpeakers)
    result.messages = [...result.messages, ...revised]
    io.onProgress?.({ userMessage: question, mode: 'review', messages: result.messages })
  }

  return result
}

export async function runRevise(
  question: string,
  generatorOutput: string,
  reviewerOutput: string,
  io: SessionIO,
  speakers?: SpeakerConfig[],
): Promise<NonNullable<SavedConversation['messages']>> {
  const activeSpeakers = speakers ?? getModeConfig('review').speakers
  const orchestrator = getOrchestrator('review')!

  const renderer = rendererFor(io, 'sequential', activeSpeakers)

  const revised: NonNullable<SavedConversation['messages']> = []
  await consume(
    orchestrator.run({
      messages: [{ role: 'user', content: question }],
      speakers: activeSpeakers,
      signal: io.signal,
      options: { revise: true, generatorOutput, reviewerOutput },
    }),
    renderer,
    event => {
      if (event.type === 'speaker-done') {
        revised.push({
          speakerId: event.speakerId,
          speakerLabel: event.speakerLabel,
          content: event.content,
          ...(event.metadata?.phase ? { phase: event.metadata.phase } : {}),
        })
      }
    },
  )
  renderer.finish()
  return revised
}

// ─── Solo ───────────────────────────────────────────────────────

export interface SoloTurnResult {
  content: string
  aborted: boolean
}

/**
 * solo 单聊一轮：把完整历史（full-history 上下文）+ 本轮问题交给唯一
 * speaker 流式回答。增量落盘只在 turn 粒度调用一次（solo 只有一个
 * speaker，不像 roundtable/review 需要逐 speaker 落盘）。
 */
export async function runSoloTurn(
  history: SoloMessage[],
  question: string,
  io: SessionIO,
  speaker?: SpeakerConfig,
): Promise<SoloTurnResult> {
  const activeSpeaker = speaker ?? getModeConfig('solo').speakers[0]
  const orchestrator = getOrchestrator('solo')!
  const messages: ChatMessage[] = [
    ...history.map(h => ({ role: h.role, content: h.content }) as ChatMessage),
    { role: 'user', content: question },
  ]

  const renderer = rendererFor(io, 'sequential', [activeSpeaker])

  let content = ''
  await consume(
    orchestrator.run({ messages, speakers: [activeSpeaker], signal: io.signal }),
    renderer,
    event => {
      if (event.type === 'chunk') content += event.content
    },
  )
  renderer.finish()

  const aborted = Boolean(io.signal?.aborted)
  const newHistory: SoloMessage[] = [
    ...history,
    { role: 'user', content: question },
    { role: 'assistant', content },
  ]
  io.onProgress?.({ userMessage: question, mode: 'solo', soloHistory: newHistory })

  return { content, aborted }
}
