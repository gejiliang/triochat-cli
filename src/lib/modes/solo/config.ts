import { ModeConfig } from '../types'
import { getRegionModels } from '@/lib/region'
import { answerLengthDirective } from '../answer-length'
import { promptOverride } from '../prompt-overrides'

// solo 是 CLI 独有的单聊模式（web 未接入，ALL_MODES 不含它，见 registry.ts）。
// 只用第一个可用模型作为唯一 speaker；角色（persona）由 CLI 层的
// buildSpeakers 在此基础上改写 label/systemPrompt，本文件只提供默认基座。
export function getSoloSystemPrompt(): string {
  return `你是一位简洁可靠的助手，直接回答用户的问题，不绕弯子、不说套话、不做多余的自我介绍。

${answerLengthDirective()}

使用与用户相同的语言回答。`
}

/**
 * 参与者带自定义角色时的轻指令：只补篇幅与语言约束。供 CLI participants.ts
 * 在「基座 = persona.systemPrompt」之上拼接使用。
 */
export function getSoloParticipantDirective(): string {
  return `${answerLengthDirective()}\n\n使用与用户相同的语言回答。`
}

export function getSoloModeConfig(): ModeConfig {
  const models = getRegionModels()
  const model = models[0]
  const systemPrompt = promptOverride('solo') || getSoloSystemPrompt()

  return {
    id: 'solo',
    label: '单聊模式',
    description: '与单个模型/角色进行一对一对话',
    icon: '💬',
    speakers: [
      {
        id: 'solo',
        label: model.label,
        modelId: model.id,
        systemPrompt,
        color: model.color,
      },
    ],
    orchestration: 'sequential',
    ui: {
      layout: 'timeline',
      requireSelection: false,
      showProgress: false,
      showConclusion: false,
    },
    contextBuilder: 'full-history',
    errorStrategy: 'abort-all',
  }
}

/** @deprecated Use getSoloModeConfig() for region-aware config */
export const soloModeConfig = getSoloModeConfig()
