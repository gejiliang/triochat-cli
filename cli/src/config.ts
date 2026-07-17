// 配置层：~/.triochat/config.json 读写与 env 注入。
// 注意：本文件不得 import 任何 ../src 核心模块 —— security-core 的常量在模块
// 加载时读 env，必须先完成注入再动态 import 业务代码（见 index.ts）。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline/promises'
import type { CliLanguage } from './i18n'

export type CliRegion = 'cn' | 'intl'

export interface CliProvider {
  /** 用户可读名（如 quota-proxy / ollama），slots 通过它引用 */
  name: string
  /** OpenAI 兼容端点 */
  baseUrl: string
  apiKey: string
}

export interface CliSlot {
  /** providerModel 名 */
  model: string
  /** 所属 provider 的 name */
  provider: string
}

export interface CliConfig {
  version: 1
  region: CliRegion
  language: CliLanguage
  /** 已配置的端点列表（≥1） */
  providers: CliProvider[]
  /**
   * 模型槽位 1-6 个，每个槽位可来自不同 provider。
   * 不足 3 个循环补齐到 3（roundtable/review 需要三个角色）；
   * compare 全部上场，roundtable 用前 3 个，review 用前 2 个。
   */
  slots: CliSlot[]
  /** 高级：直接按 env 名注入（KIMI_API_KEY 等），优先级最高 */
  apiKeys: Record<string, string>
  baseUrls?: Record<string, string>
  maxTokens?: number
  /** 手动 /export 的默认目录（支持 ~ 前缀）；缺省 ~/Downloads */
  exportDir?: string
  /** 自动导出：会话每次更新时同步写 Markdown 到 autoExportDir；缺省开启，false 关闭 */
  autoExport?: boolean
  /** 自动导出目录（支持 ~ 前缀）；缺省 ~/Documents/TrioChat */
  autoExportDir?: string
  /** 默认回答字数区间（如 "200-400"）；用户在问题中明确要求篇幅时以用户为准 */
  answerRange?: string
}

const ANSWER_RANGE_PATTERN = /^\d+\s*-\s*\d+$/
const SLOT_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const
/** 槽位上限（LLM_MODEL_A..F） */
export const MAX_SLOTS = SLOT_LETTERS.length
/** 循环补齐的下限：roundtable/review 需要三个角色 */
const MIN_SLOTS = 3

// 旧的按槽位 key env（region.ts 默认 apiKeyEnv），纯 env 用户仍可使用
const REGION_KEY_ENVS: Record<CliRegion, { label: string; apiKeyEnv: string }[]> = {
  cn: [
    { label: 'Kimi K2.6', apiKeyEnv: 'KIMI_API_KEY' },
    { label: 'MiniMax M2.5', apiKeyEnv: 'MINIMAX_API_KEY' },
    { label: 'DeepSeek V3', apiKeyEnv: 'GLM_API_KEY' },
  ],
  intl: [
    { label: 'GPT-4o Mini', apiKeyEnv: 'OPENAI_API_KEY' },
    { label: 'Claude 3.5 Haiku', apiKeyEnv: 'ANTHROPIC_API_KEY' },
    { label: 'Gemini 2.0 Flash', apiKeyEnv: 'GOOGLE_API_KEY' },
  ],
}

export function getConfigHome(): string {
  return process.env.TRIOCHAT_HOME || path.join(os.homedir(), '.triochat')
}

export function getConfigPath(): string {
  return path.join(getConfigHome(), 'config.json')
}

export function getSessionsDir(): string {
  return path.join(getConfigHome(), 'sessions')
}

export function regionKeyEnvs(region: CliRegion): string[] {
  return REGION_KEY_ENVS[region].map(m => m.apiKeyEnv)
}

const DEFAULT_CONFIG: CliConfig = {
  version: 1,
  region: 'cn',
  language: 'zh',
  providers: [],
  slots: [],
  apiKeys: {},
}

/** 从 baseUrl 推导默认 provider 名（host 去端口） */
export function providerNameFromUrl(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname
  } catch {
    return baseUrl.replace(/^https?:\/\//, '').split(/[/:]/)[0] || 'provider'
  }
}

