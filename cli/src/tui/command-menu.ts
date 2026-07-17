// `/` 命令菜单：注册表 + 建议计算（纯逻辑，可单测）。
// 交互范式参照 Claude Code：命令级前缀匹配 → 带参命令展开参数选项。

export type CommandArgKind = 'mode' | 'lang' | 'session' | 'path' | 'none'

export interface CommandSpec {
  name: string
  args: CommandArgKind
  /** 参数可省略（如 /export 无参 = 导出到默认路径） */
  argsOptional?: boolean
}

export const COMMAND_SPECS: CommandSpec[] = [
  { name: '/mode', args: 'mode' },
  { name: '/new', args: 'none' },
  { name: '/list', args: 'none' },
  { name: '/load', args: 'session' },
  { name: '/export', args: 'path', argsOptional: true },
  { name: '/model', args: 'none' },
  { name: '/config', args: 'none' },
  { name: '/lang', args: 'lang' },
  { name: '/conclude', args: 'none' },
  { name: '/revise', args: 'none' },
  { name: '/help', args: 'none' },
  { name: '/exit', args: 'none' },
]

export interface Suggestion {
  /** 回车/Tab 时填入或执行的完整输入 */
  insert: string
  /** 菜单显示的主文本 */
  label: string
  /** dim 描述 */
  description?: string
  /** 选中即执行（参数项/无参命令）；false = 补全后继续（带参命令） */
  executes: boolean
}

export interface SuggestionContext {
  /** /load 的参数来源 */
  sessions: { index: number; title: string; mode: string }[]
  /** 命令描述（i18n） */
  descriptions: Record<string, string>
}

const MODE_ARGS = ['compare', 'roundtable', 'review', 'solo']
const LANG_ARGS = ['zh', 'en']

/**
 * 根据当前输入给出建议列表。
 * - "/mo" → 命令级：前缀匹配的命令
 * - "/mode " 或 "/mode rou" → 参数级：该命令的参数选项（带前缀过滤）
 * - 非 "/" 开头或无匹配 → []
 */
export function getSuggestions(input: string, ctx: SuggestionContext): Suggestion[] {
  if (!input.startsWith('/')) return []

  const spaceIndex = input.indexOf(' ')
  if (spaceIndex === -1) {
    // 命令级
    const query = input.toLowerCase()
    return COMMAND_SPECS.filter(spec => spec.name.startsWith(query)).map(spec => {
      const executes = spec.args === 'none' || Boolean(spec.argsOptional)
      return {
        insert: executes ? spec.name : `${spec.name} `,
        label: spec.name,
        description: ctx.descriptions[spec.name],
        executes,
      }
    })
  }

  // 参数级
  const head = input.slice(0, spaceIndex).toLowerCase()
  const argQuery = input.slice(spaceIndex + 1).trimStart().toLowerCase()
  const spec = COMMAND_SPECS.find(s => s.name === head)
  if (!spec) return []

  const argOption = (value: string, description?: string): Suggestion => ({
    insert: `${spec.name} ${value}`,
    label: value,
    description,
    executes: true,
  })

  switch (spec.args) {
    case 'mode':
      return MODE_ARGS.filter(m => m.startsWith(argQuery)).map(m => argOption(m))
    case 'lang':
      return LANG_ARGS.filter(l => l.startsWith(argQuery)).map(l => argOption(l))
    case 'session':
      return ctx.sessions
        .filter(s => !argQuery || s.title.toLowerCase().includes(argQuery) || String(s.index) === argQuery)
        .map(s => argOption(String(s.index), `[${s.mode}] ${s.title}`))
    default:
      return []
  }
}
