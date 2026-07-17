import { useEffect, useMemo, useReducer, useState } from 'react'
import { Box, Static, Text, useApp, useInput, useStdout } from 'ink'
import TextInput from 'ink-text-input'
import type { ChatMode } from '@/lib/modes/types'
import { loadConfig, readEnvSlots, type CliConfig } from '../config'
import { formatBlockStats } from '../i18n'
import { listSessions } from '../storage'
import { CommandMenu } from './CommandMenu'
import { getSuggestions } from './command-menu'
import { ParticipantPicker } from './ParticipantPicker'
import { SetupWizard } from './SetupWizard'
import { WelcomeScreen } from './WelcomeScreen'
import { balancedRows, sliceWindow, tailForDisplay } from './text-utils'
import {
  TuiController,
  type CompareBrowseState,
  type CompareColumn,
  type HistoryItem,
  type LiveState,
} from './controller'

export interface AppProps {
  config: CliConfig
  mode: ChatMode
  rounds: number
  noSave: boolean
}

export function App({ config, mode, rounds, noSave }: AppProps) {
  const { exit } = useApp()
  const [controller] = useState(
    () => new TuiController({ config, mode, rounds, noSave, onExit: () => exit() })
  )
  const [, forceRender] = useReducer((n: number) => n + 1, 0)
  const [input, setInput] = useState('')
  const [exitArmed, setExitArmed] = useState(false)
  const { stdout } = useStdout()
  // 放大视图帧高 = 终端行数 - 预留（列头+边框+外边距+输入框+状态栏），
  // 必须 < 终端 rows，否则 ink 无法原地重绘（同 WelcomeScreen 的约束）
  const zoomViewLines = Math.max(4, (stdout?.rows || 24) - ZOOM_RESERVED_ROWS)

  useEffect(() => controller.subscribe(forceRender), [controller])

  // 生成中每秒递增已耗时秒数（提交时归零）。交互提示（选择/引导）期间
  // 停止计时重绘，让终端输出完全静止，用户可自由滚动回看。
  const timing = controller.generating && !controller.prompt
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  useEffect(() => {
    if (!timing) return
    const timer = setInterval(() => setElapsedSeconds(s => s + 1), 1000)
    return () => clearInterval(timer)
  }, [timing])

  const inWizard = controller.wizardRequest !== null
  const inPicker = controller.modelPickerRequest
  const busy = controller.generating && !controller.prompt

  // `/` 命令菜单
  const [menuIndex, setMenuIndex] = useState(0)
  const menuActive = !inWizard && !inPicker && !busy && !controller.prompt && input.startsWith('/')
  const suggestions = useMemo(() => {
    if (!menuActive) return []
    return getSuggestions(input, {
      sessions: listSessions().map((s, i) => ({ index: i + 1, title: s.meta.title, mode: s.meta.mode })),
      descriptions: controller.labels.commandDescs,
    })
  }, [menuActive, input, controller.labels])
  const menuOpen = menuActive && suggestions.length > 0
  const clampedMenuIndex = Math.min(menuIndex, Math.max(0, suggestions.length - 1))

  useInput((char, key) => {
    if (key.ctrl && char === 'c') {
      if (controller.interrupt()) return
      if (exitArmed) {
        exit()
        return
      }
      setExitArmed(true)
      return
    }

    // compare 浏览态键位（§6）：Tab 切 focus / Space 放大还原 / ↑↓+PgUp+PgDn
    // 滚动 focus 列 / Esc（仅放大态）还原并排。这里截获后 return，不进入
    // 下面的菜单/Esc-中断分支，也不会被底部 TextInput 的 useInput 重复处理
    // （ink-text-input 自身已忽略 tab/上下箭头；空格由 handleInputChange 兜底过滤）。
    const browse = controller.compareBrowse
    if (browse && !inWizard && !inPicker) {
      if (key.tab) {
        controller.cycleCompareFocus(key.shift ? -1 : 1)
        return
      }
      if (char === ' ') {
        controller.toggleCompareZoom()
        return
      }
      if (key.upArrow || key.downArrow) {
        controller.scrollCompareFocus(key.upArrow ? -1 : 1)
        return
      }
      if (key.pageUp || key.pageDown) {
        const step = browse.zoomed ? Math.max(1, zoomViewLines - 1) : COLUMN_VIEW_LINES - 1
        controller.scrollCompareFocus(key.pageUp ? -step : step)
        return
      }
      if (key.escape && browse.zoomed) {
        controller.restoreCompareLayout()
        return
      }
    }

    if (menuOpen) {
      if (key.upArrow) {
        setMenuIndex(i => Math.max(0, Math.min(i, suggestions.length - 1) - 1))
        return
      }
      if (key.downArrow) {
        setMenuIndex(i => Math.min(suggestions.length - 1, i + 1))
        return
      }
      if (key.tab) {
        setInput(suggestions[clampedMenuIndex].insert)
        setMenuIndex(0)
        return
      }
      if (key.escape) {
        setInput('')
        setMenuIndex(0)
        return
      }
    }
    if (key.escape && !inWizard && !inPicker) {
      controller.interrupt()
      return
    }
    if (exitArmed) setExitArmed(false)
  })

  const handleSubmit = (value: string) => {
    setElapsedSeconds(0)
    if (menuOpen) {
      const suggestion = suggestions[clampedMenuIndex]
      setMenuIndex(0)
      if (suggestion.executes) {
        setInput('')
        void controller.submit(suggestion.insert)
      } else {
        // 带参命令：补全并展开参数菜单，不执行
        setInput(suggestion.insert)
      }
      return
    }
    setInput('')
    void controller.submit(value)
  }

  const handleInputChange = (value: string) => {
    // 浏览态下 Space 是「放大/还原」快捷键：ink 对同一次按键事件会把它
    // 同时派发给这里和 TextInput 自己的 useInput（没有事件截获机制），
    // TextInput 会把空格当成普通字符插入 value —— 立即滤掉即可让浏览
    // 态下的数字选择框保持干净，等价于「没有进入底部输入框」。
    const next = controller.compareBrowse ? value.replace(/ /g, '') : value
    setInput(next)
    setMenuIndex(0)
  }

  return (
    <Box flexDirection="column">
      <Static items={controller.history}>
        {(item, index) =>
          item.type === 'welcome' ? (
            <WelcomeScreen key={index} labels={controller.labels} mode={item.mode} />
          ) : (
            <HistoryBlock key={index} item={item} />
          )
        }
      </Static>

      {inWizard ? (
        <SetupWizard
          existing={loadConfig()}
          modelsOnly={controller.wizardRequest === 'model'}
          onDone={c => controller.completeWizard(c)}
          onCancel={() => controller.cancelWizard()}
        />
      ) : null}

      {inPicker ? (
        <ParticipantPicker
          slots={readEnvSlots()}
          mode={controller.mode}
          labels={controller.labels}
          onDone={participants => controller.completeModelPicker(participants)}
        />
      ) : null}

      {controller.compareBrowse ? (
        <CompareBrowseView browse={controller.compareBrowse} zoomViewLines={zoomViewLines} />
      ) : (
        <LiveView live={controller.live} />
      )}

      {!inWizard && !inPicker && (
        <>
          <Box borderStyle="round" borderColor={controller.prompt ? 'yellow' : 'gray'} paddingX={1}>
            {busy ? (
              <Text dimColor>
                ◐ {controller.labels.generatingHint}
                {elapsedSeconds > 0 ? `  ${elapsedSeconds}s` : ''}
              </Text>
            ) : (
              <>
                <Text color={controller.prompt ? 'yellow' : 'cyan'}>
                  {controller.prompt ? '? ' : `[${controller.mode}] `}
                </Text>
                <TextInput
                  value={input}
                  onChange={handleInputChange}
                  onSubmit={handleSubmit}
                  placeholder={controller.prompt?.question || controller.labels.inputPlaceholder}
                />
              </>
            )}
          </Box>
          {menuOpen ? (
            <CommandMenu suggestions={suggestions} selectedIndex={clampedMenuIndex} />
          ) : (
            <Box paddingX={1}>
              {/* 单行截断：状态栏折行会让动态帧超过视口高度，破坏原地重绘 */}
              <Text dimColor wrap="truncate-end">
                {exitArmed
                  ? controller.labels.exitHint
                  : controller.compareBrowse
                    ? controller.labels.compareBrowseHint
                    : [
                        controller.modelSummary(),
                        ...(controller.sessionUsage.prompt + controller.sessionUsage.completion > 0
                          ? [controller.labels.sessionTotal(
                              controller.sessionUsage.prompt + controller.sessionUsage.completion,
                            )]
                          : []),
                        controller.labels.statusHint,
                      ].join('  ·  ')}
              </Text>
            </Box>
          )}
        </>
      )}
    </Box>
  )
}

