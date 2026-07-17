/**
 * Region configuration - drives model selection, auth, and UI labels
 *
 * Set NEXT_PUBLIC_REGION=cn or NEXT_PUBLIC_REGION=intl in .env
 * Defaults to 'cn' for backward compatibility
 */

export type Region = 'cn' | 'intl'

export function getRegion(): Region {
  const region = process.env.NEXT_PUBLIC_REGION
  if (region === 'intl') return 'intl'
  return 'cn'
}

// ─── Model Configuration ────────────────────────────────────────

export interface RegionModelConfig {
  /** Internal model ID used in code */
  id: string
  /** Display name shown in UI */
  label: string
  /** Actual model name sent to API provider */
  providerModel: string
  /** Env var holding the API key */
  apiKeyEnv: string
  /** Base URL env var (falls back to region default) */
  baseUrlEnv?: string
  /** Tailwind color prefix */
  color: string
}

const CN_MODELS: RegionModelConfig[] = [
  {
    id: 'model-a',
    label: 'Kimi K2.6',
    providerModel: 'Pro/moonshotai/Kimi-K2.6',
    apiKeyEnv: 'KIMI_API_KEY',
    color: 'emerald',
  },
  {
    id: 'model-b',
    label: 'MiniMax M2.5',
    providerModel: 'Pro/MiniMaxAI/MiniMax-M2.5',
    apiKeyEnv: 'MINIMAX_API_KEY',
    color: 'orange',
  },
  {
    id: 'model-c',
    label: 'DeepSeek V3',
    providerModel: 'deepseek-ai/DeepSeek-V3',
    apiKeyEnv: 'GLM_API_KEY',
    color: 'blue',
  },
]

const INTL_MODELS: RegionModelConfig[] = [
  {
    id: 'model-a',
    label: 'GPT-4o Mini',
    providerModel: 'gpt-4o-mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    baseUrlEnv: 'OPENAI_BASE_URL',
    color: 'emerald',
  },
  {
    id: 'model-b',
    label: 'Claude 3.5 Haiku',
    providerModel: 'claude-3-5-haiku-20241022',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    baseUrlEnv: 'ANTHROPIC_BASE_URL',
    color: 'orange',
  },
  {
    id: 'model-c',
    label: 'Gemini 2.0 Flash',
    providerModel: 'gemini-2.0-flash',
    apiKeyEnv: 'GOOGLE_API_KEY',
    baseUrlEnv: 'GOOGLE_BASE_URL',
    color: 'blue',
  },
]

const REGION_MODELS: Record<Region, RegionModelConfig[]> = {
  cn: CN_MODELS,
  intl: INTL_MODELS,
}

/** Max model slots (A-F). The first three have region defaults; d-f exist only via env. */
export const MAX_MODEL_SLOTS = 6

const SLOT_IDS = ['model-a', 'model-b', 'model-c', 'model-d', 'model-e', 'model-f']
const MODEL_SLOT_ENVS = ['LLM_MODEL_A', 'LLM_MODEL_B', 'LLM_MODEL_C', 'LLM_MODEL_D', 'LLM_MODEL_E', 'LLM_MODEL_F']
// Colors for extra slots d-f (the base three use region defaults above)
const EXTRA_SLOT_COLORS = ['violet', 'cyan', 'white']

/**
 * Env overrides let deployments (and the CLI) point any slot at a custom
 * OpenAI-compatible model: LLM_MODEL_A=your/model [LLM_MODEL_A_LABEL=Name].
 * Per-slot credentials (multi-provider setups) ride the same channel:
 * LLM_MODEL_A_BASE_URL / LLM_MODEL_A_API_KEY redirect that slot to its own
 * endpoint — providers.ts resolves them via the existing baseUrlEnv/apiKeyEnv
 * indirection, falling back to the global LLM_BASE_URL / LLM_API_KEY.
 */
function withEnvOverride(config: RegionModelConfig, index: number): RegionModelConfig {
  const envName = MODEL_SLOT_ENVS[index]
  const providerModel = envName ? process.env[envName] : undefined
  if (!providerModel) return config
  const label = process.env[`${envName}_LABEL`] || providerModel.split('/').pop() || providerModel
  return {
    ...config,
    providerModel,
    label,
    ...(process.env[`${envName}_BASE_URL`] ? { baseUrlEnv: `${envName}_BASE_URL` } : {}),
    ...(process.env[`${envName}_API_KEY`] ? { apiKeyEnv: `${envName}_API_KEY` } : {}),
  }
}

