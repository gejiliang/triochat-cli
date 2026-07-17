import type { ConversationMeta } from '@/lib/session-types'
import { getModeConfig } from './modes/registry'

interface ExportMessage {
  speakerId: string
  speakerLabel: string
  content: string
  phase?: string
  round?: number
}

const AI_GENERATED_LABEL = 'AI 生成合成内容'

/** YAML 双引号字符串转义（frontmatter 安全：标题可含引号/冒号等任意字符） */
function yamlQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** 本地时区 ISO（秒级，无时区后缀）—— Obsidian 的 date 属性可直接识别 */
function localIso(timestamp: number): string {
  const d = new Date(timestamp)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  )
}

export interface CompareTurnExport {
  userMessage: string
  responses: { speakerId: string; speakerLabel: string; content: string }[]
  selectedIndex: number | null
}

export function exportToMarkdown(
  conversation: ConversationMeta,
  userMessage: string,
  messages: ExportMessage[],
  conclusion?: string | null,
  compareTurns?: CompareTurnExport[]
): string {
  const modeConfig = getModeConfig(conversation.mode)
  const title = conversation.title || '对话记录'
  const lines: string[] = [
    // Obsidian 兼容：YAML frontmatter 承载元数据（Properties 面板 / Dataview 可查询）
    '---',
    `title: ${yamlQuote(title)}`,
    `date: ${localIso(conversation.createdAt)}`,
    `mode: ${conversation.mode}`,
    `mode_label: ${yamlQuote(modeConfig.label)}`,
    `session: ${conversation.id}`,
    'tags:',
    '  - triochat',
    `  - ${conversation.mode}`,
    'ai_generated: true',
    '---',
    '',
    `# ${title}`,
    '',
    // 合规：AI 生成标识须正文可见；[!note] 在 Obsidian/GitHub 渲染为 callout
    `> [!note] ${AI_GENERATED_LABEL}`,
    '> 本文档包含由 AI 生成的合成内容，请结合上下文审慎使用。',
    '',
  ]

  if (conversation.mode === 'compare' && compareTurns?.length) {
    for (let i = 0; i < compareTurns.length; i++) {
      const turn = compareTurns[i]
      lines.push(`## 第 ${i + 1} 轮`, '')
      lines.push(`### 用户提问`, '', turn.userMessage, '')
      lines.push(`### 模型回复`, '')
      for (let j = 0; j < turn.responses.length; j++) {
        const r = turn.responses[j]
        if (!r.content) continue
        const selected = turn.selectedIndex === j ? ' ✅' : ''
        lines.push(`#### ${r.speakerLabel}${selected}`, '', `> ${AI_GENERATED_LABEL}`, '', r.content, '')
      }
    }
  } else if (conversation.mode === 'compare') {
    // Fallback: flat format
    lines.push(`## 用户提问`, '', userMessage, '')
    lines.push('## 模型回复', '')
    for (const msg of messages) {
      lines.push(`### ${msg.speakerLabel}`, '', `> ${AI_GENERATED_LABEL}`, '', msg.content, '')
    }
  } else if (conversation.mode === 'review') {
    lines.push(`## 用户提问`, '', userMessage, '')
    const gen = messages.find(m => m.phase === 'generate')
    const rev = messages.find(m => m.phase === 'review')
    const revise = messages.find(m => m.phase === 'revise')

    if (gen) lines.push('## 生成内容', '', `> ${AI_GENERATED_LABEL}`, '', gen.content, '')
    if (rev) lines.push('## 审查意见', '', `> ${AI_GENERATED_LABEL}`, '', rev.content, '')
    if (revise) lines.push('## 修改版本', '', `> ${AI_GENERATED_LABEL}`, '', revise.content, '')
  } else {
    // roundtable
    lines.push(`## 用户提问`, '', userMessage, '')
    const rounds = new Map<number, ExportMessage[]>()
    for (const msg of messages) {
      const r = msg.round || 1
      if (!rounds.has(r)) rounds.set(r, [])
      rounds.get(r)!.push(msg)
    }

    for (const [round, msgs] of rounds) {
      lines.push(`## 第 ${round} 轮`, '')
      for (const msg of msgs) {
        lines.push(`### ${msg.speakerLabel}`, '', `> ${AI_GENERATED_LABEL}`, '', msg.content, '')
      }
    }

    if (conclusion) {
      lines.push('## 结论', '', `> ${AI_GENERATED_LABEL}`, '', conclusion, '')
    }
  }

  return lines.join('\n')
}