// ─── 历史区块 ───────────────────────────────────────────────────

function HistoryBlock({ item }: { item: HistoryItem }) {
  switch (item.type) {
    case 'welcome':
      return null // 在 Static 渲染处由 WelcomeScreen 处理
    case 'banner':
      return (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold color="cyan">◆ {item.title}</Text>
          <Text dimColor>{item.subtitle}</Text>
        </Box>
      )
    case 'user':
      return (
        <Box marginTop={1}>
          <Text bold color="white">{'❯ '}</Text>
          <Text bold>{item.text}</Text>
        </Box>
      )
    case 'round-marker':
      return (
        <Box marginTop={1}>
          <Text dimColor>{item.text}</Text>
        </Box>
      )
    case 'speaker':
      return (
        <Box flexDirection="column" marginTop={1}>
          <Text bold color={item.block.color}>
            ◆ {item.block.label}
            {item.block.model ? <Text dimColor>{`  ${item.block.model}`}</Text> : null}
            {item.block.stats ? <Text dimColor>{` ·${formatBlockStats(item.block.stats)}`}</Text> : null}
          </Text>
          <Text wrap="wrap">{item.block.text}</Text>
        </Box>
      )
    case 'conclusion':
      return (
        <Box flexDirection="column" marginTop={1} borderStyle="round" borderColor="cyan" paddingX={1}>
          <Text bold color="cyan">
            {item.label}
            {item.stats ? <Text dimColor>{` ·${formatBlockStats(item.stats)}`}</Text> : null}
          </Text>
          <Text wrap="wrap">{item.text}</Text>
        </Box>
      )
    case 'compare-turn':
      return <CompareColumns columns={item.columns} selectedIndex={item.selectedIndex} />
    case 'error':
      return (
        <Box marginTop={1}>
          <Text color="red">✖ {item.label}: {item.message}</Text>
        </Box>
      )
    case 'system':
      return (
        <Box marginTop={1}>
          <Text color={item.tone === 'error' ? 'red' : item.tone === 'warn' ? 'yellow' : undefined} dimColor={item.tone === 'info'} wrap="wrap">
            {item.text}
          </Text>
        </Box>
      )
  }
}

