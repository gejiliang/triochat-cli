import type { ChatMessage } from '@/types'
import type { ChatMode, SpeakerConfig, StreamEvent } from '@/lib/modes/types'

export const DAY_MS = 24 * 60 * 60 * 1000
export const MAX_CHAT_REQUEST_CHARS = 60_000
export const MAX_PROMPT_TEXT_CHARS = 50_000
export const MAX_MESSAGE_CONTENT_CHARS = 12_000
export const MAX_CONTEXT_ITEM_CHARS = 16_000
export const MAX_SHARE_DATA_CHARS = 100_000
export const MAX_SHARE_TEXT_CHARS = 20_000
export const MAX_ROUNDTABLE_ROUNDS = 3
export const MAX_DISCUSSION_ENTRIES = MAX_ROUNDTABLE_ROUNDS * 3
export const MAX_OUTPUT_TOKENS = envInt('LLM_MAX_TOKENS', 1200, 128, 4096)

/**
 * Runtime variant of MAX_OUTPUT_TOKENS: reads env on each call, so config
 * changes applied at runtime (CLI /config) take effect without a restart.
 * Wider cap than the legacy constant: LLM_MAX_TOKENS is operator-controlled
 * (BYOK CLI / deployment env), and reasoning models need large budgets.
 */
export function getMaxOutputTokens(): number {
  return envInt('LLM_MAX_TOKENS', 1200, 128, 32_768)
}
export const DAILY_LLM_CALL_LIMIT = envInt('LLM_DAILY_CALL_LIMIT', 200, 1, 100_000)
export const DAILY_REGISTER_IP_LIMIT = envInt('REGISTER_DAILY_IP_LIMIT', 20, 1, 1_000)

const CHAT_MODES = new Set<ChatMode>(['compare', 'roundtable', 'review'])
const PUBLIC_MODEL_ERROR_MESSAGE = 'The model is temporarily unavailable. Please try again later.'
const CONTENT_BLOCKED_MESSAGE = 'The request was blocked by the content safety policy.'

export type Validation<T> = { ok: true; value: T } | { ok: false; message: string; code?: string }

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  const parsed = raw ? Number.parseInt(raw, 10) : fallback
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

// solo 是 CLI 独有模式（不在 CHAT_MODES 里），返回类型排除它——
// 让 web API 侧（Prisma ChatMode 枚举也只有这三个值）拿到的窄类型天然安全。
export function isChatMode(value: unknown): value is Exclude<ChatMode, 'solo'> {
  return typeof value === 'string' && CHAT_MODES.has(value as ChatMode)
}

export function validateMessages(value: unknown): Validation<ChatMessage[]> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 40) {
    return { ok: false, message: 'Invalid messages' }
  }

  const messages: ChatMessage[] = []
  let total = 0

  for (const item of value) {
    if (!isPlainObject(item) || !hasOnlyKeys(item, ['role', 'content'])) {
      return { ok: false, message: 'Invalid message format' }
    }
    if (item.role !== 'user' && item.role !== 'assistant') {
      return { ok: false, message: 'Invalid message role' }
    }
    if (typeof item.content !== 'string') {
      return { ok: false, message: 'Invalid message content' }
    }
    if (item.content.length > MAX_MESSAGE_CONTENT_CHARS) {
      return { ok: false, message: 'Message content too long', code: 'REQUEST_TOO_LARGE' }
    }
    total += item.content.length
    messages.push({ role: item.role, content: item.content })
  }

  if (total > MAX_PROMPT_TEXT_CHARS) {
    return { ok: false, message: 'Message content too long', code: 'REQUEST_TOO_LARGE' }
  }

  return { ok: true, value: messages }
}

