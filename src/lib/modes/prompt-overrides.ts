// 角色 system prompt 的 env 覆盖通道（LLM_PROMPT_*）。
// CLI 启动时把 ~/.triochat/prompts/<key>.md 的内容注入这些 env；
// web/自托管部署可直接设置 env。自定义 prompt 整体替换默认值
//（包括默认里的篇幅指令），内容由使用者自行负责。
// 注意：roundtable 的互相引用协议在 orchestrator 层追加，不受此覆盖影响。

export const PROMPT_OVERRIDE_KEYS = [
  'compare',
  'roundtable.advocate',
  'roundtable.critic',
  'roundtable.synthesizer',
  'review.generator',
  'review.reviewer',
  'solo',
] as const

export type PromptOverrideKey = (typeof PROMPT_OVERRIDE_KEYS)[number]

/** key → env 名：roundtable.advocate → LLM_PROMPT_ROUNDTABLE_ADVOCATE */
export function promptOverrideEnv(key: PromptOverrideKey): string {
  return `LLM_PROMPT_${key.toUpperCase().replace(/\./g, '_')}`
}

/** 该角色的自定义 prompt（去除首尾空白）；未设置或为空时返回 undefined */
export function promptOverride(key: PromptOverrideKey): string | undefined {
  const value = process.env[promptOverrideEnv(key)]?.trim()
  return value ? value : undefined
}
