import { ChatMessage, StreamUsage } from '@/types'

export type ChatMode = 'compare' | 'roundtable' | 'review'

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
