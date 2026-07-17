import { Box, Text } from 'ink'
import type { Suggestion } from './command-menu'

const VIEWPORT = 8

export function CommandMenu({ suggestions, selectedIndex }: { suggestions: Suggestion[]; selectedIndex: number }) {
  if (suggestions.length === 0) return null
  const cursor = Math.min(selectedIndex, suggestions.length - 1)
  const start = Math.max(0, Math.min(cursor - Math.floor(VIEWPORT / 2), suggestions.length - VIEWPORT))
  const visible = suggestions.slice(start, start + VIEWPORT)

  return (
    <Box flexDirection="column" paddingLeft={2}>
      {visible.map((suggestion, i) => {
        const index = start + i
        const isCursor = index === cursor
        return (
          <Box key={suggestion.insert}>
            <Text color={isCursor ? 'cyan' : undefined} bold={isCursor}>
              {isCursor ? '❯ ' : '  '}
              {suggestion.label}
            </Text>
            {suggestion.description ? <Text dimColor>{`  ${suggestion.description}`}</Text> : null}
          </Box>
        )
      })}
      {suggestions.length > VIEWPORT ? (
        <Text dimColor>  {cursor + 1}/{suggestions.length}</Text>
      ) : null}
    </Box>
  )
}
