import { ChatMessage, StreamUsage } from '@/types'

export type ChatMode = 'compare' | 'roundtable' | 'review' | 'solo'

export interface SpeakerConfig {
  id: string
  label: string
  modelId: string
  systemPrompt: string
  color: string // Tailwind color prefix, e.g. 'emerald', 'amber'
}

export type StreamEventType =
  | 'round-start'
  | 'speaker-start'
  | 'chunk'
  | 'speaker-done'
  | 'host-interjection'
  | 'disagreement'
  | 'phase-done'
  | 'conclusion'
  | 'error'

export interface StreamReference {
  turnId?: string
  speakerId: string
  speakerLabel: string
  quote?: string
  relation?: 'agree' | 'challenge' | 'extend' | 'clarify'
}

export interface StreamEvent {
  type: StreamEventType
  speakerId: string
  speakerLabel: string
  content: string
  metadata?: {
    round?: number
    phase?: string
    totalRounds?: number
    topic?: string
    turnId?: string
    replyTo?: string[]
    references?: StreamReference[]
    targetSpeakerId?: string
    queuedInterjections?: number
    /** Provider-reported token usage for this speaker's completion (on speaker-done/conclusion) */
    usage?: StreamUsage
    /** Wall-clock duration of this speaker's generation in ms (on speaker-done/conclusion) */
    durationMs?: number
    /** review 模式单个 reviewer 的裁决（speaker-done，正则提取失败为 unknown） */
    verdict?: 'approve' | 'revise' | 'unknown'
    /** review 投票统计：APPROVE 票数（phase-done, phase: 'review-vote'） */
    approve?: number
    /** review 投票统计：REVISE 票数，unknown 计入 revise（phase-done, phase: 'review-vote'） */
    revise?: number
    /** review 投票结果：revise 票 ≥ approve 票则为 revise（平票从严） */
    decision?: 'approve' | 'revise'
  }
  error?: {
    code: 'timeout' | 'rate_limit' | 'network' | 'unknown' | 'model_unavailable' | 'content_blocked'
    message: string
  }
}

export interface ModeConfig {
  id: ChatMode
  label: string
  description: string
  icon: string
  speakers: SpeakerConfig[]
  orchestration: 'parallel' | 'sequential'
  ui: {
    layout: 'side-by-side' | 'timeline'
    requireSelection: boolean
    showProgress: boolean
    showConclusion: boolean
  }
  contextBuilder: 'selected-branch' | 'full-history' | 'none'
  errorStrategy: 'abort-all' | 'continue-others'
}

export interface OrchestratorContext {
  messages: ChatMessage[]
  speakers: SpeakerConfig[]
  signal?: AbortSignal
  options?: Record<string, unknown>
}

export interface Orchestrator {
  run(ctx: OrchestratorContext): AsyncGenerator<StreamEvent>
}