function sanitizeProviders(value: unknown): CliProvider[] {
  if (!Array.isArray(value)) return []
  const providers: CliProvider[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const p = item as Record<string, unknown>
    if (typeof p.baseUrl !== 'string' || !p.baseUrl) continue
    if (typeof p.apiKey !== 'string' || !p.apiKey) continue
    const name = typeof p.name === 'string' && p.name ? p.name : providerNameFromUrl(p.baseUrl)
    if (seen.has(name)) continue
    seen.add(name)
    providers.push({ name, baseUrl: p.baseUrl.replace(/\/+$/, ''), apiKey: p.apiKey })
  }
  return providers
}

function sanitizeSlots(value: unknown, providers: CliProvider[]): CliSlot[] {
  if (!Array.isArray(value)) return []
  const names = new Set(providers.map(p => p.name))
  const slots: CliSlot[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const s = item as Record<string, unknown>
    if (typeof s.model !== 'string' || !s.model) continue
    // provider 无效时归到第一个 provider（配置手工编辑容错）
    const provider = typeof s.provider === 'string' && names.has(s.provider)
      ? s.provider
      : providers[0]?.name
    if (!provider) continue
    slots.push({ model: s.model, provider })
    if (slots.length >= MAX_SLOTS) break
  }
  return slots
}

export function parseConfig(raw: string): CliConfig {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ...DEFAULT_CONFIG }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ...DEFAULT_CONFIG }
  }
  const obj = parsed as Record<string, unknown>

  let providers = sanitizeProviders(obj.providers)
  let slots = sanitizeSlots(obj.slots, providers)

  // v1 旧格式迁移：顶层 baseUrl/apiKey/models → 单 provider + slots
  if (providers.length === 0 && typeof obj.baseUrl === 'string' && obj.baseUrl && typeof obj.apiKey === 'string' && obj.apiKey) {
    const name = providerNameFromUrl(obj.baseUrl)
    providers = [{ name, baseUrl: obj.baseUrl.replace(/\/+$/, ''), apiKey: obj.apiKey }]
    const models = Array.isArray(obj.models)
      ? obj.models.filter((m): m is string => typeof m === 'string' && m.length > 0).slice(0, MAX_SLOTS)
      : []
    slots = models.map(model => ({ model, provider: name }))
  }

  return {
    version: 1,
    region: obj.region === 'intl' ? 'intl' : 'cn',
    language: obj.language === 'en' ? 'en' : 'zh',
    providers,
    slots,
    apiKeys: sanitizeStringRecord(obj.apiKeys),
    ...(isNonEmptyRecord(obj.baseUrls) ? { baseUrls: sanitizeStringRecord(obj.baseUrls) } : {}),
    ...(typeof obj.maxTokens === 'number' && Number.isFinite(obj.maxTokens)
      ? { maxTokens: obj.maxTokens }
      : {}),
    ...(typeof obj.exportDir === 'string' && obj.exportDir ? { exportDir: obj.exportDir } : {}),
    ...(typeof obj.autoExport === 'boolean' ? { autoExport: obj.autoExport } : {}),
    ...(typeof obj.autoExportDir === 'string' && obj.autoExportDir
      ? { autoExportDir: obj.autoExportDir }
      : {}),
    ...(typeof obj.answerRange === 'string' && ANSWER_RANGE_PATTERN.test(obj.answerRange)
      ? { answerRange: obj.answerRange }
      : {}),
  }
}

/** 展开路径开头的 ~（TUI 输入不经过 shell，不会自动展开） */
export function expandHome(p: string): string {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2))
  return p
}

function sanitizeStringRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && v) out[k] = v
  }
  return out
}

function isNonEmptyRecord(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length > 0
}

export function loadConfig(): CliConfig | null {
  const file = getConfigPath()
  if (!fs.existsSync(file)) return null
  return parseConfig(fs.readFileSync(file, 'utf-8'))
}

export function saveConfig(config: CliConfig): void {
  const home = getConfigHome()
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
}

/** 槽位不足 3 个时循环补齐到 3（沿用「不足循环复用」语义）；≥3 个按原样使用 */
function cycledSlots(config: CliConfig): CliSlot[] {
  if (config.slots.length === 0) return []
  const count = Math.max(MIN_SLOTS, Math.min(config.slots.length, MAX_SLOTS))
  return Array.from({ length: count }, (_, i) => config.slots[i % config.slots.length])
}

