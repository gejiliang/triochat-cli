import { Orchestrator, OrchestratorContext, SpeakerConfig, StreamEvent } from '../types'
import { getAdapter } from '@/lib/llm/providers'
import { ModelId, StreamUsage } from '@/types'
import { publicModelErrorEvent } from '@/lib/security-core'

// solo 只有一个 speaker：把完整历史（ctx.messages，由 contextBuilder:
// 'full-history' 保证）交给它流式回答一次。事件与 abort/错误处理照抄
// compare 的 runSpeaker 模式，唯一区别是不需要 raceMerge（单一 speaker）。
export const soloOrchestrator: Orchestrator = {
  async *run(ctx: OrchestratorContext): AsyncGenerator<StreamEvent> {
    const { messages, speakers, signal } = ctx
    if (speakers.length === 0) return
    yield* runSpeaker(speakers[0], messages, signal)
  },
}

async function* runSpeaker(
  speaker: SpeakerConfig,
  messages: OrchestratorContext['messages'],
  signal?: AbortSignal
): AsyncGenerator<StreamEvent> {
  yield { type: 'speaker-start', speakerId: speaker.id, speakerLabel: speaker.label, content: '' }

  let usage: StreamUsage | undefined
  const startedAt = Date.now()
  try {
    const adapter = getAdapter(speaker.modelId as ModelId)
    for await (const chunk of adapter.stream(messages, speaker.systemPrompt, signal, u => { usage = u })) {
      if (signal?.aborted) return
      yield { type: 'chunk', speakerId: speaker.id, speakerLabel: speaker.label, content: chunk }
    }
    yield {
      type: 'speaker-done',
      speakerId: speaker.id,
      speakerLabel: speaker.label,
      content: '',
      metadata: { usage, durationMs: Date.now() - startedAt },
    }
  } catch (error) {
    if ((error as Error).name === 'AbortError') return
    yield publicModelErrorEvent(speaker.id, speaker.label)
  }
}
