import { Orchestrator, OrchestratorContext, SpeakerConfig, StreamEvent } from '../types'
import { getAdapter } from '@/lib/llm/providers'
import { ModelId, StreamUsage } from '@/types'
import { publicModelErrorEvent } from '@/lib/security-core'

// Parallel comparison: all speakers stream concurrently, events interleave
// as they arrive (errorStrategy: continue-others — one failing model does
// not stop the rest). Sequential presentation, if needed, is a renderer concern.
export const compareOrchestrator: Orchestrator = {
  async *run(ctx: OrchestratorContext): AsyncGenerator<StreamEvent> {
    const { messages, speakers, signal } = ctx
    if (speakers.length === 0) return
    yield* raceMerge(speakers.map(speaker => runSpeaker(speaker, messages, signal)))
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

// Merge async generators, yielding values in arrival order.
export async function* raceMerge<T>(generators: AsyncGenerator<T>[]): AsyncGenerator<T> {
  type Tagged = { index: number; result: IteratorResult<T> }
  const pending = new Map<number, Promise<Tagged>>()

  const pull = (index: number) => {
    pending.set(
      index,
      generators[index].next().then(result => ({ index, result }))
    )
  }

  generators.forEach((_, i) => pull(i))

  try {
    while (pending.size > 0) {
      const { index, result } = await Promise.race(pending.values())
      pending.delete(index)
      if (!result.done) {
        yield result.value
        pull(index)
      }
    }
  } finally {
    await Promise.allSettled(generators.map(gen => gen.return(undefined)))
  }
}
