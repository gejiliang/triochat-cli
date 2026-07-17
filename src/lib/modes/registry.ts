import { ChatMode, ModeConfig, Orchestrator } from './types'
import { getCompareModeConfig } from './compare/config'
import { compareOrchestrator } from './compare/orchestrator'
import { getRoundtableModeConfig } from './roundtable/config'
import { roundtableOrchestrator } from './roundtable/orchestrator'
import { getReviewModeConfig } from './review/config'
import { reviewOrchestrator } from './review/orchestrator'
import { getSoloModeConfig } from './solo/config'
import { soloOrchestrator } from './solo/orchestrator'

const MODE_CONFIG_FACTORIES: Record<ChatMode, () => ModeConfig> = {
  compare: getCompareModeConfig,
  roundtable: getRoundtableModeConfig,
  review: getReviewModeConfig,
  solo: getSoloModeConfig,
}

const ORCHESTRATORS: Partial<Record<ChatMode, Orchestrator>> = {
  compare: compareOrchestrator,
  roundtable: roundtableOrchestrator,
  review: reviewOrchestrator,
  solo: soloOrchestrator,
}

export function getModeConfig(mode: ChatMode): ModeConfig {
  const factory = MODE_CONFIG_FACTORIES[mode]
  if (!factory) throw new Error(`Unknown mode: ${mode}`)
  return factory()
}

export function getOrchestrator(mode: ChatMode): Orchestrator | null {
  return ORCHESTRATORS[mode] || null
}

export function getAllModes(): ModeConfig[] {
  return ALL_MODES.map(mode => getModeConfig(mode))
}

// web 目前只接入这三种模式的 UI；solo 是 CLI 独有的单聊模式，不放进
// ALL_MODES（避免 web 侧模式选择器/路由等消费方意外出现 solo 选项）。
export const ALL_MODES: ChatMode[] = ['compare', 'roundtable', 'review']

/** CLI 侧可用的全部模式（web 三个 + CLI 独有的 solo），供 CLI 的 /mode 校验等使用 */
export const CLI_MODES: ChatMode[] = [...ALL_MODES, 'solo']