function providerOf(config: CliConfig, slot: CliSlot): CliProvider | undefined {
  return config.providers.find(p => p.name === slot.provider) || config.providers[0]
}

/**
 * 把配置注入 process.env。优先级：真实 env > config.json > 代码默认。
 * 每个槽位注入 LLM_MODEL_X + 其 provider 的 _BASE_URL/_API_KEY（多 provider
 * 的关键通道，region.ts 按槽位重定向）。必须在动态 import 核心模块之前调用。
 */
export function applyConfigToEnv(config: CliConfig): void {
  const setIfAbsent = (key: string, value: string | undefined) => {
    if (value && !process.env[key]) process.env[key] = value
  }
  setIfAbsent('NEXT_PUBLIC_REGION', config.region)
  setIfAbsent('LLM_MAX_TOKENS', config.maxTokens ? String(config.maxTokens) : undefined)
  setIfAbsent('LLM_ANSWER_RANGE', config.answerRange)

  cycledSlots(config).forEach((slot, i) => {
    const X = SLOT_LETTERS[i]
    setIfAbsent(`LLM_MODEL_${X}`, slot.model)
    const provider = providerOf(config, slot)
    if (provider) {
      setIfAbsent(`LLM_MODEL_${X}_BASE_URL`, provider.baseUrl)
      setIfAbsent(`LLM_MODEL_${X}_API_KEY`, provider.apiKey)
    }
  })

  // 全局兜底 = 第一个 provider（getDefaultBaseUrl 等回落路径）
  setIfAbsent('LLM_BASE_URL', config.providers[0]?.baseUrl)
  setIfAbsent('LLM_API_KEY', config.providers[0]?.apiKey)

  for (const [key, value] of Object.entries(config.apiKeys)) setIfAbsent(key, value)
  for (const [key, value] of Object.entries(config.baseUrls || {})) setIfAbsent(key, value)
}

/**
 * 强制把配置写入 process.env（覆盖已有值）。用于运行时改配置（TUI /config），
 * 与启动时的 setIfAbsent 语义相反。region.ts / providers.ts 均为调用时读 env，
 * 覆盖后立即生效。必须清理旧配置残留的槽位级 env（换 provider 后不能泄漏）。
 */
export function applyConfigToEnvForce(config: CliConfig): void {
  if (config.maxTokens) process.env.LLM_MAX_TOKENS = String(config.maxTokens)
  if (config.answerRange) process.env.LLM_ANSWER_RANGE = config.answerRange

  const slots = cycledSlots(config)
  SLOT_LETTERS.forEach((X, i) => {
    const slot = slots[i]
    delete process.env[`LLM_MODEL_${X}_LABEL`]
    if (!slot) {
      delete process.env[`LLM_MODEL_${X}`]
      delete process.env[`LLM_MODEL_${X}_BASE_URL`]
      delete process.env[`LLM_MODEL_${X}_API_KEY`]
      return
    }
    process.env[`LLM_MODEL_${X}`] = slot.model
    const provider = providerOf(config, slot)
    if (provider) {
      process.env[`LLM_MODEL_${X}_BASE_URL`] = provider.baseUrl
      process.env[`LLM_MODEL_${X}_API_KEY`] = provider.apiKey
    } else {
      delete process.env[`LLM_MODEL_${X}_BASE_URL`]
      delete process.env[`LLM_MODEL_${X}_API_KEY`]
    }
  })

  if (config.providers[0]) {
    process.env.LLM_BASE_URL = config.providers[0].baseUrl
    process.env.LLM_API_KEY = config.providers[0].apiKey
  }
}

/** 当前 region 缺失的 API key（env 注入后检查；LLM_API_KEY 对所有模型通用） */
export function missingApiKeys(region: CliRegion): string[] {
  if (process.env.LLM_API_KEY) return []
  return regionKeyEnvs(region).filter(key => !process.env[key])
}

const MODEL_SLOT_ENVS = SLOT_LETTERS.map(X => `LLM_MODEL_${X}`)

// ─── 会话级模型槽位（env 快照与重排，不写盘） ───────────────────

export interface EnvSlot {
  model: string
  label?: string
  baseUrl?: string
  apiKey?: string
}

