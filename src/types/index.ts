export type ChatMode = 'compare' | 'roundtable' | 'review' | 'solo'
export type MessageRole = 'user' | 'assistant'
/** Model slot IDs (region-neutral). Actual model resolved at runtime via region config. Slots d-f exist only when LLM_MODEL_D/E/F envs are set. */
export type ModelSlotId = 'model-a' | 'model-b' | 'model-c' | 'model-d' | 'model-e' | 'model-f'
/** @deprecated Use ModelSlotId. Kept for backward compatibility with existing DB records. */
export type ModelId = string
export type Persona = 'advocate' | 'critic' | 'synthesizer'
export type UserTier = 'free' | 'pro'

export interface ChatMessage {
  role: MessageRole
  content: string
}

export interface StreamChunk {
  content: string
  done: boolean
}

export interface RoundtableChunk extends StreamChunk {
  persona: Persona
  round: number
  next?: Persona | 'conclusion'
  type?: 'conclusion'
}

/** Token usage reported by the provider at end of a streamed completion */
export interface StreamUsage {
  promptTokens: number
  completionTokens: number
}

export interface LLMAdapter {
  stream(
    messages: ChatMessage[],
    systemPrompt?: string,
    signal?: AbortSignal,
    onUsage?: (usage: StreamUsage) => void,
  ): AsyncGenerator<string>
}

export interface ConversationData {
  id: string
  mode: ChatMode
  title: string
  createdAt: Date
  messageCount?: number
}

export interface MessageData {
  id: string
  parentId: string | null
  role: MessageRole
  content: string
  modelId: ModelId | null
  isSelected: boolean
  persona: Persona | null
  round: number | null
  createdAt: Date
}
