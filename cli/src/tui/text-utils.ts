// 动态区文本截尾：流式生成中的内容只显示尾部窗口，保证动态区高度
// 恒定小于终端视口 —— 超高的动态区会让 ink 无法原地擦除重绘，把
// scrollback 推着走（用户向上滚动回看会被不断拉回底部）。
// 完整内容在生成结束后进入 <Static> 历史区，可随时回看。

export interface TailResult {
  text: string
  truncated: boolean
}

/**
 * 取文本尾部：先按字符预算截（防止少量超长行折行后高度爆炸），
 * 再按逻辑行数截。
 */
export function tailForDisplay(text: string, maxLines: number, maxChars: number): TailResult {
  let t = text
  let truncated = false

  if (t.length > maxChars) {
    t = t.slice(-maxChars)
    // 避免行中截断：丢掉可能不完整的首行（若还有后续行）
    const firstNewline = t.indexOf('\n')
    if (firstNewline !== -1 && firstNewline < t.length - 1) {
      t = t.slice(firstNewline + 1)
    }
    truncated = true
  }

  const lines = t.split('\n')
  if (lines.length > maxLines) {
    t = lines.slice(-maxLines).join('\n')
    truncated = true
  }

  return { text: t, truncated }
}

/**
 * 把 items 均衡分成若干行，每行不超过 perRowMax 个
 * （5 项、每行最多 3 → 3+2，而不是尾行孤列的 4+1）。
 * compare 列数超过终端宽度可容纳时换行用。
 */
export function balancedRows<T>(items: T[], perRowMax: number): T[][] {
  if (items.length === 0) return []
  const max = Math.max(1, Math.floor(perRowMax))
  const rowCount = Math.ceil(items.length / max)
  const perRow = Math.ceil(items.length / rowCount)
  const rows: T[][] = []
  for (let i = 0; i < items.length; i += perRow) {
    rows.push(items.slice(i, i + perRow))
  }
  return rows
}