// ─── 动态区 ─────────────────────────────────────────────────────
// 流式内容只显示尾部窗口，保证动态区高度小于终端视口（超高动态区会把
// scrollback 推着走，用户向上滚动回看时被不断拉回底部）。完整内容在
// 生成结束后进入历史区。

const LIVE_TAIL_LINES = 8
const LIVE_TAIL_CHARS = 600
const LIVE_COLUMN_TAIL_LINES = 6
const LIVE_COLUMN_TAIL_CHARS = 180

function LiveView({ live }: { live: LiveState }) {
  if (live.kind === 'compare') {
    return <CompareColumns columns={live.columns} selectedIndex={null} streaming />
  }
  if (live.kind === 'sequential' && live.block) {
    const tail = tailForDisplay(live.block.text, LIVE_TAIL_LINES, LIVE_TAIL_CHARS)
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text bold color={live.block.color}>
          ◆ {live.block.label}
          {live.block.model ? <Text dimColor>{`  ${live.block.model}`}</Text> : null}
          <Text dimColor> …</Text>
        </Text>
        <Text wrap="wrap">
          {tail.truncated ? <Text dimColor>… </Text> : null}
          {tail.text}
        </Text>
      </Box>
    )
  }
  return null
}

function ColumnTail({ text, lines, chars }: { text: string; lines: number; chars: number }) {
  const tail = tailForDisplay(text, lines, chars)
  return (
    <Text wrap="wrap">
      {tail.truncated ? <Text dimColor>… </Text> : null}
      {tail.text || ' '}
    </Text>
  )
}