export function getRegionModels(): RegionModelConfig[] {
  const base = REGION_MODELS[getRegion()]
  // 显式槽位管理：任一 LLM_MODEL_* 被设置时（CLI/自托管在管理阵容），
  // 阵容完全由 env 决定 —— 从 A 起连续截断，未设置的槽位不回落区域默认
  //（"选几个就几个"）。全部未设置时（Web 默认部署）返回区域默认三模型。
  if (!MODEL_SLOT_ENVS.some(name => process.env[name])) {
    return base.map(withEnvOverride)
  }
  const models: RegionModelConfig[] = []
  for (let i = 0; i < MAX_MODEL_SLOTS; i++) {
    const envName = MODEL_SLOT_ENVS[i]
    const providerModel = process.env[envName]
    if (!providerModel) break
    if (i < base.length) {
      models.push(withEnvOverride(base[i], i))
    } else {
      models.push({
        id: SLOT_IDS[i],
        label: process.env[`${envName}_LABEL`] || providerModel.split('/').pop() || providerModel,
        providerModel,
        apiKeyEnv: `${envName}_API_KEY`,
        ...(process.env[`${envName}_BASE_URL`] ? { baseUrlEnv: `${envName}_BASE_URL` } : {}),
        color: EXTRA_SLOT_COLORS[(i - 3) % EXTRA_SLOT_COLORS.length],
      })
    }
  }
  return models
}

export function getRegionModel(slotId: string): RegionModelConfig | undefined {
  return getRegionModels().find(m => m.id === slotId)
}

// ─── Default Base URLs ──────────────────────────────────────────

const DEFAULT_BASE_URLS: Record<Region, string> = {
  cn: 'https://api.siliconflow.cn/v1',
  intl: 'https://openrouter.ai/api/v1',
}

export function getDefaultBaseUrl(): string {
  return process.env.LLM_BASE_URL || DEFAULT_BASE_URLS[getRegion()]
}

// ─── Auth Configuration ─────────────────────────────────────────

export interface RegionAuthConfig {
  /** Whether email/password auth is enabled */
  emailAuth: boolean
  /** Whether phone/SMS auth is enabled */
  phoneAuth: boolean
  /** OAuth providers to enable */
  oauth: ('google' | 'github' | 'wechat')[]
  /** Whether to allow anonymous (skip login) */
  allowAnonymous: boolean
}

const REGION_AUTH: Record<Region, RegionAuthConfig> = {
  cn: {
    emailAuth: true,
    phoneAuth: true,
    oauth: [],
    allowAnonymous: true,
  },
  intl: {
    emailAuth: true,
    phoneAuth: false,
    oauth: ['google', 'github'],
    allowAnonymous: true,
  },
}

export function getRegionAuth(): RegionAuthConfig {
  return REGION_AUTH[getRegion()]
}

// ─── UI Labels ──────────────────────────────────────────────────

export interface RegionLabels {
  appTagline: string
  loginTitle: string
  loginEmailPlaceholder: string
  loginPasswordPlaceholder: string
  loginPhonePlaceholder: string
  loginNicknamePlaceholder: string
  loginButton: string
  registerButton: string
  switchToRegister: string
  switchToLogin: string
  skipLogin: string
  loadingText: string
  errorInvalidCredentials: string
  errorRegisterThenLoginFailed: string
  errorNetwork: string
  compareDesc: string
  roundtableDesc: string
  reviewDesc: string
  titlePrompt: string
  // Chat page labels
  streamingMessage: string
  selectReplyFirst: string
  discussionEnded: string
  compareEmptyTitle: string
  roundtableEmptyTitle: string
  reviewEmptyTitle: string
  regenerate: string
  stopGenerating: string
  comparePlaceholder: string
  roundtablePlaceholder: string
  roundtableGuidePlaceholder: string
  reviewPlaceholder: string
  exportMarkdown: string
  // Sidebar labels
  modeCompare: string
  modeRoundtable: string
  modeReview: string
  today: string
  yesterday: string
  lastWeek: string
  older: string
  newConversation: string
  newConversationButton: string
  searchPlaceholder: string
  filterAll: string
  noConversations: string
  noSearchResults: (query: string) => string
  noFilterResults: string
  rename: string
  deleteConversation: string
  // Error page labels
  errorPageTitle: string
  errorPageDescription: string
  errorPageRetry: string
  errorPageGoHome: string
  notFoundTitle: string
  notFoundDescription: string
  notFoundGoHome: string
  // Landing page labels (unauthenticated)
  landingLoginCta: string
  landingInputPlaceholder: string
}

