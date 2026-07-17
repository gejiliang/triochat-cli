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

export interface SoloTurnExport {
  role: 'user' | 'assistant'
  content: string
}

export function exportToMarkdown(
  conversation: ConversationMeta,
  userMessage: string,
  messages: ExportMessage[],
  conclusion?: string | null,
  compareTurns?: CompareTurnExport[],
  participants?: string[],
  soloHistory?: SoloTurnExport[]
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
    ...(participants?.length
      ? ['participants:', ...participants.map(p => `  - ${yamlQuote(p)}`)]
      : []),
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
  } else if (conversation.mode === 'solo') {
    let turnIndex = 0
    for (let i = 0; i < (soloHistory?.length || 0); i++) {
      const turn = soloHistory![i]
      if (turn.role !== 'user') continue
      turnIndex += 1
      const reply = soloHistory![i + 1]
      lines.push(`## 第 ${turnIndex} 轮`, '')
      lines.push('### 用户提问', '', turn.content, '')
      if (reply?.role === 'assistant') {
        lines.push('### 回答', '', `> ${AI_GENERATED_LABEL}`, '', reply.content, '')
      }
    }
  } else if (conversation.mode === 'review') {
    lines.push(`## 用户提问`, '', userMessage, '')
    const gen = messages.find(m => m.phase === 'generate')
    // 多审查者依序投票（§3.3）：全部 review 阶段消息都要导出，不能只取第一个，
    // 否则第二位及以后审查者的意见会在导出结果里悄悄丢失
    const reviews = messages.filter(m => m.phase === 'review')
    const revise = messages.find(m => m.phase === 'revise')

    if (gen) lines.push('## 生成内容', '', `> ${AI_GENERATED_LABEL}`, '', gen.content, '')
    if (reviews.length === 1) {
      lines.push('## 审查意见', '', `> ${AI_GENERATED_LABEL}`, '', reviews[0].content, '')
    } else if (reviews.length > 1) {
      lines.push('## 审查意见', '')
      for (const r of reviews) {
        lines.push(`### ${r.speakerLabel}`, '', `> ${AI_GENERATED_LABEL}`, '', r.content, '')
      }
    }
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

