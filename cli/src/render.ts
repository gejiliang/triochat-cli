// StreamEvent → 终端渲染
import type { SpeakerConfig, StreamEvent } from '@/lib/modes/types'
import { bold, dim, red, speakerColor } from './ansi'
import type { CliLabels } from './i18n'

export interface Renderer {
  handle(event: StreamEvent): void
  finish(): void
}

interface RendererContext {
  speakers: SpeakerConfig[]
  labels: CliLabels
  out: NodeJS.WriteStream
  json: boolean
  /** modelId → 模型显示名（如 model-a → Kimi K2.5） */
  modelNames: Record<string, string>
}

function colorFor(speakers: SpeakerConfig[], speakerId: string): (text: string) => string {
  const speaker = speakers.find(s => s.id === speakerId)
  return speakerColor(speaker?.color || '')
}

function speakerHeader(ctx: RendererContext, event: StreamEvent): string {
  const speaker = ctx.speakers.find(s => s.id === event.speakerId)
  const model = speaker ? ctx.modelNames[speaker.modelId] : undefined
  const color = colorFor(ctx.speakers, event.speakerId)
  return `\n${color(bold(`◆ ${event.speakerLabel || event.speakerId}`))}${model ? dim(` · ${model}`) : ''}\n`
}

function jsonLine(out: NodeJS.WriteStream, event: StreamEvent): void {
  out.write(JSON.stringify(event) + '\n')
}

/**
 * 顺序渲染器：roundtable / review / 结论共用。
 * 以 speakerId+phase 为键，chunk 到达且键变化时打印新头部，天然兼容
 * 没有 speaker-start 的结论流。
 */
export function createSequentialRenderer(ctx: RendererContext): Renderer {
  let currentKey = ''

  const phaseHeader = (phase: string | undefined): string | null => {
    if (phase === 'generate') return ctx.labels.phaseGenerate
    if (phase === 'review') return ctx.labels.phaseReview
    if (phase === 'revise') return ctx.labels.phaseRevise
    if (phase === 'conclusion') return ctx.labels.conclusion
    return null
  }

  return {
    handle(event: StreamEvent) {
      if (ctx.json) return jsonLine(ctx.out, event)

      switch (event.type) {
        case 'round-start': {
          const { round = 1, totalRounds = 1 } = event.metadata || {}
          ctx.out.write(`\n${dim(ctx.labels.round(round, totalRounds))}\n`)
          currentKey = ''
          break
        }
        case 'host-interjection':
          ctx.out.write(`\n${dim(`[${ctx.labels.hostInterjection}] ${event.content}`)}\n`)
          break
        case 'chunk': {
          const key = `${event.speakerId}:${event.metadata?.phase || ''}`
          if (key !== currentKey) {
            currentKey = key
            const phase = phaseHeader(event.metadata?.phase)
            if (phase) {
              const color = colorFor(ctx.speakers, event.speakerId)
              ctx.out.write(`\n${color(bold(phase))} ${dim(event.speakerLabel)}\n`)
            } else {
              ctx.out.write(speakerHeader(ctx, event))
            }
          }
          ctx.out.write(event.content)
          break
        }
        case 'speaker-done':
        case 'conclusion':
          ctx.out.write('\n')
          currentKey = ''
          break
        case 'error':
          ctx.out.write(`\n${red(`✖ ${event.speakerLabel || event.speakerId}: ${event.error?.message || 'error'}`)}\n`)
          currentKey = ''
          break
        default:
          break
      }
    },
    finish() {
      if (!ctx.json) ctx.out.write('\n')
    },
  }
}

/**
 * Compare 渲染器：事件并行交错到达，但终端顺序呈现——
 * 当前 speaker 实时流式，其余先缓冲，前一个完成后整体刷出并转实时。
 */
export function createCompareRenderer(ctx: RendererContext): Renderer {
  const order = ctx.speakers.map(s => s.id)
  interface SpeakerState {
    buffer: string
    done: boolean
    error?: string
  }
  const states = new Map<string, SpeakerState>(order.map(id => [id, { buffer: '', done: false }]))
  let active = 0
  let headerPrinted = false

  const printHeader = (speakerId: string) => {
    const speaker = ctx.speakers.find(s => s.id === speakerId)
    if (!speaker) return
    const idx = order.indexOf(speakerId) + 1
    const color = speakerColor(speaker.color)
    ctx.out.write(`\n${color(bold(`[${idx}] ◆ ${speaker.label}`))}\n`)
  }

  const advance = () => {
    while (active < order.length) {
      const id = order[active]
      const state = states.get(id)!
      if (!headerPrinted) {
        printHeader(id)
        headerPrinted = true
        if (state.buffer) {
          ctx.out.write(state.buffer)
          state.buffer = ''
        }
      }
      if (state.error) {
        ctx.out.write(`\n${red(`✖ ${state.error}`)}\n`)
      } else if (state.done) {
        ctx.out.write('\n')
      } else {
        return // 当前 speaker 仍在流式输出
      }
      active += 1
      headerPrinted = false
    }
  }

  return {
    handle(event: StreamEvent) {
      if (ctx.json) return jsonLine(ctx.out, event)

      const state = states.get(event.speakerId)
      if (!state) return

      switch (event.type) {
        case 'speaker-start':
          if (order[active] === event.speakerId && !headerPrinted) {
            printHeader(event.speakerId)
            headerPrinted = true
          }
          break
        case 'chunk':
          if (order[active] === event.speakerId) {
            if (!headerPrinted) {
              printHeader(event.speakerId)
              headerPrinted = true
            }
            ctx.out.write(event.content)
          } else {
            state.buffer += event.content
          }
          break
        case 'speaker-done':
          state.done = true
          if (order[active] === event.speakerId) advance()
          break
        case 'error':
          state.error = `${event.speakerLabel}: ${event.error?.message || 'error'}`
          state.done = true
          if (order[active] === event.speakerId) advance()
          break
        default:
          break
      }
    },
    finish() {
      // 流被中断时刷出剩余缓冲，避免内容丢失
      advance()
      if (!ctx.json) ctx.out.write('\n')
    },
  }
}