const CN_LABELS: RegionLabels = {
  appTagline: '三人行，必有我师',
  loginTitle: 'Trio',
  loginEmailPlaceholder: '邮箱',
  loginPasswordPlaceholder: '密码',
  loginPhonePlaceholder: '手机号',
  loginNicknamePlaceholder: '昵称（可选）',
  loginButton: '登录',
  registerButton: '注册',
  switchToRegister: '没有账号？去注册',
  switchToLogin: '已有账号？去登录',
  skipLogin: '跳过登录，直接使用',
  loadingText: '请稍候...',
  errorInvalidCredentials: '邮箱或密码错误',
  errorRegisterThenLoginFailed: '注册成功但登录失败，请重试',
  errorNetwork: '网络错误，请稍后重试',
  compareDesc: '三个 AI 同时回答，选择最佳回复继续对话',
  roundtableDesc: '三位 AI 角色从不同角度展开多轮讨论',
  reviewDesc: '一个 AI 生成内容，另一个审查质量',
  titlePrompt: '用10个字以内概括这段对话的主题，只输出标题文字，不要加引号或标点',
  streamingMessage: '正在生成回复...',
  selectReplyFirst: '请先选择一个回复再继续',
  discussionEnded: '讨论已结束',
  compareEmptyTitle: '三人行，必有我师',
  roundtableEmptyTitle: 'AI 圆桌讨论',
  reviewEmptyTitle: 'AI 帮你把关',
  regenerate: '重新生成',
  stopGenerating: '停止生成',
  comparePlaceholder: '输入你的问题，三个模型同时回答...',
  roundtablePlaceholder: '提出一个话题，开启 AI 圆桌讨论...',
  roundtableGuidePlaceholder: '输入你的意见引导下一轮讨论...',
  reviewPlaceholder: '输入内容需求，AI 生成并审查...',
  exportMarkdown: '导出为 Markdown',
  modeCompare: '对比',
  modeRoundtable: '圆桌',
  modeReview: '审查',
  today: '今天',
  yesterday: '昨天',
  lastWeek: '7天内',
  older: '更早',
  newConversation: '新对话',
  newConversationButton: '+ 新对话',
  searchPlaceholder: '搜索对话...',
  filterAll: '全部',
  noConversations: '还没有对话记录',
  noSearchResults: (q: string) => `未找到 "${q}" 相关对话`,
  noFilterResults: '该模式下暂无对话',
  rename: '重命名',
  deleteConversation: '删除对话',
  errorPageTitle: '出错了',
  errorPageDescription: '页面加载时遇到了问题',
  errorPageRetry: '重试',
  errorPageGoHome: '返回首页',
  notFoundTitle: '页面不存在',
  notFoundDescription: '你访问的页面不存在或已被移除',
  notFoundGoHome: '返回首页',
  landingLoginCta: '登录开始使用',
  landingInputPlaceholder: '登录后开始对话...',
}

const INTL_LABELS: RegionLabels = {
  appTagline: 'Three AIs, One Conversation',
  loginTitle: 'Trio',
  loginEmailPlaceholder: 'Email',
  loginPasswordPlaceholder: 'Password',
  loginPhonePlaceholder: 'Phone number',
  loginNicknamePlaceholder: 'Nickname (optional)',
  loginButton: 'Sign in',
  registerButton: 'Sign up',
  switchToRegister: "Don't have an account? Sign up",
  switchToLogin: 'Already have an account? Sign in',
  skipLogin: 'Skip login, use directly',
  loadingText: 'Please wait...',
  errorInvalidCredentials: 'Invalid email or password',
  errorRegisterThenLoginFailed: 'Registered but login failed, please try again',
  errorNetwork: 'Network error, please try again later',
  compareDesc: 'Three AIs answer simultaneously — pick the best to continue',
  roundtableDesc: 'Three AI roles debate from different perspectives',
  reviewDesc: 'One AI generates, another reviews quality',
  titlePrompt: 'Summarize this conversation in under 10 words. Output only the title text, no quotes or punctuation.',
  streamingMessage: 'Generating response...',
  selectReplyFirst: 'Please select a reply first',
  discussionEnded: 'Discussion ended',
  compareEmptyTitle: 'Three Minds, Better Answers',
  roundtableEmptyTitle: 'AI Roundtable',
  reviewEmptyTitle: 'AI Quality Check',
  regenerate: 'Regenerate',
  stopGenerating: 'Stop',
  comparePlaceholder: 'Ask a question, three models answer simultaneously...',
  roundtablePlaceholder: 'Start a topic for AI roundtable discussion...',
  roundtableGuidePlaceholder: 'Guide the next round of discussion...',
  reviewPlaceholder: 'Enter content request, AI generates and reviews...',
  exportMarkdown: 'Export as Markdown',
  modeCompare: 'Compare',
  modeRoundtable: 'Roundtable',
  modeReview: 'Review',
  today: 'Today',
  yesterday: 'Yesterday',
  lastWeek: 'Last 7 days',
  older: 'Older',
  newConversation: 'New chat',
  newConversationButton: '+ New chat',
  searchPlaceholder: 'Search conversations...',
  filterAll: 'All',
  noConversations: 'No conversations yet',
  noSearchResults: (q: string) => `No results for "${q}"`,
  noFilterResults: 'No conversations in this mode',
  rename: 'Rename',
  deleteConversation: 'Delete',
  errorPageTitle: 'Something went wrong',
  errorPageDescription: 'An error occurred while loading this page',
  errorPageRetry: 'Try again',
  errorPageGoHome: 'Go home',
  notFoundTitle: 'Page not found',
  notFoundDescription: 'The page you are looking for does not exist or has been removed',
  notFoundGoHome: 'Go home',
  landingLoginCta: 'Sign in to get started',
  landingInputPlaceholder: 'Sign in to start chatting...',
}

const REGION_LABELS: Record<Region, RegionLabels> = {
  cn: CN_LABELS,
  intl: INTL_LABELS,
}

export function getRegionLabels(): RegionLabels {
  return REGION_LABELS[getRegion()]
}
