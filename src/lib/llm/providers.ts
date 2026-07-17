import OpenAI from 'openai'
import { LLMAdapter, ChatMessage, StreamUsage } from '@/types'
import { getRegionModels, getRegionModel, getDefaultBaseUrl, RegionModelConfig } from '@/lib/region'
import { MAX_MESSAGE_CONTENT_CHARS, getMaxOutputTokens } from '@/lib/security-core'

function createAdapter(config: RegionModelConfig): LLMAdapter {
  const baseURL = config.baseUrlEnv
    ? (process.env[config.baseUrlEnv] || getDefaultBaseUrl())
    : getDefaultBaseUrl()

  // Per-slot key wins; LLM_API_KEY is the shared fallback for single-key
  // gateways (custom OpenAI-compatible endpoints, CLI BYOK)
  const resolveApiKey = () => process.env[config.apiKeyEnv] || process.env.LLM_API_KEY

  const client = new OpenAI({
    apiKey: resolveApiKey() || 'missing',
    baseURL,
    timeout: 30_000,
  })

  return {
    async *stream(
      messages: ChatMessage[],
      systemPrompt?: string,
      signal?: AbortSignal,
      onUsage?: (usage: StreamUsage) => void,
    ) {
      if (!resolveApiKey()) {
        throw new Error(`Missing API key: set ${config.apiKeyEnv} in environment`)
      }
      const formattedMessages: OpenAI.ChatCompletionMessageParam[] = []
      if (systemPrompt) {
        formattedMessages.push({ role: 'system', content: systemPrompt })
      }
      for (const m of messages) {
        if ((m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
          throw new Error('Invalid chat message')
        }
        if (m.content.length > MAX_MESSAGE_CONTENT_CHARS) {
          throw new Error('Chat message too long')
        }
        formattedMessages.push({ role: m.role, content: m.content })
      }

      const stream = await client.chat.completions.create({
        model: config.providerModel,
        messages: formattedMessages,
        stream: true,
        max_tokens: getMaxOutputTokens(),
        // Final chunk carries token usage (choices is empty there);
        // OpenAI-compatible gateways that don't support this ignore it.
        stream_options: { include_usage: true },
      }, { signal })

      let yieldedAny = false
      let finishReason: string | null | undefined
      for await (const chunk of stream) {
        if (signal?.aborted) return
        const content = chunk.choices[0]?.delta?.content
        if (content) {
          yieldedAny = true
          yield content
        }
        if (chunk.choices[0]?.finish_reason) {
          finishReason = chunk.choices[0].finish_reason
        }
        if (chunk.usage) {
          onUsage?.({
            promptTokens: chunk.usage.prompt_tokens,
            completionTokens: chunk.usage.completion_tokens,
          })
        }
      }

      // Reasoning models can spend the entire token budget on hidden
      // "thinking" output (not exposed via delta.content) and hit
      // max_tokens before producing any real answer. Surface that as an
      // error instead of silently completing with empty content.
      if (!yieldedAny && finishReason === 'length') {
        throw new Error(
          'Model exhausted its token budget on reasoning before producing an answer. ' +
          'Increase maxTokens or use a non-reasoning model.'
        )
      }
    },
  }
}

/**
 * Get adapter by model slot ID (model-a, model-b, model-c)
 * or by legacy model ID (kimi-k2.5, minimax-m2.5, deepseek-v3)
 */
export function getAdapter(modelId: string): LLMAdapter {
  // Try slot ID first
  let config = getRegionModel(modelId)

  // Legacy model ID fallback: map old IDs to slots
  if (!config) {
    const legacyMap: Record<string, string> = {
      'kimi-k2.5': 'model-a',
      'minimax-m2.5': 'model-b',
      'deepseek-v3': 'model-c',
    }
    const slotId = legacyMap[modelId]
    if (slotId) config = getRegionModel(slotId)
  }

  if (!config) throw new Error(`Unknown model: ${modelId}`)
  return createAdapter(config)
}

export function getDefaultModels(): string[] {
  return getRegionModels().map(m => m.id)
}

export function getModelDisplayNames(): Record<string, string> {
  const names: Record<string, string> = {}
  for (const m of getRegionModels()) {
    names[m.id] = m.label
  }
  return names
}

// Legacy exports for backward compatibility
export const DEFAULT_MODELS = getDefaultModels()
export const MODEL_DISPLAY_NAMES = getModelDisplayNames()
