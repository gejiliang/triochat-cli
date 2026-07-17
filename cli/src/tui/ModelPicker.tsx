// 新对话的会话级模型选择器：从当前 env 槽位里按顺序勾选本场阵容
//（勾选顺序 = compare 列顺序 / roundtable 三角色 / review 两角色）。
// 未勾选直接 Enter 或 Esc = 沿用当前，不打断快速开场。
import { Box, Text, useInput } from 'ink'
import { useState } from 'react'
import type { ChatMode } from '@/lib/modes/types'
import { envSlotLabel, providerNameFromUrl, type EnvSlot } from '../config'
import type { CliLabels } from '../i18n'

export interface ModelPickerProps {
  slots: EnvSlot[]
  mode: ChatMode
  labels: CliLabels
  /** selection 为 null = 沿用当前阵容 */
  onDone: (selection: EnvSlot[] | null) => void
}

export function ModelPicker({ slots, mode, labels, onDone }: ModelPickerProps) {
  const [cursor, setCursor] = useState(0)
  /** 勾选的槽位下标，数组序即角色/列顺序 */
  const [order, setOrder] = useState<number[]>([])

  useInput((char, key) => {
    if (key.escape) {
      onDone(null)
      return
    }
    if (key.upArrow) {
      setCursor(c => Math.max(0, c - 1))
      return
    }
    if (key.downArrow) {
      setCursor(c => Math.min(slots.length - 1, c + 1))
      return
    }
    if (char === ' ') {
      setOrder(prev =>
        prev.includes(cursor) ? prev.filter(i => i !== cursor) : [...prev, cursor],
      )
      return
    }
    if (key.return) {
      onDone(order.length > 0 ? order.map(i => slots[i]) : null)
    }
  })

  const modeHint =
    mode === 'compare'
      ? labels.picker.hintCompare
      : mode === 'roundtable'
        ? labels.picker.hintRoundtable
        : labels.picker.hintReview

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color="cyan">◆ {labels.picker.title}</Text>
      <Text dimColor>{modeHint}</Text>
      <Box flexDirection="column" marginTop={1}>
        {slots.map((slot, index) => {
          const isCursor = index === cursor
          const pickedAt = order.indexOf(index)
          const host = slot.baseUrl ? providerNameFromUrl(slot.baseUrl) : ''
          return (
            <Box key={`${slot.model}-${index}`}>
              <Text color={isCursor ? 'cyan' : undefined} bold={isCursor}>
                {isCursor ? '❯ ' : '  '}
                {pickedAt >= 0 ? `[${pickedAt + 1}] ◉ ` : '    ○ '}
                {envSlotLabel(slot)}
              </Text>
              {host ? <Text dimColor>{`  ${host}`}</Text> : null}
            </Box>
          )
        })}
      </Box>
      <Box marginTop={1}>
        <Text dimColor>{labels.picker.footer}</Text>
      </Box>
    </Box>
  )
}
