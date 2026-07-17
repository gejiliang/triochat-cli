// 新对话的会话级参与者选择器：两步流程（solo/review 有变体）。
// 第一步选模型（compare/roundtable 多选 2-6；review 先单选生成者再多选
// 1-5 个审查者；solo 单选 1 个）；第二步角色分配列表（可整体跳过——
// 未进入过任何行时 Enter = 全部无角色/沿用，一键快速开场保留）。
import { Box, Text, useInput } from 'ink'
import { useState } from 'react'
import TextInput from 'ink-text-input'
import type { ChatMode } from '@/lib/modes/types'
import type { Persona } from '@/lib/personas'
import { envSlotLabel, providerNameFromUrl, type EnvSlot } from '../config'
import { getPersonasDir, listPersonas, personaFromContent, savePersona } from '../personas'
import type { Participant } from '../participants'
import type { CliLabels } from '../i18n'
import { SelectList } from './components/SelectList'

export interface ParticipantPickerProps {
  slots: EnvSlot[]
  mode: ChatMode
  labels: CliLabels
  /** participants 为 null = 沿用当前阵容 */
  onDone: (participants: Participant[] | null) => void
}

type Step =
  | 'select' // compare/roundtable 多选；review 单选生成者；solo 单选模型
  | 'select-reviewers' // review 专属第二段：多选审查者
  | 'roles' // 角色分配列表（通用第二步）
  | 'role-menu' // 单行的角色选单
  | 'new-name' // 新建角色：输入名字
  | 'new-prompt' // 新建角色：输入 prompt

const NEW_PERSONA_VALUE = '__new__'

