import { useMemo, useState } from 'react'
import { Box, Text, useInput } from 'ink'

export interface SelectItem {
  value: string
  label: string
  hint?: string
}

export interface SelectListProps {
  items: SelectItem[]
  /** 多选（空格勾选，回车确认）；默认单选（回车即选） */
  multi?: boolean
  /** 多选上限 */
  max?: number
  /** 顶部输入过滤 */
  filterable?: boolean
  /** 预选值（多选时预勾选，单选时定位光标） */
  initialSelected?: string[]
  onConfirm: (values: string[]) => void
  onCancel?: () => void
  /** 视口高度（行数） */
  viewport?: number
  /** 底部快捷键提示（i18n 由调用方提供） */
  hintText?: string
}

/**
 * 通用列表选择器：↑↓ 移动、空格勾选（multi）、回车确认、Esc 取消、
 * 直接输入字符过滤（filterable）。
 */
export function SelectList({
  items,
  multi = false,
  max,
  filterable = false,
  initialSelected = [],
  onConfirm,
  onCancel,
  viewport = 8,
  hintText,
}: SelectListProps) {
  const [filter, setFilter] = useState('')
  const [cursor, setCursor] = useState(() => {
    const index = items.findIndex(item => initialSelected.includes(item.value))
    return index >= 0 ? index : 0
  })
  const [selected, setSelected] = useState<Set<string>>(() => new Set(multi ? initialSelected : []))

  const filtered = useMemo(() => {
    if (!filter) return items
    const q = filter.toLowerCase()
    return items.filter(item => item.label.toLowerCase().includes(q) || item.value.toLowerCase().includes(q))
  }, [items, filter])

  const clampedCursor = Math.min(cursor, Math.max(0, filtered.length - 1))

  useInput((char, key) => {
    if (key.escape) {
      onCancel?.()
      return
    }
    if (key.upArrow) {
      setCursor(c => Math.max(0, Math.min(c, filtered.length - 1) - 1))
      return
    }
    if (key.downArrow) {
      setCursor(c => Math.min(filtered.length - 1, c + 1))
      return
    }
    if (key.return) {
      if (multi) {
        // 多选下未勾选任何项时，回车 = 选中当前光标项
        const values = selected.size > 0 ? [...selected] : filtered[clampedCursor] ? [filtered[clampedCursor].value] : []
        if (values.length > 0) onConfirm(values)
      } else if (filtered[clampedCursor]) {
        onConfirm([filtered[clampedCursor].value])
      }
      return
    }
    if (multi && char === ' ') {
      const item = filtered[clampedCursor]
      if (!item) return
      setSelected(prev => {
        const next = new Set(prev)
        if (next.has(item.value)) next.delete(item.value)
        else if (!max || next.size < max) next.add(item.value)
        return next
      })
      return
    }
    if (filterable) {
      if (key.backspace || key.delete) {
        setFilter(f => f.slice(0, -1))
        setCursor(0)
        return
      }
      if (char && !key.ctrl && !key.meta && char !== ' ') {
        setFilter(f => f + char)
        setCursor(0)
      }
    }
  })

  // 视口滚动：保证光标行可见
  const start = Math.max(0, Math.min(clampedCursor - Math.floor(viewport / 2), filtered.length - viewport))
  const visible = filtered.slice(start, start + viewport)

  return (
    <Box flexDirection="column">
      {filterable ? (
        <Box>
          <Text dimColor>⌕ </Text>
          <Text>{filter}</Text>
          <Text inverse> </Text>
        </Box>
      ) : null}
      {visible.map((item, i) => {
        const index = start + i
        const isCursor = index === clampedCursor
        const isChecked = selected.has(item.value)
        return (
          <Box key={item.value}>
            <Text color={isCursor ? 'cyan' : undefined} bold={isCursor}>
              {isCursor ? '❯ ' : '  '}
              {multi ? (isChecked ? '◉ ' : '○ ') : ''}
              {item.label}
            </Text>
            {item.hint ? <Text dimColor>{`  ${item.hint}`}</Text> : null}
          </Box>
        )
      })}
      <Box>
        <Text dimColor>
          {filtered.length > viewport ? `${clampedCursor + 1}/${filtered.length}  ` : ''}
          {multi ? `${selected.size}${max ? `/${max}` : ''} ◉  ` : ''}
          {hintText || '↑↓ · Enter'}
        </Text>
      </Box>
    </Box>
  )
}