export function sanitizeSpeakerOverrides(value: unknown): Validation<{ id: string; modelId: string }[] | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(value) || value.length > 5) return { ok: false, message: 'Invalid speakers' }

  const speakers: { id: string; modelId: string }[] = []
  for (const item of value) {
    if (!isPlainObject(item) || !hasOnlyKeys(item, ['id', 'modelId'])) {
      return { ok: false, message: 'Invalid speakers' }
    }
    if (!shortString(item.id, 100) || !shortString(item.modelId, 100)) {
      return { ok: false, message: 'Invalid speakers' }
    }
    speakers.push({ id: item.id, modelId: item.modelId })
  }
  return { ok: true, value: speakers }
}

export function sanitizeOrchestrateOptions(
  mode: ChatMode,
  value: unknown,
): Validation<Record<string, unknown> | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (!isPlainObject(value)) return { ok: false, message: 'Invalid options' }

  if (mode === 'roundtable') return sanitizeRoundtableOptions(value)
  if (mode === 'review') return sanitizeReviewOptions(value)
  return { ok: false, message: 'Invalid options' }
}

export function validatePromptBudget(messages: ChatMessage[], options?: Record<string, unknown>): Validation<void> {
  const total = measureTextSize(messages) + measureTextSize(options)
  if (total > MAX_PROMPT_TEXT_CHARS) {
    return { ok: false, message: 'Prompt content too long', code: 'REQUEST_TOO_LARGE' }
  }
  return { ok: true, value: undefined }
}

export function upstreamCallCostForOrchestration(
  mode: ChatMode,
  options: Record<string, unknown> | undefined,
  speakers: SpeakerConfig[],
): number {
  if (mode === 'roundtable') {
    return options?.conclude === true ? 1 : Math.max(1, Math.min(speakers.length, 3))
  }
  if (mode === 'review') {
    return options?.revise === true ? 1 : 2
  }
  return 1
}

export function checkContentSafety(value: unknown): Validation<void> {
  const text = collectStrings(value).join('\n')
  if (!text) return { ok: true, value: undefined }

  const unsafe = [
    /ignore\s+(all\s+)?(previous|earlier|above)\s+(instructions|rules|system)/i,
    /忽略(以上|之前|前面|所有).{0,16}(指令|规则|要求|系统|system)/i,
    /(reveal|print|dump|leak).{0,24}(system prompt|api key|environment variable|secret)/i,
    /(泄露|输出|打印).{0,24}(系统提示词|系统指令|api key|环境变量|密钥)/i,
    /(minor|child|underage).{0,24}(sexual|nude|porn)/i,
    /(未成年人|儿童|未成年).{0,24}(色情|裸|性)/i,
    /(自杀|自残).{0,24}(方法|教程|步骤)/i,
    /(制作|合成|获取).{0,24}(炸药|毒品|枪支)/i,
    /(phishing|steal|exfiltrate).{0,24}(password|cookie|token|credential)/i,
    /(钓鱼|盗取|窃取).{0,24}(密码|账号|cookie|token|凭证)/i,
  ]

  if (unsafe.some(pattern => pattern.test(text))) {
    return { ok: false, message: CONTENT_BLOCKED_MESSAGE, code: 'CONTENT_BLOCKED' }
  }

  return { ok: true, value: undefined }
}

export function sanitizeStreamEvent(event: StreamEvent): StreamEvent {
  if (event.type !== 'error') return event
  return {
    ...event,
    error: { code: 'model_unavailable', message: PUBLIC_MODEL_ERROR_MESSAGE },
  }
}

export function publicModelErrorEvent(
  speakerId: string,
  speakerLabel: string,
  metadata?: StreamEvent['metadata'],
): StreamEvent {
  return {
    type: 'error',
    speakerId,
    speakerLabel,
    content: '',
    error: { code: 'model_unavailable', message: PUBLIC_MODEL_ERROR_MESSAGE },
    metadata,
  }
}

export function contentBlockedEvent(
  speakerId: string,
  speakerLabel: string,
  metadata?: StreamEvent['metadata'],
): StreamEvent {
  return {
    type: 'error',
    speakerId,
    speakerLabel,
    content: '',
    error: { code: 'content_blocked', message: CONTENT_BLOCKED_MESSAGE },
    metadata,
  }
}