/** 单列可读的最小宽度；不够放下所有列时换行（行间均衡分配） */
const MIN_COLUMN_WIDTH = 24

function CompareColumns({
  columns,
  selectedIndex,
  streaming = false,
}: {
  columns: CompareColumn[]
  selectedIndex: number | null
  streaming?: boolean
}) {
  // <Static> 容器是 absolute 定位，不继承终端宽度，必须显式指定
  const { stdout } = useStdout()
  const width = Math.max(40, (stdout?.columns || 80) - 1)
  if (columns.length === 0) return null
  const perRowMax = Math.max(1, Math.floor(width / MIN_COLUMN_WIDTH))
  const rows = balancedRows(columns.map((column, index) => ({ column, index })), perRowMax)
  // 多行流式时收紧每列尾巴，保证动态帧总高 < 终端视口（ink 原地重绘约束）
  const tailLines = rows.length > 1 ? 3 : LIVE_COLUMN_TAIL_LINES
  const tailChars = rows.length > 1 ? 100 : LIVE_COLUMN_TAIL_CHARS
  return (
    <Box flexDirection="column" marginTop={1} width={width}>
      {rows.map((row, rowIndex) => (
        <Box key={rowIndex} gap={1}>
          {row.map(({ column, index }) => (
            <Box
              key={column.speakerId}
              flexDirection="column"
              flexBasis={0}
              flexGrow={1}
              borderStyle="round"
              borderColor={selectedIndex === index ? 'green' : column.error ? 'red' : column.color}
              paddingX={1}
            >
              <Text bold color={column.color}>
                [{index + 1}] {column.label}
                {selectedIndex === index ? <Text color="green"> ✓</Text> : null}
                {streaming && !column.done ? <Text dimColor> …</Text> : null}
                {column.done && column.stats ? <Text dimColor>{formatBlockStats(column.stats)}</Text> : null}
              </Text>
              {column.error ? (
                <Text color="red" wrap="wrap">✖ {column.error}</Text>
              ) : streaming ? (
                <ColumnTail text={column.text} lines={tailLines} chars={tailChars} />
              ) : (
                <Text wrap="wrap">{column.text || ' '}</Text>
              )}
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  )
}

// ─── compare 浏览态（§6） ───────────────────────────────────────
// 全部列生成完毕、等待用户选择时：不立即把全文推进 <Static> 历史，
// 而是给一个固定高度（窗口切片，不随内容长度变化）的并排/放大视图，
// 键位在 App 顶层 useInput 截获（见上）。选定后由 controller 整块
// 推入历史，这里的浏览态随之清空。

/** 并排视图每列内容区固定行数（不含边框/列头） */
const COLUMN_VIEW_LINES = 10
/** 放大视图帧高预留：外边距(1)+边框(2)+输入框(3)+状态栏(1)+余量(1) */
const ZOOM_RESERVED_ROWS = 8

function CompareBrowseView({
  browse,
  zoomViewLines,
}: {
  browse: CompareBrowseState
  zoomViewLines: number
}) {
  if (browse.zoomed && browse.focus !== null) {
    return (
      <CompareZoomColumn
        column={browse.columns[browse.focus]}
        offset={browse.offsets[browse.focus] ?? 0}
        viewLines={zoomViewLines}
      />
    )
  }
  // compare 最多 6 列，窄终端下可能排成多行；把放大视图的预算
  // （zoomViewLines）当总高度上限传下去，行数 > 1 时收紧每列行数，
  // 否则「多行 × 固定 10 行」总高度可能超过终端 rows（同一约束见下）
  return <CompareBrowseColumns browse={browse} maxTotalViewLines={zoomViewLines} />
}

function CompareBrowseColumns({
  browse,
  maxTotalViewLines,
}: {
  browse: CompareBrowseState
  maxTotalViewLines: number
}) {
  const { stdout } = useStdout()
  const width = Math.max(40, (stdout?.columns || 80) - 1)
  const { columns, focus, offsets } = browse
  if (columns.length === 0) return null
  const perRowMax = Math.max(1, Math.floor(width / MIN_COLUMN_WIDTH))
  const rows = balancedRows(columns.map((column, index) => ({ column, index })), perRowMax)
  // 单行沿用 §6 规定的固定 10 行；多行按「放大预算 / 行数」收紧，
  // 保证整个网格高度仍 < 终端视口（ink 原地重绘约束）
  const viewLines = rows.length > 1 ? Math.max(3, Math.floor(maxTotalViewLines / rows.length)) : COLUMN_VIEW_LINES
  return (
    <Box flexDirection="column" marginTop={1} width={width}>
      {rows.map((row, rowIndex) => (
        <Box key={rowIndex} gap={1}>
          {row.map(({ column, index }) => {
            const lines = column.text ? column.text.split('\n') : []
            const slice = sliceWindow(lines, offsets[index] ?? 0, viewLines)
            const isFocus = focus === index
            return (
              <Box
                key={column.speakerId}
                flexDirection="column"
                flexBasis={0}
                flexGrow={1}
                height={viewLines + 2}
                overflowY="hidden"
                borderStyle="round"
                borderColor={isFocus ? 'cyan' : column.error ? 'red' : column.color}
                paddingX={1}
              >
                <Text bold color={column.color}>
                  [{index + 1}] {column.label}
                  {slice.total > 0 ? <Text dimColor>{` (${slice.progress})`}</Text> : null}
                  {column.stats ? <Text dimColor>{formatBlockStats(column.stats)}</Text> : null}
                </Text>
                {column.error ? (
                  <Text color="red" wrap="wrap">✖ {column.error}</Text>
                ) : (
                  <Text wrap="wrap">{slice.lines.join('\n') || ' '}</Text>
                )}
              </Box>
            )
          })}
        </Box>
      ))}
    </Box>
  )
}

function CompareZoomColumn({
  column,
  offset,
  viewLines,
}: {
  column: CompareColumn
  offset: number
  viewLines: number
}) {
  const lines = column.text ? column.text.split('\n') : []
  const slice = sliceWindow(lines, offset, viewLines)
  return (
    <Box
      flexDirection="column"
      marginTop={1}
      height={viewLines + 2}
      overflowY="hidden"
      borderStyle="round"
      borderColor={column.error ? 'red' : column.color}
      paddingX={1}
    >
      <Text bold color={column.color}>
        {column.label}
        {slice.total > 0 ? <Text dimColor>{`  (${slice.progress})`}</Text> : null}
        {column.stats ? <Text dimColor>{formatBlockStats(column.stats)}</Text> : null}
      </Text>
      {column.error ? (
        <Text color="red" wrap="wrap">✖ {column.error}</Text>
      ) : (
        <Text wrap="wrap">{slice.lines.join('\n') || ' '}</Text>
      )}
    </Box>
  )
}
