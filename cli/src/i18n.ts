export type CliLanguage = 'zh' | 'en'

/** 1234 → "1.2k"，890 → "890" */
export function formatTokens(count: number): string {
  if (count >= 10_000) return `${Math.round(count / 1000)}k`
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`
  return String(count)
}

/** speaker 块的耗时/token 尾注，如 " 12.3s · 856 tok" */
export function formatBlockStats(stats?: { durationMs?: number; completionTokens?: number }): string {
  if (!stats) return ''
  const parts: string[] = []
  if (stats.durationMs !== undefined) parts.push(`${(stats.durationMs / 1000).toFixed(1)}s`)
  if (stats.completionTokens !== undefined) parts.push(`${formatTokens(stats.completionTokens)} tok`)
  return parts.length > 0 ? ` ${parts.join(' · ')}` : ''
}

export interface CliLabels {
  welcome: string
  helpHint: string
  round: (n: number, total: number) => string
  conclusion: string
  hostInterjection: string
  guidancePrompt: string
  selectPrompt: (n: number) => string
  revisePrompt: string
  /** review 投票结果行，如「审查投票: 2 修改 / 1 通过 → 修订」 */
  reviewVote: (approve: number, revise: number, decision: 'approve' | 'revise') => string
  phaseGenerate: string
  phaseReview: string
  phaseRevise: string
  saved: (file: string) => string
  exported: (file: string) => string
  autoExportFailed: (message: string) => string
  noConversation: string
  unknownCommand: (cmd: string) => string
  modeSwitched: (mode: string) => string
  invalidMode: string
  sessionList: string
  noSessions: string
  loaded: (title: string) => string
  loadNotFound: string
  interrupted: string
  exitHint: string
  bye: string
  contentWarning: string
  missingKeys: (keys: string[]) => string
  configIncomplete: string
  langSwitched: string
  currentModels: string
  generatingHint: string
  inputPlaceholder: string
  statusHint: string
  /** compare 浏览态（全部列完成、等待选择）的键位提示，替代普通状态栏 */
  compareBrowseHint: string
  commandDescs: Record<string, string>
  turnSummary: (seconds: number, promptTokens: number, completionTokens: number) => string
  sessionTotal: (tokens: number) => string
  selectedAnswer: (index: number, label: string) => string
  welcome2: {
    tagline: string
    endpoint: string
    models: string
    mode: string
    recent: string
    loadHint: string
  }
  picker: {
    title: string
    hintCompare: string
    hintRoundtable: string
    hintReview: string
    hintSolo: string
    footerSelect: string
    /** compare/roundtable 多选阶段已选 1 个（<2）时追加在 footerSelect 后的提示，不硬拦 */
    footerSelectBelowMin: string
    footerSelectSingle: string
    footerSelectReviewers: string
    footerRoles: string
    footerRoleMenu: string
    stepGenerator: string
    stepReviewers: string
    stepSolo: string
    roleNone: string
    addNewPersona: string
    startLabel: string
    roleColumnLabel: (model: string, role: string) => string
    roleMenuTitle: (model: string) => string
    newPersonaNamePrompt: string
    newPersonaPromptPrompt: string
    newPersonaFileHint: (path: string) => string
    replAsk: string
    replAskPersona: string
    /** REPL 降级选择器序号超过上限（MAX_SLOTS）时的截断提示 */
    tooMany: (max: number) => string
    sessionModels: (summary: string) => string
  }
  wizard: {
    title: string
    stepBaseUrl: string
    stepApiKey: string
    keepCurrent: (masked: string) => string
    fetchingModels: string
    fetchFailed: (message: string) => string
    stepModelsSelect: string
    stepModelsManual: string
    stepMaxTokens: string
    maxTokensHint: string
    stepLanguage: string
    summaryTitle: string
    summaryConfirm: string
    savedTo: (path: string) => string
    escBack: string
    selectHint: string
    multiSelectHint: string
    providersTitle: string
    addProvider: string
    continueNext: string
    pickProviderTitle: (selected: number, max: number) => string
    doneSelecting: string
    pickModelsTitle: (provider: string) => string
    noModels: string
    providerActions: (name: string) => string
    editProvider: string
    deleteProvider: string
    goBack: string
    stepProviderName: string
    providerFetchError: (provider: string, message: string) => string
  }
}

const ZH: CliLabels = {
  welcome: '三人行 TrioChat — 多模型 AI 对话',
  helpHint: '输入问题开始对话，/help 查看命令',
  round: (n, total) => `── 第 ${n}/${total} 轮 ──`,
  conclusion: '◆ 结论',
  hostInterjection: '主持人插话',
  guidancePrompt: '下一轮引导意见（回车跳过，/conclude 直接结论）> ',
  selectPrompt: n => `选择最佳回复 [1-${n}]（回车默认 1）> `,
  revisePrompt: '输入 /revise 让生成者修订，或直接提出新问题',
  reviewVote: (approve, revise, decision) =>
    `审查投票: ${revise} 修改 / ${approve} 通过 → ${decision === 'revise' ? '修订' : '通过'}`,
  phaseGenerate: '◆ 生成',
  phaseReview: '◆ 审查',
  phaseRevise: '◆ 修订',
  saved: file => `已保存: ${file}`,
  exported: file => `已导出: ${file}`,
  autoExportFailed: message => `自动导出失败: ${message}（可在 config.json 调整 autoExport / autoExportDir）`,
  noConversation: '当前没有可操作的会话',
  unknownCommand: cmd => `未知命令: ${cmd}（/help 查看命令）`,
  modeSwitched: mode => `已切换到 ${mode} 模式（新会话）`,
  invalidMode: '无效模式，可选: compare / roundtable / review / solo',
  sessionList: '本地会话:',
  noSessions: '暂无本地会话',
  loaded: title => `已载入会话: ${title}（可 /export 导出；compare 会话可继续对话）`,
  loadNotFound: '未找到该会话',
  interrupted: '已中断当前生成',
  exitHint: '再按一次 Ctrl+C 退出',
  bye: '再见！',
  contentWarning: '输入命中内容安全规则，请调整表述',
  missingKeys: keys => `缺少 API key: ${keys.join(', ')}。运行 triochat config --init 重新配置`,
  configIncomplete: '配置不完整（需要 baseURL、API key 和模型），运行 triochat config --init',
  langSwitched: '已切换语言',
  currentModels: '当前模型:',
  generatingHint: '生成中… Esc 或 Ctrl+C 中断',
  inputPlaceholder: '输入问题，/help 查看命令',
  statusHint: 'Enter 发送 · /help 命令 · Ctrl+C 两次退出',
  compareBrowseHint: 'Tab 切换 · Space 放大/还原 · ↑↓ 滚动 · 输入 1-N 选择',
  commandDescs: {
    '/mode': '切换模式（开新会话，可选本场模型）',
    '/new': '新会话（可选本场模型）',
    '/list': '列出本地会话',
    '/load': '载入历史会话',
    '/export': '导出 Markdown',
    '/model': '重新选择模型',
    '/config': '重新配置端点/key/模型',
    '/lang': '切换界面语言',
    '/conclude': '（roundtable）提前结论',
    '/revise': '（review）触发修订',
    '/help': '显示帮助',
    '/exit': '退出',
  },
  turnSummary: (seconds, promptTokens, completionTokens) =>
    promptTokens + completionTokens > 0
      ? `✓ ${seconds.toFixed(1)}s · ↑${formatTokens(promptTokens)} ↓${formatTokens(completionTokens)} tokens`
      : `✓ ${seconds.toFixed(1)}s`,
  sessionTotal: tokens => `Σ ${formatTokens(tokens)} tok`,
  selectedAnswer: (index, label) => `✓ 已选 [${index}] ${label} 作为最佳回复`,
  welcome2: {
    tagline: '三人行，必有我师',
    endpoint: '端点',
    models: '模型',
    mode: '模式',
    recent: '最近会话',
    loadHint: '/load <序号> 载入',
  },
  picker: {
    title: '本场对话模型（勾选顺序 = 角色/列顺序）',
    hintCompare: 'compare：勾选的模型全部并行回答（2-6 个）',
    hintRoundtable: 'roundtable：依次担任 支持者 → 批判者 → 综合者 → 提问者 → 实践者 → 观察者（2-6 个）',
    hintReview: 'review：先选 1 个生成者，再选 1-5 个审查者（可与生成者重复）',
    hintSolo: 'solo：选 1 个模型，再选一位角色开始单聊',
    footerSelect: '空格按顺序勾选 · Enter 下一步（未勾选 = 沿用当前）· Esc 沿用',
    footerSelectBelowMin: '（已选 1 个，建议至少选 2 个）',
    footerSelectSingle: '↑↓ 移动 · Enter 选择 · Esc 沿用',
    footerSelectReviewers: '空格按顺序勾选审查者 · Enter 下一步（未勾选 = 沿用当前）· Esc 返回上一步',
    footerRoles: '↑↓ 移动 · Enter 进入角色选单/开始对话 · Esc 返回上一步',
    footerRoleMenu: '↑↓ 移动 · 输入过滤 · Enter 选择 · Esc 返回',
    stepGenerator: '第 1 步：选择生成者模型',
    stepReviewers: '第 2 步：选择审查者模型（1-5 个，可与生成者重复）',
    stepSolo: '选择单聊模型',
    roleNone: '无角色',
    addNewPersona: '＋ 新建角色',
    startLabel: '[ 开始对话 ]',
    roleColumnLabel: (model, role) => `${model} → ${role}`,
    roleMenuTitle: model => `为 ${model} 选择角色`,
    newPersonaNamePrompt: '角色名字',
    newPersonaPromptPrompt: '角色 prompt（单行；回车保存并自动选中）',
    newPersonaFileHint: path => `多行 prompt 可直接编辑 ${path}`,
    replAsk: '本场模型序号（逗号分隔，回车沿用当前）> ',
    replAskPersona: '角色（如 1=苏格拉底 …，格式 <模型序号>:<角色序号>，回车全部无角色）> ',
    tooMany: max => `最多选择 ${max} 个模型，已保留前 ${max} 个`,
    sessionModels: summary => `本场模型: ${summary}`,
  },
  wizard: {
    title: 'TrioChat 配置',
    stepBaseUrl: 'Base URL（OpenAI 兼容端点，如 https://your-gateway.com/v1）',
    stepApiKey: 'API Key',
    keepCurrent: masked => `回车沿用当前值 ${masked}`,
    fetchingModels: '正在获取模型列表…',
    fetchFailed: message => `获取模型列表失败（${message}），改为手动输入`,
    stepModelsSelect: '选择模型（1-6 个，选几个用几个；输入可过滤）',
    stepModelsManual: '模型名（1-6 个，逗号分隔）',
    stepMaxTokens: '单次输出 token 上限',
    maxTokensHint: '范围 128-32768；推理模型（思考型）建议 ≥4000',
    stepLanguage: '界面语言 / UI language',
    summaryTitle: '确认配置',
    summaryConfirm: 'Enter 保存 · Esc 返回修改',
    savedTo: path => `配置已保存: ${path}`,
    escBack: 'Esc 返回上一步',
    selectHint: '↑↓ 移动 · Enter 确认 · Esc 返回',
    multiSelectHint: '空格勾选 · ↑↓ 移动 · Enter 确认 · Esc 返回',
    providersTitle: 'Provider 列表（可配置多个端点，模型槽位可跨端点混用）',
    addProvider: '+ 添加 provider',
    continueNext: '继续 → 选择模型',
    pickProviderTitle: (selected, max) => `选择 provider 进入其模型列表（已选 ${selected}/${max} 个模型）`,
    doneSelecting: '✓ 完成选择',
    pickModelsTitle: provider => `${provider} 的模型（空格勾选，Enter 确认返回）`,
    noModels: '（拉取失败或无模型）',
    providerActions: name => `${name} 的操作`,
    editProvider: '编辑',
    deleteProvider: '删除',
    goBack: '返回',
    stepProviderName: 'Provider 名称（用于标识，回车用默认）',
    providerFetchError: (provider, message) => `⚠ ${provider}: ${message}`,
  },
}

const EN: CliLabels = {
  welcome: 'TrioChat — multi-model AI conversations',
  helpHint: 'Type a question to start, /help for commands',
  round: (n, total) => `── Round ${n}/${total} ──`,
  conclusion: '◆ Conclusion',
  hostInterjection: 'Host interjection',
  guidancePrompt: 'Guidance for next round (Enter to skip, /conclude to finish) > ',
  selectPrompt: n => `Pick the best answer [1-${n}] (Enter for 1) > `,
  revisePrompt: 'Type /revise to let the generator revise, or ask a new question',
  reviewVote: (approve, revise, decision) =>
    `Review vote: ${revise} revise / ${approve} approve → ${decision === 'revise' ? 'revising' : 'approved'}`,
  phaseGenerate: '◆ Generate',
  phaseReview: '◆ Review',
  phaseRevise: '◆ Revise',
  saved: file => `Saved: ${file}`,
  exported: file => `Exported: ${file}`,
  autoExportFailed: message => `Auto-export failed: ${message} (adjust autoExport / autoExportDir in config.json)`,
  noConversation: 'No active conversation',
  unknownCommand: cmd => `Unknown command: ${cmd} (see /help)`,
  modeSwitched: mode => `Switched to ${mode} mode (new conversation)`,
  invalidMode: 'Invalid mode. Options: compare / roundtable / review / solo',
  sessionList: 'Local sessions:',
  noSessions: 'No local sessions yet',
  loaded: title => `Loaded: ${title} (/export to export; compare sessions can continue)`,
  loadNotFound: 'Session not found',
  interrupted: 'Generation interrupted',
  exitHint: 'Press Ctrl+C again to exit',
  bye: 'Bye!',
  contentWarning: 'Input matched content-safety rules, please rephrase',
  missingKeys: keys => `Missing API keys: ${keys.join(', ')}. Run triochat config --init`,
  configIncomplete: 'Config incomplete (baseURL, API key and models required). Run triochat config --init',
  langSwitched: 'Language switched',
  currentModels: 'Current models:',
  generatingHint: 'Generating… Esc or Ctrl+C to interrupt',
  inputPlaceholder: 'Ask anything, /help for commands',
  statusHint: 'Enter to send · /help commands · Ctrl+C twice to quit',
  compareBrowseHint: 'Tab to switch · Space to zoom · ↑↓ to scroll · type 1-N to pick',
  commandDescs: {
    '/mode': 'switch mode (new conversation, pick session models)',
    '/new': 'new conversation (pick session models)',
    '/list': 'list local sessions',
    '/load': 'load a saved session',
    '/export': 'export Markdown',
    '/model': 're-pick models',
    '/config': 'reconfigure endpoint/key/models',
    '/lang': 'switch UI language',
    '/conclude': '(roundtable) conclude early',
    '/revise': '(review) trigger revision',
    '/help': 'show help',
    '/exit': 'quit',
  },
  turnSummary: (seconds, promptTokens, completionTokens) =>
    promptTokens + completionTokens > 0
      ? `✓ ${seconds.toFixed(1)}s · ↑${formatTokens(promptTokens)} ↓${formatTokens(completionTokens)} tokens`
      : `✓ ${seconds.toFixed(1)}s`,
  sessionTotal: tokens => `Σ ${formatTokens(tokens)} tok`,
  selectedAnswer: (index, label) => `✓ Picked [${index}] ${label} as the best answer`,
  welcome2: {
    tagline: 'When three walk together, one is my teacher',
    endpoint: 'Endpoint',
    models: 'Models',
    mode: 'Mode',
    recent: 'Recent sessions',
    loadHint: '/load <index> to open',
  },
  picker: {
    title: 'Models for this conversation (pick order = role/column order)',
    hintCompare: 'compare: all picked models answer in parallel (2-6)',
    hintRoundtable: 'roundtable: acts as Advocate → Critic → Synthesizer → Inquirer → Practitioner → Observer (2-6)',
    hintReview: 'review: pick 1 generator, then 1-5 reviewers (may repeat the generator)',
    hintSolo: 'solo: pick 1 model, then a persona to chat with',
    footerSelect: 'Space to pick in order · Enter for next step (none picked = keep current) · Esc to keep',
    footerSelectBelowMin: '(1 picked, 2+ recommended)',
    footerSelectSingle: '↑↓ move · Enter to pick · Esc to keep',
    footerSelectReviewers: 'Space to pick reviewers in order · Enter for next step (none = keep current) · Esc back',
    footerRoles: '↑↓ move · Enter to open persona menu / start · Esc back',
    footerRoleMenu: '↑↓ move · type to filter · Enter to pick · Esc back',
    stepGenerator: 'Step 1: pick the generator model',
    stepReviewers: 'Step 2: pick reviewer models (1-5, may repeat the generator)',
    stepSolo: 'Pick a model for solo chat',
    roleNone: 'No persona',
    addNewPersona: '+ New persona',
    startLabel: '[ Start conversation ]',
    roleColumnLabel: (model, role) => `${model} → ${role}`,
    roleMenuTitle: model => `Pick a persona for ${model}`,
    newPersonaNamePrompt: 'Persona name',
    newPersonaPromptPrompt: 'Persona prompt (single line; Enter saves and selects it)',
    newPersonaFileHint: path => `Edit ${path} directly for a multi-line prompt`,
    replAsk: 'Model numbers for this conversation (comma separated, Enter to keep) > ',
    replAskPersona: 'Persona (e.g. 1=Socrates …, format <model#>:<persona#>, Enter for none) > ',
    tooMany: max => `Up to ${max} models allowed, kept the first ${max}`,
    sessionModels: summary => `Session models: ${summary}`,
  },
  wizard: {
    title: 'TrioChat Setup',
    stepBaseUrl: 'Base URL (OpenAI-compatible endpoint, e.g. https://your-gateway.com/v1)',
    stepApiKey: 'API Key',
    keepCurrent: masked => `Enter to keep current ${masked}`,
    fetchingModels: 'Fetching model list…',
    fetchFailed: message => `Failed to fetch models (${message}), falling back to manual input`,
    stepModelsSelect: 'Pick models (1-6; pick as many as you want; type to filter)',
    stepModelsManual: 'Model names (1-6, comma separated)',
    stepMaxTokens: 'Max output tokens per completion',
    maxTokensHint: 'Range 128-32768; reasoning models need ≥4000',
    stepLanguage: 'Language / 界面语言',
    summaryTitle: 'Confirm configuration',
    summaryConfirm: 'Enter to save · Esc to go back',
    savedTo: path => `Config saved: ${path}`,
    escBack: 'Esc to go back',
    selectHint: '↑↓ move · Enter confirm · Esc back',
    multiSelectHint: 'Space toggle · ↑↓ move · Enter confirm · Esc back',
    providersTitle: 'Providers (multiple endpoints; model slots can mix providers)',
    addProvider: '+ Add provider',
    continueNext: 'Continue → pick models',
    pickProviderTitle: (selected, max) => `Pick a provider to browse its models (${selected}/${max} selected)`,
    doneSelecting: '✓ Done selecting',
    pickModelsTitle: provider => `Models from ${provider} (Space to toggle, Enter to confirm)`,
    noModels: '(fetch failed or empty)',
    providerActions: name => `Actions for ${name}`,
    editProvider: 'Edit',
    deleteProvider: 'Delete',
    goBack: 'Back',
    stepProviderName: 'Provider name (identifier, Enter for default)',
    providerFetchError: (provider, message) => `⚠ ${provider}: ${message}`,
  },
}

const HELP_ZH = `命令:
  /mode <compare|roundtable|review|solo>  切换模式（开新会话）
  /new                               新会话
  /list                              列出本地会话
  /load <序号>                       载入历史会话
  /export [路径]                     导出 Markdown
  /model                             重新选择模型
  /config                            重新配置（端点/key/模型）
  /lang <zh|en>                      切换界面语言
  /conclude                          （roundtable）提前结论
  /revise                            （review）触发修订
  /help                              显示本帮助
  /exit                              退出`

const HELP_EN = `Commands:
  /mode <compare|roundtable|review|solo>  switch mode (new conversation)
  /new                               new conversation
  /list                              list local sessions
  /load <index>                      load a saved session
  /export [path]                     export Markdown
  /model                             re-pick models
  /config                            reconfigure (endpoint/key/models)
  /lang <zh|en>                      switch UI language
  /conclude                          (roundtable) conclude early
  /revise                            (review) trigger revision
  /help                              show this help
  /exit                              quit`

export function getLabels(lang: CliLanguage): CliLabels {
  return lang === 'en' ? EN : ZH
}

export function getHelpText(lang: CliLanguage): string {
  return lang === 'en' ? HELP_EN : HELP_ZH
}