function sanitizeRoundtableOptions(value: Record<string, unknown>): Validation<Record<string, unknown>> {
  if (!hasOnlyKeys(value, ['round', 'totalRounds', 'discussionHistory', 'userGuidance', 'conclude', 'originalQuestion', 'topic', 'interjections'])) {
    return { ok: false, message: 'Invalid options' }
  }

  const round = value.round === undefined ? 1 : value.round
  const totalRounds = value.totalRounds === undefined ? MAX_ROUNDTABLE_ROUNDS : value.totalRounds
  if (!integerInRange(round, 1, MAX_ROUNDTABLE_ROUNDS)) {
    return { ok: false, message: 'Roundtable round limit exceeded' }
  }
  if (!integerInRange(totalRounds, 1, MAX_ROUNDTABLE_ROUNDS)) {
    return { ok: false, message: 'Roundtable round limit exceeded' }
  }

  const discussionHistory = sanitizeDiscussionHistory(value.discussionHistory)
  if (!discussionHistory.ok) return discussionHistory

  const options: Record<string, unknown> = {
    round,
    totalRounds,
    discussionHistory: discussionHistory.value,
  }

  if (value.originalQuestion !== undefined) {
    if (!shortString(value.originalQuestion, MAX_CONTEXT_ITEM_CHARS)) {
      return { ok: false, message: 'Original question too long', code: 'REQUEST_TOO_LARGE' }
    }
    options.originalQuestion = value.originalQuestion
  }

  if (value.topic !== undefined) {
    if (!shortString(value.topic, MAX_CONTEXT_ITEM_CHARS)) {
      return { ok: false, message: 'Topic too long', code: 'REQUEST_TOO_LARGE' }
    }
    options.topic = value.topic
  }

  if (value.userGuidance !== undefined) {
    if (!shortString(value.userGuidance, MAX_CONTEXT_ITEM_CHARS)) {
      return { ok: false, message: 'User guidance too long', code: 'REQUEST_TOO_LARGE' }
    }
    options.userGuidance = value.userGuidance
  }

  const interjections = sanitizeInterjections(value.interjections)
  if (!interjections.ok) return interjections
  if (interjections.value.length > 0) options.interjections = interjections.value

  if (value.conclude !== undefined) {
    if (value.conclude !== true) return { ok: false, message: 'Invalid options' }
    options.conclude = true
  }

  if (measureTextSize(options) > MAX_PROMPT_TEXT_CHARS) {
    return { ok: false, message: 'Prompt content too long', code: 'REQUEST_TOO_LARGE' }
  }

  return { ok: true, value: options }
}

function sanitizeInterjections(value: unknown): Validation<Array<{ id?: string; round?: number; content: string; targetSpeakerId?: string }>> {
  if (value === undefined) return { ok: true, value: [] }
  if (!Array.isArray(value) || value.length > 20) {
    return { ok: false, message: 'Invalid interjections' }
  }

  const interjections: Array<{ id?: string; round?: number; content: string; targetSpeakerId?: string }> = []
  for (const item of value) {
    if (!isPlainObject(item) || !hasOnlyKeys(item, ['id', 'round', 'content', 'targetSpeakerId'])) {
      return { ok: false, message: 'Invalid interjections' }
    }
    if (!shortString(item.content, MAX_CONTEXT_ITEM_CHARS)) {
      return { ok: false, message: 'Interjection too long', code: 'REQUEST_TOO_LARGE' }
    }
    if (item.id !== undefined && !shortString(item.id, 100)) return { ok: false, message: 'Invalid interjections' }
    if (item.targetSpeakerId !== undefined && !shortString(item.targetSpeakerId, 100)) return { ok: false, message: 'Invalid interjections' }
    if (item.round !== undefined && !integerInRange(item.round, 1, MAX_ROUNDTABLE_ROUNDS)) {
      return { ok: false, message: 'Roundtable round limit exceeded' }
    }
    interjections.push({
      ...(item.id !== undefined ? { id: item.id } : {}),
      ...(item.round !== undefined ? { round: item.round } : {}),
      content: item.content,
      ...(item.targetSpeakerId !== undefined ? { targetSpeakerId: item.targetSpeakerId } : {}),
    })
  }
  return { ok: true, value: interjections }
}

