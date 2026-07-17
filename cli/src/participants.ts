// 参与者组装层：把 ParticipantPicker 选定的 EnvSlot + 可选 Persona 组装为
// 编排层消费的 SpeakerConfig[]（SpeakerConfig 是运行时最终形态，不新增
// 运行时类型）。可以 import 核心层的 mode config 工厂——它们是纯函数，不
// 依赖 env 注入时机，区别于 config.ts/prompts.ts/personas.ts 那类必须在
// env 注入前运行、不得 import 核心业务模块的文件。
import type { ChatMode, SpeakerConfig } from '@/lib/modes/types'
import type { Persona } from '@/lib/personas'
import { getCompareSystemPrompt, getCompareParticipantDirective } from '@/lib/modes/compare/config'
import { getRoundtableModeConfig, getRoundtableParticipantDirective } from '@/lib/modes/roundtable/config'
import { getReviewModeConfig, VERDICT_INSTRUCTION } from '@/lib/modes/review/config'
import { getSoloSystemPrompt, getSoloParticipantDirective } from '@/lib/modes/solo/config'
import { promptOverride } from '@/lib/modes/prompt-overrides'
import { getRegionModels } from '@/lib/region'
import { applyEnvSlots, envSlotLabel, type EnvSlot } from './config'

export interface Participant {
  slot: EnvSlot
  persona?: Persona
}

/** 存储/导出用的参与者摘要：label（含角色时为 "角色名·模型名"）+ 底层模型显示名 + 可选角色名 */
export interface ParticipantRecord {
  label: string
  model: string
  persona?: string
}

/** 依序取的模型槽位 id 与配色（与 region.ts 的 CN/EXTRA 调色板一致） */
const MODEL_IDS = ['model-a', 'model-b', 'model-c', 'model-d', 'model-e', 'model-f']
const COLORS = ['emerald', 'orange', 'blue', 'violet', 'cyan', 'white']

function labelFor(p: Participant): string {
  return p.persona ? `${p.persona.name}·${envSlotLabel(p.slot)}` : envSlotLabel(p.slot)
}

/** 取数组第 i 项，越界时退化取最后一项（防御性兜底，1-6 个参与者恒不越界） */
function positional<T>(list: T[], i: number): T {
  return list[i] ?? list[list.length - 1]
}

function buildCompareSpeakers(participants: Participant[]): SpeakerConfig[] {
  return participants.map((p, i) => ({
    id: `speaker-${i}`,
    label: labelFor(p),
    modelId: MODEL_IDS[i],
    systemPrompt: p.persona
      ? `${p.persona.systemPrompt}\n\n${getCompareParticipantDirective()}`
      : promptOverride('compare') || getCompareSystemPrompt(),
    color: COLORS[i % COLORS.length],
  }))
}

function buildRoundtableSpeakers(participants: Participant[]): SpeakerConfig[] {
  const stanceSpeakers = getRoundtableModeConfig().speakers
  return participants.map((p, i) => ({
    id: `p${i + 1}`,
    label: labelFor(p),
    modelId: MODEL_IDS[i],
    systemPrompt: p.persona
      ? `${p.persona.systemPrompt}\n\n${getRoundtableParticipantDirective()}`
      : positional(stanceSpeakers, i).systemPrompt,
    color: COLORS[i % COLORS.length],
  }))
}

function buildReviewSpeakers(participants: Participant[]): SpeakerConfig[] {
  const coreSpeakers = getReviewModeConfig().speakers
  // 只有 1 个参与者时该参与者兼任生成者与审查者（id 仍为 generator + reviewer，
  // modelId 相同）——保持"1 模型也能跑 review"的不变式（design doc §3.3）。
  // 复制后 effective.length 恒为 2，但底层只有 1 个 env 槽位，故下面 modelId
  // 用 Math.min(i, participants.length - 1) 钳制在实际注入的槽位范围内。
  const effective = participants.length === 1 ? [participants[0], participants[0]] : participants
  return effective.map((p, i) => {
    const isReviewer = i >= 1
    const id = i === 0 ? 'generator' : i === 1 ? 'reviewer' : `reviewer-${i}`
    let systemPrompt: string
    if (p.persona) {
      systemPrompt = isReviewer ? `${p.persona.systemPrompt}\n\n${VERDICT_INSTRUCTION}` : p.persona.systemPrompt
    } else {
      systemPrompt = positional(coreSpeakers, i).systemPrompt
    }
    return {
      id,
      label: labelFor(p),
      // modelId 钳制在实际注入的槽位范围内（见上方注释）；color 仍按 speaker
      // 顺序 i 取色，保证 UI 上生成者/审查者即便共用同一模型也有区分色。
      modelId: MODEL_IDS[Math.min(i, participants.length - 1)],
      systemPrompt,
      color: COLORS[i % COLORS.length],
    }
  })
}

function buildSoloSpeakers(participants: Participant[]): SpeakerConfig[] {
  const p = participants[0]
  return [
    {
      id: 'solo',
      label: labelFor(p),
      modelId: MODEL_IDS[0],
      systemPrompt: p.persona
        ? `${p.persona.systemPrompt}\n\n${getSoloParticipantDirective()}`
        : promptOverride('solo') || getSoloSystemPrompt(),
      color: COLORS[0],
    },
  ]
}

/**
 * 组装 speakers：先 applyEnvSlots(slots) 把选中的模型顺序写回 env
 * （LLM_MODEL_A..F，选几个注入几个），再按模式规则依序生成 SpeakerConfig。
 */
export function buildSpeakers(mode: ChatMode, participants: Participant[]): SpeakerConfig[] {
  applyEnvSlots(participants.map(p => p.slot))

  switch (mode) {
    case 'compare':
      return buildCompareSpeakers(participants)
    case 'roundtable':
      return buildRoundtableSpeakers(participants)
    case 'review':
      return buildReviewSpeakers(participants)
    case 'solo':
      return buildSoloSpeakers(participants)
  }
}

/**
 * 从「已选定参与者」推导存储/导出摘要（label 含角色名，供 /load 回放与
 * frontmatter participants 使用）。选择器场景下优先用这个——比从
 * SpeakerConfig 反推更准确（SpeakerConfig 的 label 是拼好的字符串，
 * 角色名已经和模型名合并，无法可靠拆回）。
 */
export function participantsFromSelection(participants: Participant[]): ParticipantRecord[] {
  return participants.map(p => ({
    label: labelFor(p),
    model: envSlotLabel(p.slot),
    ...(p.persona ? { persona: p.persona.name } : {}),
  }))
}

/**
 * 从已生效的 speakers 推导存储/导出摘要（无角色场景，如未经选择器、沿用
 * 默认阵容时）。modelId → 模型显示名走当前 region 配置（env 已注入）。
 */
export function participantsSummary(speakers: SpeakerConfig[]): ParticipantRecord[] {
  const names = Object.fromEntries(getRegionModels().map(m => [m.id, m.label]))
  return speakers.map(s => ({ label: s.label, model: names[s.modelId] || s.modelId }))
}