export function ParticipantPicker({ slots, mode, labels, onDone }: ParticipantPickerProps) {
  const isReview = mode === 'review'
  const isSolo = mode === 'solo'
  const isSingleSelect = isSolo || isReview // review 第一段（生成者）与 solo 都是单选

  const [step, setStep] = useState<Step>('select')
  const [cursor, setCursor] = useState(0)
  /** 多选（compare/roundtable/review 审查者）勾选的槽位下标，数组序即顺序 */
  const [order, setOrder] = useState<number[]>([])
  /** review：已选定的生成者槽位下标 */
  const [generatorIndex, setGeneratorIndex] = useState<number | null>(null)
  /** review：已选定的审查者槽位下标（可与生成者重复） */
  const [reviewerOrder, setReviewerOrder] = useState<number[]>([])

  /** 第二步涉及的槽位顺序（compare/roundtable = order；review = [生成者,...审查者]；solo = [单选] ） */
  const [finalSlots, setFinalSlots] = useState<EnvSlot[]>([])
  const [personas, setPersonas] = useState<(Persona | undefined)[]>([])
  const [rolesCursor, setRolesCursor] = useState(0)
  const [roleMenuIndex, setRoleMenuIndex] = useState(0)
  const [newPersonaName, setNewPersonaName] = useState('')
  const [newPersonaInput, setNewPersonaInput] = useState('')

  const modeHint =
    mode === 'compare'
      ? labels.picker.hintCompare
      : mode === 'roundtable'
        ? labels.picker.hintRoundtable
        : isReview
          ? labels.picker.hintReview
          : labels.picker.hintSolo

  // ─── 第一步：选模型 ───────────────────────────────────────────

  useInput((char, key) => {
    if (step !== 'select') return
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
    if (!isSingleSelect && char === ' ') {
      setOrder(prev => (prev.includes(cursor) ? prev.filter(i => i !== cursor) : [...prev, cursor]))
      return
    }
    if (key.return) {
      if (isReview) {
        setGeneratorIndex(cursor)
        setOrder([])
        setCursor(0)
        setStep('select-reviewers')
        return
      }
      if (isSolo) {
        beginRoles([slots[cursor]])
        return
      }
      // compare / roundtable
      if (order.length === 0) {
        onDone(null)
        return
      }
      beginRoles(order.map(i => slots[i]))
    }
  })

  useInput((char, key) => {
    if (step !== 'select-reviewers') return
    if (key.escape) {
      setStep('select')
      setGeneratorIndex(null)
      setCursor(0)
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
      setReviewerOrder(prev => {
        if (prev.includes(cursor)) return prev.filter(i => i !== cursor)
        if (prev.length >= 5) return prev
        return [...prev, cursor]
      })
      return
    }
    if (key.return) {
      if (reviewerOrder.length === 0) {
        onDone(null)
        return
      }
      beginRoles([slots[generatorIndex!], ...reviewerOrder.map(i => slots[i])])
    }
  })

  function beginRoles(picked: EnvSlot[]): void {
    setFinalSlots(picked)
    setPersonas(picked.map(() => undefined))
    setRolesCursor(picked.length) // 默认停在「[开始]」行，回车即一键开场
    setStep('roles')
  }

  // ─── 第二步：角色分配列表 ─────────────────────────────────────

  useInput((char, key) => {
    if (step !== 'roles') return
    const startRow = finalSlots.length
    if (key.escape) {
      setStep(isReview ? 'select-reviewers' : 'select')
      return
    }
    if (key.upArrow) {
      setRolesCursor(c => Math.max(0, c - 1))
      return
    }
    if (key.downArrow) {
      setRolesCursor(c => Math.min(startRow, c + 1))
      return
    }
    if (key.return) {
      if (rolesCursor === startRow) {
        onDone(finalSlots.map((slot, i) => ({ slot, persona: personas[i] })))
        return
      }
      setRoleMenuIndex(rolesCursor)
      setStep('role-menu')
    }
  })

  // ─── 角色选单 ─────────────────────────────────────────────────

  const roleMenuItems = () => {
    const catalog = listPersonas()
    return [
      { value: '', label: labels.picker.roleNone },
      ...catalog.map(p => ({ value: p.id, label: p.name, hint: p.description })),
      { value: NEW_PERSONA_VALUE, label: labels.picker.addNewPersona },
    ]
  }

  function confirmRole(value: string): void {
    if (value === NEW_PERSONA_VALUE) {
      setNewPersonaName('')
      setStep('new-name')
      return
    }
    const persona = value ? listPersonas().find(p => p.id === value) : undefined
    setPersonas(prev => prev.map((p, i) => (i === roleMenuIndex ? persona : p)))
    setStep('roles')
  }

  // ─── 新建角色 ─────────────────────────────────────────────────

  function submitNewName(value: string): void {
    const name = value.trim()
    if (!name) return
    setNewPersonaName(name)
    setNewPersonaInput('')
    setStep('new-prompt')
  }

  function submitNewPrompt(value: string): void {
    const prompt = value.trim()
    if (!prompt) return
    savePersona(newPersonaName, prompt)
    const persona = personaFromContent(newPersonaName, prompt)
    setPersonas(prev => prev.map((p, i) => (i === roleMenuIndex ? persona : p)))
    setStep('roles')
  }

  useInput((_char, key) => {
    if (step === 'new-name' && key.escape) {
      setStep('role-menu')
      return
    }
    if (step === 'new-prompt' && key.escape) {
      setStep('new-name')
    }
  })

  // ─── 渲染 ─────────────────────────────────────────────────────

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold color="cyan">◆ {labels.picker.title}</Text>
      <Text dimColor>{modeHint}</Text>

      {step === 'select' && (
        <SlotList
          slots={slots}
          cursor={cursor}
          order={isSingleSelect ? [] : order}
          singleSelect={isSingleSelect}
          title={isReview ? labels.picker.stepGenerator : isSolo ? labels.picker.stepSolo : undefined}
        />
      )}
      {step === 'select-reviewers' && (
        <SlotList
          slots={slots}
          cursor={cursor}
          order={reviewerOrder}
          singleSelect={false}
          title={labels.picker.stepReviewers}
        />
      )}
      {step === 'roles' && (
        <RolesList
          slots={finalSlots}
          personas={personas}
          cursor={rolesCursor}
          startLabel={labels.picker.startLabel}
          roleNone={labels.picker.roleNone}
        />
      )}
      {step === 'role-menu' && (
        <Box flexDirection="column" marginTop={1}>
          <Text>{labels.picker.roleMenuTitle(envSlotLabel(finalSlots[roleMenuIndex]))}</Text>
          <SelectList
            items={roleMenuItems()}
            filterable
            initialSelected={personas[roleMenuIndex] ? [personas[roleMenuIndex]!.id] : ['']}
            onConfirm={([value]) => confirmRole(value)}
            onCancel={() => setStep('roles')}
            hintText={labels.picker.footerRoleMenu}
          />
        </Box>
      )}
      {step === 'new-name' && (
        <Box flexDirection="column" marginTop={1}>
          <Text>{labels.picker.newPersonaNamePrompt}</Text>
          <Box>
            <Text color="cyan">{'❯ '}</Text>
            <TextInput value={newPersonaName} onChange={setNewPersonaName} onSubmit={submitNewName} />
          </Box>
        </Box>
      )}
      {step === 'new-prompt' && (
        <Box flexDirection="column" marginTop={1}>
          <Text>{labels.picker.newPersonaPromptPrompt}</Text>
          <Box>
            <Text color="cyan">{'❯ '}</Text>
            <TextInput value={newPersonaInput} onChange={setNewPersonaInput} onSubmit={submitNewPrompt} />
          </Box>
          <Text dimColor>{labels.picker.newPersonaFileHint(`${getPersonasDir()}/${newPersonaName}.md`)}</Text>
        </Box>
      )}

      <Box marginTop={1}>
        <Text dimColor>{footerFor(step, isSingleSelect, labels, order.length)}</Text>
      </Box>
    </Box>
  )
}

