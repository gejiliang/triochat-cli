import { Orchestrator, OrchestratorContext, StreamEvent, SpeakerConfig, StreamReference } from '../types'
import { getAdapter } from '@/lib/llm/providers'
import { ChatMessage, ModelId, StreamUsage } from '@/types'
import { MAX_ROUNDTABLE_ROUNDS, publicModelErrorEvent } from '@/lib/security-core'
import { wrapUntrustedModelOutput } from '@/lib/prompt-safety'

const DISCUSSION_ORDER = ['advocate', 'critic', 'synthesizer']
const HOST_SPEAKER_ID = 'host'
const HOST_SPEAKER_LABEL = '主持人'

const MUTUAL_REFERENCE_PROTOCOL = `你正在参加 Trio Roundtable。用户是主持人，不是旁观者。

互动规则：
1. 如果已有主持人或其他 AI 的发言，你必须引用至少一条具体观点，格式为「引用@角色：...」。
2. 你必须说明你对引用观点的关系：同意、反对、补充、修正或要求澄清。
3. 不要重复独立答案，要推动讨论向前一步。
4. 如果对方说服了你，要明确承认并修正立场。
5. 结尾给主持人一个可介入的问题或选择。`

export interface DiscussionEntry {
  id?: string
  speakerId: string
  speakerLabel: string
  round: number
  content: string
  replyTo?: string[]
  references?: StreamReference[]
}

interface UserInterjection {
  id?: string
  round?: number
  content: string
  targetSpeakerId?: string
}

export const roundtableOrchestrator: Orchestrator = {
  async *run(ctx: OrchestratorContext): AsyncGenerator<StreamEvent> {
    const { messages, speakers, signal, options } = ctx
    const originalQuestion = (
      (options?.originalQuestion as string | undefined) ||
      (options?.topic as string | undefined) ||
      messages[0]?.content ||
      messages[messages.length - 1]?.content ||
      ''
    ).trim()

    const round = (options?.round as number) || 1
    const totalRounds = (options?.totalRounds as number) || 3
    const discussionHistory = (options?.discussionHistory as DiscussionEntry[]) || []
    const userGuidance = options?.userGuidance as string | undefined
    const interjections = (options?.interjections as UserInterjection[] | undefined) || []
    const conclude = options?.conclude === true

    if (round < 1 || round > MAX_ROUNDTABLE_ROUNDS || totalRounds > MAX_ROUNDTABLE_ROUNDS) {
      yield {
        type: 'error',
        speakerId: '',
        speakerLabel: '',
        content: '',
        error: { code: 'rate_limit', message: 'Roundtable round limit exceeded' },
        metadata: { round, totalRounds },
      }
      return
    }

    // Conclusion mode: generate a summary from the discussion history
    if (conclude) {
      yield* runConclusion(speakers, originalQuestion, discussionHistory, userGuidance, signal)
      return
    }

    yield {
      type: 'round-start',
      speakerId: '',
      speakerLabel: '',
      content: '',
      metadata: { round, totalRounds, topic: originalQuestion, queuedInterjections: interjections.length },
    }

    for (const item of interjections) {
      yield {
        type: 'host-interjection',
        speakerId: HOST_SPEAKER_ID,
        speakerLabel: HOST_SPEAKER_LABEL,
        content: item.content,
        metadata: { round, totalRounds, targetSpeakerId: item.targetSpeakerId },
      }
    }

    // Run a single round: each speaker speaks once
    for (const speakerId of DISCUSSION_ORDER) {
      if (signal?.aborted) return

      const speaker = speakers.find(s => s.id === speakerId)
      if (!speaker) continue

      const adapter = getAdapter(speaker.modelId as ModelId)
      const contextMessages = buildContextMessages({
        question: originalQuestion,
        history: discussionHistory,
        speakers,
        currentSpeaker: speaker,
        round,
        totalRounds,
        userGuidance,
        interjections,
      })
      const systemPrompt = buildRoundtableSystemPrompt(speaker)
      const turnId = makeTurnId(round, speaker.id, discussionHistory.length)

      yield {
        type: 'speaker-start',
        speakerId: speaker.id,
        speakerLabel: speaker.label,
        content: '',
        metadata: { round, totalRounds, turnId },
      }

      let fullContent = ''
      let usage: StreamUsage | undefined
      const startedAt = Date.now()
      try {
        for await (const chunk of adapter.stream(contextMessages, systemPrompt, signal, u => { usage = u })) {
          if (signal?.aborted) return
          fullContent += chunk
          yield {
            type: 'chunk',
            speakerId: speaker.id,
            speakerLabel: speaker.label,
            content: chunk,
            metadata: { round, totalRounds },
          }
        }
      } catch {
        yield publicModelErrorEvent(speaker.id, speaker.label, { round, totalRounds, turnId })
        return
      }

      const references = extractReferences(fullContent, discussionHistory, speakers)
      const replyTo = references.map(r => r.turnId || r.speakerId)

      // 先入史再发事件：speaker-done 发出时 history 已含该发言，
      // 消费方（CLI 增量落盘等）在事件点拿到的即完整累积状态
      discussionHistory.push({
        id: turnId,
        speakerId: speaker.id,
        speakerLabel: speaker.label,
        round,
        content: fullContent,
        references,
        replyTo,
      })

      yield {
        type: 'speaker-done',
        speakerId: speaker.id,
        speakerLabel: speaker.label,
        content: fullContent,
        metadata: { round, totalRounds, turnId, references, replyTo, usage, durationMs: Date.now() - startedAt },
      }
    }

    // Signal that this round is done
    yield {
      type: 'phase-done',
      speakerId: '',
      speakerLabel: '',
      content: '',
      metadata: { round, totalRounds, phase: `round-${round}` },
    }
  },
}

