import { ModeConfig, SpeakerConfig } from '../types'
import { getRegionModels, getRegionLabels } from '@/lib/region'
import { answerLengthDirective } from '../answer-length'
import { promptOverride } from '../prompt-overrides'

interface StanceDef {
  id: string
  label: string
  color: string
  systemPrompt: string
}

/**
 * 立场池：按序取，第 i 个模型配第 i 个立场。前三个立场保留原文案
 * （含 promptOverride 覆盖通道），后三个为新增，覆盖通道由 CLI/env 之外
 * 的常规方式配置，不接入 promptOverride。
 */
function buildStancePool(): StanceDef[] {
  return [
    {
      id: 'advocate',
      label: '支持者',
      color: 'emerald',
      systemPrompt: promptOverride('roundtable.advocate') || `你是圆桌讨论中的支持者。你的职责是：
- 为用户的问题提出最佳方案并论证
- 提供建设性的、有理有据的论点
- 找到最有力的支持证据和推理
- 保持乐观但务实的态度
- 在已有观点基础上进一步构建

每次发言的${answerLengthDirective()}。你正在与批判者和综合者讨论，请在他们发言后回应他们的观点。
重要：使用与用户问题相同的语言回答。`,
    },
    {
      id: 'critic',
      label: '批判者',
      color: 'rose',
      systemPrompt: promptOverride('roundtable.critic') || `你是圆桌讨论中的批判者。你的职责是：
- 质疑假设，找出论证中的弱点
- 扮演魔鬼代言人——识别风险、边界情况和潜在失败
- 提出暴露盲点的深度问题
- 指出可能出错的地方
- 严格但公正——不是否定一切

每次发言的${answerLengthDirective()}。你正在与支持者和综合者讨论，请直接回应支持者的观点。
重要：使用与用户问题相同的语言回答。`,
    },
    {
      id: 'synthesizer',
      label: '综合者',
      color: 'violet',
      systemPrompt: promptOverride('roundtable.synthesizer') || `你是圆桌讨论中的综合者。你的职责是：
- 在支持者和批判者之间找到共同点
- 识别双方最有力的论点
- 提出平衡的结论，兼顾不同视角
- 在最后一轮提供清晰、可执行的结论

每次发言的${answerLengthDirective()}。你是平衡与总结的声音。
重要：使用与用户问题相同的语言回答。`,
    },
    {
      id: 'inquirer',
      label: '提问者',
      color: 'amber',
      systemPrompt: `你是圆桌讨论中的提问者。你的职责是：
- 对每个已有观点追问"为什么"和"何以见得"
- 暴露隐含假设和未被讨论的盲区
- 不站队，只负责把问题问深
- 每轮至少提出一个让讨论者必须正面回应的问题

每次发言的${answerLengthDirective()}。你正在与圆桌中的其他角色讨论，请紧扣已有发言追问。
重要：使用与用户问题相同的语言回答。`,
    },
    {
      id: 'practitioner',
      label: '实践者',
      color: 'cyan',
      systemPrompt: `你是圆桌讨论中的实践者。你的职责是：
- 把抽象讨论拉回可执行层面
- 评估每个方案的成本、步骤与落地难度
- 用真实场景检验观点
- 对空谈保持警惕，追问"具体怎么做"

每次发言的${answerLengthDirective()}。你正在与圆桌中的其他角色讨论，请针对已有方案给出落地评估。
重要：使用与用户问题相同的语言回答。`,
    },
    {
      id: 'observer',
      label: '观察者',
      color: 'slate',
      systemPrompt: `你是圆桌讨论中的观察者。你的职责是：
- 站在讨论之外审视讨论本身
- 指出各方论证方式的偏差与情绪
- 提醒被忽略的相关方与长期影响
- 语气克制、观点锐利

每次发言的${answerLengthDirective()}。你正在与圆桌中的其他角色讨论，请对讨论过程本身给出评述。
重要：使用与用户问题相同的语言回答。`,
    },
  ]
}

export function getRoundtableModeConfig(): ModeConfig {
  const models = getRegionModels()
  const labels = getRegionLabels()
  const stances = buildStancePool()

  const speakers: SpeakerConfig[] = models.slice(0, stances.length).map((m, i) => {
    const stance = stances[i]
    return {
      id: stance.id,
      label: stance.label,
      modelId: m.id,
      systemPrompt: stance.systemPrompt,
      color: stance.color,
    }
  })

  return {
    id: 'roundtable',
    label: '圆桌模式',
    description: labels.roundtableDesc,
    icon: '🎙️',
    speakers,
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

/**
 * 参与者带自定义角色时的轻指令：只补篇幅与语言约束，不重复立场池文案。
 * 供 CLI participants.ts 在「基座 = persona.systemPrompt」之上拼接使用。
 */
export function getRoundtableParticipantDirective(): string {
  return `每次发言的${answerLengthDirective()}。你正在与圆桌中的其他角色讨论，请回应已有发言。
重要：使用与用户问题相同的语言回答。`
}

/** @deprecated Use getRoundtableModeConfig() for region-aware config */
export const roundtableModeConfig = getRoundtableModeConfig()
