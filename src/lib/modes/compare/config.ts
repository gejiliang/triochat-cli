import { ModeConfig } from '../types'
import { getRegionModels, getRegionLabels } from '@/lib/region'
import { answerLengthDirective } from '../answer-length'
import { promptOverride } from '../prompt-overrides'

export function getCompareSystemPrompt(): string {
  return `你正在参与一个多模型对比回答。必须严格遵守以下格式规范：

【格式要求】
1. ${answerLengthDirective()}
2. 必须使用编号列表（1. 2. 3.）组织回答，每点一句话概括
3. 先用一句话直接回答核心问题，再展开分点
4. 不要自我介绍、不要寒暄、不要说"好的"之类的开场白
5. 不要提及自己是哪个模型或AI
6. 使用与用户相同的语言回答`
}

/** @deprecated Use getCompareSystemPrompt() for runtime answer-range config */
export const COMPARE_SYSTEM_PROMPT = getCompareSystemPrompt()

/**
 * 参与者带自定义角色时的轻指令：只补篇幅与语言约束，不强加 compare 默认
 * 的编号列表格式要求（角色扮演优先，格式让位）。供 CLI participants.ts
 * 在「基座 = persona.systemPrompt」之上拼接使用。
 */
export function getCompareParticipantDirective(): string {
  return `${answerLengthDirective()}。使用与用户相同的语言回答，不要提及自己是哪个模型或AI。`
}

export function getCompareModeConfig(): ModeConfig {
  const models = getRegionModels()
  const labels = getRegionLabels()
  const systemPrompt = promptOverride('compare') || getCompareSystemPrompt()

  return {
    id: 'compare',
    label: '对比模式',
    description: labels.compareDesc,
    icon: '⚡',
    speakers: models.map((m, i) => ({
      id: ['kimi', 'minimax', 'deepseek'][i] || `speaker-${i}`,
      label: m.label,
      modelId: m.id,
      systemPrompt,
      color: m.color,
    })),
    orchestration: 'parallel',
    ui: {
      layout: 'side-by-side',
      requireSelection: true,
      showProgress: false,
      showConclusion: false,
    },
    contextBuilder: 'selected-branch',
    errorStrategy: 'continue-others',
  }
}

/** @deprecated Use getCompareModeConfig() for region-aware config */
export const compareModeConfig = getCompareModeConfig()
