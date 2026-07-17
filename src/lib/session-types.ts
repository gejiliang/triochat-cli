// 会话持久化类型：Web（zustand persist / 导出）与 CLI（本地 JSON 会话）共用。
// 只依赖核心层，供 store 与 cli 双端 import —— 不要在这里引入 web 专用依赖。
import type { ChatMode, StreamReference } from '@/lib/modes/types'

export interface ConversationMeta {
  id: string
  mode: ChatMode
  title: string
  createdAt: number
  updatedAt: number
}

export interface SavedCompareTurn {
  userMessage: string
  responses: { speakerId: string; speakerLabel: string; content: string }[]
  selectedIndex: number | null
}

export interface SavedConversation {
  userMessage: string
  mode: ChatMode
  // Compare
  compareHistory?: SavedCompareTurn[]
  // Sequential (roundtable / review)
  messages?: { speakerId: string; speakerLabel: string; content: string; round?: number; phase?: string }[]
  conclusion?: string | null
  // Roundtable-specific
  originalQuestion?: string
  roundtableGuidances?: { round: number; content: string }[]
  roundtableHistory?: {
    id?: string
    speakerId: string
    speakerLabel: string
    round: number
    content: string
    replyTo?: string[]
    references?: StreamReference[]
  }[]
  roundtableRound?: number
}