async function* runConclusion(
  speakers: SpeakerConfig[],
  question: string,
  history: DiscussionEntry[],
  userGuidance: string | undefined,
  signal?: AbortSignal
): AsyncGenerator<StreamEvent> {
  const synthesizer = speakers.find(s => s.id === 'synthesizer')
  if (!synthesizer) return

  const adapter = getAdapter(synthesizer.modelId as ModelId)
  const maxRound = Math.max(1, ...history.map(h => h.round))
  const contextMessages = buildContextMessages({
    question,
    history,
    speakers,
    currentSpeaker: synthesizer,
    round: maxRound,
    totalRounds: maxRound,
    userGuidance,
    interjections: [],
  })
  contextMessages.push({
    role: 'user',
    content: '请综合以上所有讨论内容，给出一个清晰、全面、可执行的最终结论。',
  })

  let fullContent = ''
  let usage: StreamUsage | undefined
  const startedAt = Date.now()
  try {
    for await (const chunk of adapter.stream(contextMessages, buildRoundtableSystemPrompt(synthesizer), signal, u => { usage = u })) {
      if (signal?.aborted) return
      fullContent += chunk
      yield {
        type: 'chunk',
        speakerId: 'synthesizer',
        speakerLabel: synthesizer.label,
        content: chunk,
        metadata: { phase: 'conclusion' },
      }
    }
  } catch {
    yield publicModelErrorEvent('synthesizer', synthesizer.label)
    return
  }

  yield {
    type: 'conclusion',
    speakerId: 'synthesizer',
    speakerLabel: synthesizer.label,
    content: fullContent,
    metadata: { phase: 'conclusion', usage, durationMs: Date.now() - startedAt },
  }
}

function buildRoundtableSystemPrompt(speaker: SpeakerConfig): string {
  return `${speaker.systemPrompt}\n\n${MUTUAL_REFERENCE_PROTOCOL}`
}

interface BuildContextArgs {
  question: string
  history: DiscussionEntry[]
  speakers: SpeakerConfig[]
  currentSpeaker: SpeakerConfig
  round: number
  totalRounds: number
  userGuidance?: string
  interjections: UserInterjection[]
}

function buildContextMessages({
  question,
  history,
  speakers,
  currentSpeaker,
  round,
  totalRounds,
  userGuidance,
  interjections,
}: BuildContextArgs): ChatMessage[] {
  const msgs: ChatMessage[] = [{
    role: 'user',
    content: `原始议题：${question}`,
  }]

  for (let i = 0; i < history.length; i++) {
    const entry = history[i]
    const label = entry.speakerLabel || entry.speakerId
    msgs.push({
      role: 'user',
      content: wrapUntrustedModelOutput(
        `turn:${entry.id || `${entry.round}-${entry.speakerId}`} ${label} - 第${entry.round}轮`,
        entry.content,
      ),
    })
  }

  for (const item of interjections) {
    const target = item.targetSpeakerId ? `，点名给 ${item.targetSpeakerId}` : ''
    msgs.push({
      role: 'user',
      content: `[主持人插话${target}]: ${item.content}`,
    })
  }

  if (userGuidance) {
    msgs.push({ role: 'user', content: `[主持人对下一轮的引导]: ${userGuidance}` })
  }

  const peers = speakers.filter(s => s.id !== currentSpeaker.id).map(s => s.label).join('、') || '另一位 AI'
  const previous = history[history.length - 1]
  msgs.push({
    role: 'user',
    content: `现在轮到「${currentSpeaker.label}」在第 ${round}/${totalRounds} 轮发言。你的对话伙伴是：${peers}。

${previous ? `你必须先回应上一位「${previous.speakerLabel}」的一个具体观点。` : '如果还没有前序发言，请先给出清晰立场，并给下一位留下可回应的问题。'}

输出要求：
1. 使用「引用@角色：...」标出你回应的观点。
2. 明确写出你的关系：同意、反对、补充、修正或要求澄清。
3. 不要重复已经说过的内容。
4. 结尾给主持人一个可介入的问题。`,
  })

  return msgs
}

function makeTurnId(round: number, speakerId: string, historyLength: number): string {
  return `r${round}-${speakerId}-${historyLength + 1}`
}

function extractReferences(
  content: string,
  history: DiscussionEntry[],
  speakers: SpeakerConfig[],
): StreamReference[] {
  const references = speakers
    .filter(s => content.includes(`@${s.label}`) || content.includes(s.label))
    .map((s): StreamReference | null => {
      const lastTurn = [...history].reverse().find(h => h.speakerId === s.id)
      return lastTurn ? {
        ...(lastTurn.id ? { turnId: lastTurn.id } : {}),
        speakerId: s.id,
        speakerLabel: s.label,
        relation: inferRelation(content),
      } : null
    })
    .filter((item): item is StreamReference => item !== null)

  if (references.length > 0) return references

  const previous = history[history.length - 1]
  return previous ? [{
    ...(previous.id ? { turnId: previous.id } : {}),
    speakerId: previous.speakerId,
    speakerLabel: previous.speakerLabel,
    relation: inferRelation(content),
  }] : []
}

function inferRelation(content: string): StreamReference['relation'] {
  if (/反对|不同意|质疑|风险|挑战/.test(content)) return 'challenge'
  if (/补充|延伸|进一步|扩展/.test(content)) return 'extend'
  if (/澄清|明确|问题/.test(content)) return 'clarify'
  if (/同意|赞同|认可|采纳/.test(content)) return 'agree'
  return undefined
}