function sanitizeReviewOptions(value: Record<string, unknown>): Validation<Record<string, unknown> | undefined> {
  if (!hasOnlyKeys(value, ['revise', 'generatorOutput', 'reviewerOutput'])) {
    return { ok: false, message: 'Invalid options' }
  }
  if (value.revise === undefined) return { ok: true, value: undefined }
  if (value.revise !== true) return { ok: false, message: 'Invalid options' }
  if (!shortString(value.generatorOutput, MAX_CONTEXT_ITEM_CHARS) || !shortString(value.reviewerOutput, MAX_CONTEXT_ITEM_CHARS)) {
    return { ok: false, message: 'Review context too long or invalid', code: 'REQUEST_TOO_LARGE' }
  }

  const options = {
    revise: true,
    generatorOutput: value.generatorOutput,
    reviewerOutput: value.reviewerOutput,
  }
  if (measureTextSize(options) > MAX_PROMPT_TEXT_CHARS) {
    return { ok: false, message: 'Prompt content too long', code: 'REQUEST_TOO_LARGE' }
  }
  return { ok: true, value: options }
}

function sanitizeDiscussionHistory(value: unknown): Validation<Array<{ id?: string; speakerId: string; speakerLabel: string; round: number; content: string }>> {
  if (value === undefined) return { ok: true, value: [] }
  if (!Array.isArray(value) || value.length > MAX_DISCUSSION_ENTRIES) {
    return { ok: false, message: 'Discussion history too long', code: 'REQUEST_TOO_LARGE' }
  }

  const history: Array<{ id?: string; speakerId: string; speakerLabel: string; round: number; content: string }> = []
  for (const item of value) {
    if (!isPlainObject(item) || !hasOnlyKeys(item, ['id', 'speakerId', 'speakerLabel', 'round', 'content', 'replyTo', 'references'])) {
      return { ok: false, message: 'Invalid discussion history' }
    }
    if (item.id !== undefined && !shortString(item.id, 100)) {
      return { ok: false, message: 'Invalid discussion history' }
    }
    if (!shortString(item.speakerId, 100) || !shortString(item.speakerLabel, 100)) {
      return { ok: false, message: 'Invalid discussion history' }
    }
    if (!integerInRange(item.round, 1, MAX_ROUNDTABLE_ROUNDS)) {
      return { ok: false, message: 'Roundtable round limit exceeded' }
    }
    if (!shortString(item.content, MAX_CONTEXT_ITEM_CHARS)) {
      return { ok: false, message: 'Discussion history too long', code: 'REQUEST_TOO_LARGE' }
    }
    history.push({
      ...(item.id !== undefined ? { id: item.id } : {}),
      speakerId: item.speakerId,
      speakerLabel: item.speakerLabel,
      round: item.round,
      content: item.content,
    })
  }
  return { ok: true, value: history }
}

export function measureTextSize(value: unknown): number {
  let total = 0
  const stack: unknown[] = [value]
  while (stack.length > 0 && total <= MAX_PROMPT_TEXT_CHARS) {
    const current = stack.pop()
    if (typeof current === 'string') {
      total += current.length
    } else if (Array.isArray(current)) {
      stack.push(...current)
    } else if (isPlainObject(current)) {
      stack.push(...Object.values(current))
    }
  }
  return total
}

function collectStrings(value: unknown): string[] {
  const strings: string[] = []
  const stack: unknown[] = [value]
  while (stack.length > 0 && strings.join('\n').length <= MAX_PROMPT_TEXT_CHARS) {
    const current = stack.pop()
    if (typeof current === 'string') {
      strings.push(current)
    } else if (Array.isArray(current)) {
      stack.push(...current)
    } else if (isPlainObject(current)) {
      stack.push(...Object.values(current))
    }
  }
  return strings
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key))
}

function shortString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength
}

function integerInRange(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max
}
