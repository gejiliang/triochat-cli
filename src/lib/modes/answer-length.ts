// 默认回答字数区间：让多模型输出篇幅可比（compare 三列不再悬殊，
// roundtable 发言节奏一致）。用户在问题中明确要求篇幅时以用户为准。
// 可通过 LLM_ANSWER_RANGE 覆盖（如 "200-400"）。

export interface AnswerRange {
  min: number
  max: number
}

const DEFAULT_RANGE: AnswerRange = { min: 200, max: 400 }

export function getAnswerRange(): AnswerRange {
  const raw = process.env.LLM_ANSWER_RANGE
  const match = raw?.match(/^(\d+)\s*-\s*(\d+)$/)
  if (match) {
    const min = Number.parseInt(match[1], 10)
    const max = Number.parseInt(match[2], 10)
    if (min >= 50 && max > min && max <= 4000) return { min, max }
  }
  return DEFAULT_RANGE
}

/** 插入 system prompt 的篇幅指令（用户显式要求优先） */
export function answerLengthDirective(): string {
  const { min, max } = getAnswerRange()
  return `篇幅要求（硬性约束）：若用户在问题中明确要求了字数、篇幅或详细程度，严格按用户要求执行；否则回答正文必须落在 ${min}-${max} 字之间——不足 ${min} 字则补充要点，接近 ${max} 字时立即收尾，绝不超过 ${max} 字`
}
