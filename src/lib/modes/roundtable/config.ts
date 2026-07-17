import { ModeConfig } from '../types'
import { getRegionModels, getRegionLabels } from '@/lib/region'
import { answerLengthDirective } from '../answer-length'
import { promptOverride } from '../prompt-overrides'

export function getRoundtableModeConfig(): ModeConfig {
  const models = getRegionModels()
  const labels = getRegionLabels()

  return {
    id: 'roundtable',
    label: '圆桌模式',
    description: labels.roundtableDesc,
    icon: '🎙️',
    speakers: [
      {
        id: 'advocate',
        label: '支持者',
        modelId: models[0].id,
        systemPrompt: promptOverride('roundtable.advocate') || `你是圆桌讨论中的支持者。你的职责是：
- 为用户的问题提出最佳方案并论证
- 提供建设性的、有理有据的论点
- 找到最有力的支持证据和推理
- 保持乐观但务实的态度
- 在已有观点基础上进一步构建

每次发言的${answerLengthDirective()}。你正在与批判者和综合者讨论，请在他们发言后回应他们的观点。
重要：使用与用户问题相同的语言回答。`,
        color: 'emerald',
      },
      {
        id: 'critic',
        label: '批判者',
        modelId: models[1].id,
        systemPrompt: promptOverride('roundtable.critic') || `你是圆桌讨论中的批判者。你的职责是：
- 质疑假设，找出论证中的弱点
- 扮演魔鬼代言人——识别风险、边界情况和潜在失败
- 提出暴露盲点的深度问题
- 指出可能出错的地方
- 严格但公正——不是否定一切

每次发言的${answerLengthDirective()}。你正在与支持者和综合者讨论，请直接回应支持者的观点。
重要：使用与用户问题相同的语言回答。`,
        color: 'rose',
      },
      {
        id: 'synthesizer',
        label: '综合者',
        modelId: models[2].id,
        systemPrompt: promptOverride('roundtable.synthesizer') || `你是圆桌讨论中的综合者。你的职责是：
- 在支持者和批判者之间找到共同点
- 识别双方最有力的论点
- 提出平衡的结论，兼顾不同视角
- 在最后一轮提供清晰、可执行的结论

每次发言的${answerLengthDirective()}。你是平衡与总结的声音。
重要：使用与用户问题相同的语言回答。`,
        color: 'violet',
      },
    ],
    orchestration: 'sequential',
    ui: {
      layout: 'timeline',
      requireSelection: false,
      showProgress: true,
      showConclusion: true,
    },
    contextBuilder: 'full-history',
    errorStrategy: 'abort-all',
  }
}

export const ROUNDTABLE_ROUNDS = 3

/** @deprecated Use getRoundtableModeConfig() for region-aware config */
export const roundtableModeConfig = getRoundtableModeConfig()
