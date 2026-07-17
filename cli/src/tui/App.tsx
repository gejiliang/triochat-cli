import { useEffect, useMemo, useReducer, useState } from 'react'
import { Box, Static, Text, useApp, useInput, useStdout } from 'ink'
import TextInput from 'ink-text-input'
import type { ChatMode } from '@/lib/modes/types'
import { loadConfig, readEnvSlots, type CliConfig } from '../config'
import { formatBlockStats } from '../i18n'
import { listSessions } from '../storage'
import { CommandMenu } from './CommandMenu'
import { getSuggestions } from './command-menu'
import { ModelPicker } from './ModelPicker'
import { SetupWizard } from './SetupWizard'
import { WelcomeScreen } from './WelcomeScreen'
import { balancedRows, tailForDisplay } from './text-utils'
import { TuiController, type CompareColumn, type HistoryItem, type LiveState } from './controller'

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
    setInput(value)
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
        <ModelPicker
          slots={readEnvSlots()}
          mode={controller.mode}
          labels={controller.labels}
          onDone={selection => controller.completeModelPicker(selection)}
        />
      ) : null}

      <LiveView live={controller.live} />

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
