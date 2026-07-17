// REPL 命令解析（纯函数，便于测试）

export type ReplCommand =
  | { kind: 'message'; content: string }
  | { kind: 'mode'; mode: string }
  | { kind: 'new' }
  | { kind: 'list' }
  | { kind: 'load'; target: string }
  | { kind: 'export'; path?: string }
  | { kind: 'config' }
  | { kind: 'model' }
  | { kind: 'lang'; lang: string }
  | { kind: 'conclude' }
  | { kind: 'revise' }
  | { kind: 'help' }
  | { kind: 'exit' }
  | { kind: 'empty' }
  | { kind: 'unknown'; raw: string }

export function parseReplCommand(line: string): ReplCommand {
  const trimmed = line.trim()
  if (!trimmed) return { kind: 'empty' }
  if (!trimmed.startsWith('/')) return { kind: 'message', content: trimmed }

  const [head, ...rest] = trimmed.split(/\s+/)
  const arg = rest.join(' ').trim()

  switch (head.toLowerCase()) {
    case '/mode':
      return { kind: 'mode', mode: arg }
    case '/new':
      return { kind: 'new' }
    case '/list':
      return { kind: 'list' }
    case '/load':
      return { kind: 'load', target: arg }
    case '/export':
      return arg ? { kind: 'export', path: arg } : { kind: 'export' }
    case '/config':
      return { kind: 'config' }
    case '/model':
      return { kind: 'model' }
    case '/lang':
      return { kind: 'lang', lang: arg }
    case '/conclude':
      return { kind: 'conclude' }
    case '/revise':
      return { kind: 'revise' }
    case '/help':
      return { kind: 'help' }
    case '/exit':
    case '/quit':
      return { kind: 'exit' }
    default:
      return { kind: 'unknown', raw: head }
  }
}