/** 槽位显示名：显式 label > 模型名尾段 */
export function envSlotLabel(slot: EnvSlot): string {
  return slot.label || slot.model.split('/').pop() || slot.model
}

/** 读取当前 env 槽位快照（LLM_MODEL_A..F，遇缺口截断），含槽位级凭据 */
export function readEnvSlots(): EnvSlot[] {
  const slots: EnvSlot[] = []
  for (const X of SLOT_LETTERS) {
    const model = process.env[`LLM_MODEL_${X}`]
    if (!model) break
    slots.push({
      model,
      ...(process.env[`LLM_MODEL_${X}_LABEL`] ? { label: process.env[`LLM_MODEL_${X}_LABEL`] } : {}),
      ...(process.env[`LLM_MODEL_${X}_BASE_URL`] ? { baseUrl: process.env[`LLM_MODEL_${X}_BASE_URL`] } : {}),
      ...(process.env[`LLM_MODEL_${X}_API_KEY`] ? { apiKey: process.env[`LLM_MODEL_${X}_API_KEY`] } : {}),
    })
  }
  return slots
}

/**
 * 会话级重排：把选中的槽位（有序，顺序 = 角色/列顺序）写回 LLM_MODEL_A..，
 * 不足 3 个循环补齐（roundtable/review 三角色语义），多余槽位 env 清除。
 * 只改 env 不写盘：影响当前进程的后续会话，重启回到配置文件。
 */
export function applyEnvSlots(selection: EnvSlot[]): void {
  if (selection.length === 0) return
  const cycled = Array.from(
    { length: Math.max(MIN_SLOTS, Math.min(selection.length, MAX_SLOTS)) },
    (_, i) => selection[i % selection.length],
  )
  SLOT_LETTERS.forEach((X, i) => {
    const slot = cycled[i]
    const fields: [string, string | undefined][] = [
      [`LLM_MODEL_${X}`, slot?.model],
      [`LLM_MODEL_${X}_LABEL`, slot?.label],
      [`LLM_MODEL_${X}_BASE_URL`, slot?.baseUrl],
      [`LLM_MODEL_${X}_API_KEY`, slot?.apiKey],
    ]
    for (const [key, value] of fields) {
      if (value) process.env[key] = value
      else delete process.env[key]
    }
  })
}

/**
 * 用户只设了部分 LLM_MODEL_A/B/C 时，用已设的值循环补齐前三个 slot
 * （核心 region.ts 按 slot 独立覆盖，补齐在 CLI 层完成）。
 * 槽位级 _BASE_URL/_API_KEY 随模型一并复制。D-F 不参与补齐，
 * 显式设置才生效（且必须从 D 起连续，核心层遇缺口即截断）。
 */
export function normalizeModelEnv(): void {
  const padded = MODEL_SLOT_ENVS.slice(0, MIN_SLOTS)
  const set = padded
    .map((key, i) => (process.env[key] ? i : -1))
    .filter(i => i >= 0)
  if (set.length === 0) return
  padded.forEach((key, i) => {
    if (process.env[key]) return
    const src = padded[set[i % set.length]]
    process.env[key] = process.env[src]
    for (const suffix of ['_BASE_URL', '_API_KEY']) {
      if (!process.env[`${key}${suffix}`] && process.env[`${src}${suffix}`]) {
        process.env[`${key}${suffix}`] = process.env[`${src}${suffix}`]
      }
    }
  })
}

/**
 * 配置是否完整（env 注入后检查）：前三个槽位必须有模型名 + 端点 + key
 * （槽位级或全局级任一满足）；D-F 可选，但设置了就同样要求端点和 key。
 * 完整则直接启动，不进向导。
 */
export function isEnvConfigComplete(): boolean {
  const region: CliRegion = process.env.NEXT_PUBLIC_REGION === 'intl' ? 'intl' : 'cn'
  const legacyKeyEnvs = regionKeyEnvs(region)

  return MODEL_SLOT_ENVS.every((key, i) => {
    if (!process.env[key]) return i >= MIN_SLOTS
    const hasBase = Boolean(process.env[`${key}_BASE_URL`] || process.env.LLM_BASE_URL)
    const legacyKey = legacyKeyEnvs[i]
    const hasKey = Boolean(
      process.env[`${key}_API_KEY`] || process.env.LLM_API_KEY || (legacyKey && process.env[legacyKey]),
    )
    return hasBase && hasKey
  })
}

