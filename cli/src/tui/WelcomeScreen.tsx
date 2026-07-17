// 启动欢迎屏：占满终端视口的初始页面（品牌区 + 当前配置 + 最近会话）。
// 一次性渲染后保持静止（不重绘、不推 scrollback）；用户第一次输入后让位。
import { Box, Text, useStdout } from 'ink'
import type { ChatMode } from '@/lib/modes/types'
import { getDefaultBaseUrl, getRegionModels } from '@/lib/region'
import { loadConfig } from '../config'
import type { CliLabels } from '../i18n'
import { listSessions } from '../storage'

const DOT_COLORS = ['green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const MAX_RECENT = 4
// 输入框（3 行边框）+ 状态栏 + 余量。总帧高必须 < 终端 rows，
// 否则 ink 无法原地重绘（会退化为整帧追加，反复打印欢迎屏）。
const RESERVED_ROWS = 6

export function WelcomeScreen({ labels, mode }: { labels: CliLabels; mode: ChatMode }) {
  const { stdout } = useStdout()
  const height = Math.max(14, (stdout?.rows || 24) - RESERVED_ROWS)

  const models = getRegionModels()
  const providers = loadConfig()?.providers || []
  const endpoint = providers.length > 1
    ? `${providers.map(p => p.name).join(' · ')} (${providers.length})`
    : getDefaultBaseUrl().replace(/^https?:\/\//, '')
  const sessions = listSessions().slice(0, MAX_RECENT)

  // 布局注意：固定高度容器内只允许一个 flexGrow 弹性区 —— 多个 flexGrow
  // 按比例分配剩余行数会产生小数高度，yoga 取整会吞掉相邻的单行内容
  return (
    <Box flexDirection="column" height={height} alignItems="center">
      <Box height={Math.max(1, Math.floor(height / 8))} />

      <Text>
        {models.map((model, i) => (
          <Text key={model.id} color={DOT_COLORS[i % DOT_COLORS.length]}>
            {'◉'}{i < models.length - 1 ? '  ' : ''}
          </Text>
        ))}
      </Text>
      <Text> </Text>
      <Text bold color="cyan">三人行 TrioChat</Text>
      <Text dimColor>{labels.welcome2.tagline}</Text>

      <Box flexDirection="column" marginTop={2}>
        <Text>
          <Text dimColor>{labels.welcome2.endpoint}  </Text>
          {endpoint}
        </Text>
        <Text>
          <Text dimColor>{labels.welcome2.models}  </Text>
          {models.map((model, i) => (
            <Text key={model.id}>
              <Text color={DOT_COLORS[i % DOT_COLORS.length]}>{model.label}</Text>
              {i < models.length - 1 ? <Text dimColor>{' · '}</Text> : null}
            </Text>
          ))}
        </Text>
        <Text>
          <Text dimColor>{labels.welcome2.mode}  </Text>
          {mode}
          <Text dimColor>{'  (/mode)'}</Text>
        </Text>
      </Box>

      <Box flexGrow={1} />

      {sessions.length > 0 ? (
        <Box flexDirection="column" marginBottom={1}>
          <Text dimColor>
            {labels.welcome2.recent}
            {'  ·  '}
            {labels.welcome2.loadHint}
          </Text>
          {sessions.map((session, i) => (
            <Text key={session.meta.id}>
              <Text dimColor>{`${i + 1}. `}</Text>
              <Text dimColor>{`[${session.meta.mode}] `}</Text>
              {session.meta.title.length > 28
                ? `${session.meta.title.slice(0, 28)}…`
                : session.meta.title}
            </Text>
          ))}
        </Box>
      ) : null}

      <Text dimColor>{labels.helpHint}</Text>
    </Box>
  )
}
