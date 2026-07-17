import { ChatMode, ModeConfig, Orchestrator } from './types'
import { getCompareModeConfig } from './compare/config'
import { compareOrchestrator } from './compare/orchestrator'
import { getRoundtableModeConfig } from './roundtable/config'
import { roundtableOrchestrator } from './roundtable/orchestrator'
import { getReviewModeConfig } from './review/config'
import { reviewOrchestrator } from './review/orchestrator'

const MODE_CONFIG_FACTORIES: Record<ChatMode, () => ModeConfig> = {
  compare: getCompareModeConfig,
  roundtable: getRoundtableModeConfig,
  review: getReviewModeConfig,
}

const ORCHESTRATORS: Partial<Record<ChatMode, Orchestrator>> = {
  compare: compareOrchestrator,
  roundtable: roundtableOrchestrator,
  review: reviewOrchestrator,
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

export const ALL_MODES: ChatMode[] = ['compare', 'roundtable', 'review']