/** role-menu/new-name/new-prompt 步骤各自渲染独立提示（SelectList 自带 hintText，
 * 文本录入步骤不需要额外 footer），此处只覆盖两步流程的选模型/角色列表步骤。
 * orderCount：compare/roundtable 多选阶段已勾选的数量，<2 时追加提示但不硬拦
 * （design doc §4：compare/roundtable 均为 2-6 个，1 个仍可继续）。 */
function footerFor(step: Step, isSingleSelect: boolean, labels: CliLabels, orderCount: number): string {
  switch (step) {
    case 'select':
      if (isSingleSelect) return labels.picker.footerSelectSingle
      return orderCount === 1
        ? `${labels.picker.footerSelect} ${labels.picker.footerSelectBelowMin}`
        : labels.picker.footerSelect
    case 'select-reviewers':
      return labels.picker.footerSelectReviewers
    case 'roles':
      return labels.picker.footerRoles
    case 'role-menu':
      return labels.picker.footerRoleMenu
    default:
      return labels.wizard.escBack
  }
}

// ─── 子组件 ─────────────────────────────────────────────────────

function SlotList({
  slots,
  cursor,
  order,
  singleSelect,
  title,
}: {
  slots: EnvSlot[]
  cursor: number
  order: number[]
  singleSelect: boolean
  title?: string
}) {
  return (
    <Box flexDirection="column" marginTop={1}>
      {title ? <Text bold>{title}</Text> : null}
      {slots.map((slot, index) => {
        const isCursor = index === cursor
        const pickedAt = order.indexOf(index)
        const host = slot.baseUrl ? providerNameFromUrl(slot.baseUrl) : ''
        return (
          <Box key={`${slot.model}-${index}`}>
            <Text color={isCursor ? 'cyan' : undefined} bold={isCursor}>
              {isCursor ? '❯ ' : '  '}
              {singleSelect ? '' : pickedAt >= 0 ? `[${pickedAt + 1}] ◉ ` : '    ○ '}
              {envSlotLabel(slot)}
            </Text>
            {host ? <Text dimColor>{`  ${host}`}</Text> : null}
          </Box>
        )
      })}
    </Box>
  )
}

function RolesList({
  slots,
  personas,
  cursor,
  startLabel,
  roleNone,
}: {
  slots: EnvSlot[]
  personas: (Persona | undefined)[]
  cursor: number
  startLabel: string
  roleNone: string
}) {
  return (
    <Box flexDirection="column" marginTop={1}>
      {slots.map((slot, index) => {
        const isCursor = index === cursor
        const persona = personas[index]
        return (
          <Box key={`${slot.model}-${index}`}>
            <Text color={isCursor ? 'cyan' : undefined} bold={isCursor}>
              {isCursor ? '❯ ' : '  '}
              {`[${index + 1}] ${envSlotLabel(slot)} → `}
            </Text>
            <Text color={persona ? 'green' : undefined}>{persona ? persona.name : roleNone}</Text>
          </Box>
        )
      })}
      <Box>
        <Text color={cursor === slots.length ? 'cyan' : undefined} bold={cursor === slots.length}>
          {cursor === slots.length ? '❯ ' : '  '}
          {startLabel}
        </Text>
      </Box>
    </Box>
  )
}