export function maskKey(value: string): string {
  if (value.length <= 8) return '****'
  return `${value.slice(0, 4)}...${value.slice(-4)}`
}

export function formatConfigForDisplay(config: CliConfig): string {
  const masked = {
    ...config,
    providers: config.providers.map(p => ({ ...p, apiKey: maskKey(p.apiKey) })),
    apiKeys: Object.fromEntries(Object.entries(config.apiKeys).map(([k, v]) => [k, maskKey(v)])),
  }
  return JSON.stringify(masked, null, 2)
}

/** 解析向导输入的模型列表（逗号分隔，最多 6 个） */
export function parseModelList(input: string): string[] {
  return input
    .split(/[,，]/)
    .map(m => m.trim())
    .filter(Boolean)
    .slice(0, MAX_SLOTS)
}

/**
 * readline 降级向导（--plain / 非 TTY）：单 provider 简化流程。
 * 多 provider 请使用 TUI 向导或手工编辑 config.json。
 */
export async function runSetupWizard(existing?: CliConfig | null): Promise<CliConfig> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const askRequired = async (prompt: string, preset?: string): Promise<string> => {
    for (;;) {
      const answer = (await rl.question(prompt)).trim()
      if (answer) return answer
      if (preset) return preset
    }
  }
  try {
    const isZh = (existing?.language || 'zh') === 'zh'
    const first = existing?.providers[0]
    process.stdout.write(
      isZh
        ? '欢迎使用 TrioChat CLI。配置一个 OpenAI 兼容端点（多 provider 请使用 TUI 向导）。\n\n'
        : 'Welcome to TrioChat CLI. Configure an OpenAI-compatible endpoint (use the TUI wizard for multiple providers).\n\n'
    )

    const hint = (value?: string) => (value ? (isZh ? `（回车沿用 ${value}）` : ` (Enter to keep ${value})`) : '')

    const baseUrl = (await askRequired(
      `Base URL${hint(first?.baseUrl)} > `,
      first?.baseUrl,
    )).replace(/\/+$/, '')

    const apiKey = await askRequired(
      `API Key${first?.apiKey ? hint(maskKey(first.apiKey)) : ''} > `,
      first?.apiKey,
    )

    let models: string[] = []
    while (models.length === 0) {
      const existingModels = existing?.slots.map(s => s.model).join(', ')
      const answer = await askRequired(
        isZh
          ? `模型名（1-6 个，逗号分隔）${hint(existingModels)} > `
          : `Model names (1-6, comma separated)${hint(existingModels)} > `,
        existingModels,
      )
      models = parseModelList(answer)
    }

    const langAnswer = await rl.question(
      isZh ? '界面语言 [1] 中文 [2] English (默认 1) > ' : 'UI language [1] 中文 [2] English (default 2) > '
    )
    const language: CliLanguage = langAnswer.trim() === '2' ? 'en' : isZh ? 'zh' : 'en'

    const name = first?.baseUrl === baseUrl && first?.name ? first.name : providerNameFromUrl(baseUrl)
    const config: CliConfig = {
      version: 1,
      region: existing?.region || 'cn',
      language,
      providers: [{ name, baseUrl, apiKey }],
      slots: models.map(model => ({ model, provider: name })),
      apiKeys: existing?.apiKeys || {},
      ...(existing?.baseUrls ? { baseUrls: existing.baseUrls } : {}),
      ...(existing?.maxTokens ? { maxTokens: existing.maxTokens } : {}),
      ...(existing?.exportDir ? { exportDir: existing.exportDir } : {}),
      ...(existing?.autoExport !== undefined ? { autoExport: existing.autoExport } : {}),
      ...(existing?.autoExportDir ? { autoExportDir: existing.autoExportDir } : {}),
      ...(existing?.answerRange ? { answerRange: existing.answerRange } : {}),
    }
    saveConfig(config)
    process.stdout.write(isZh ? `\n配置已写入 ${getConfigPath()}\n\n` : `\nConfig saved to ${getConfigPath()}\n\n`)
    return config
  } finally {
    rl.close()
  }
}
