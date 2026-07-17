// 自定义 prompt：~/.triochat/prompts/<key>.md → LLM_PROMPT_<KEY> env。
// 真实 env 优先于文件；文件内容整体替换该角色的默认 system prompt
//（包括默认里的篇幅指令）。roundtable 的互相引用协议在 orchestrator
// 层追加，不受覆盖影响。
// 与 config.ts 同理，本文件不得 import 核心模块（env 注入前运行）；
// env 名映射与 src/lib/modes/prompt-overrides.ts 保持一致（有一致性测试）。
import fs from 'node:fs'
import path from 'node:path'
import { getConfigHome } from './config'

export const PROMPT_KEYS = [
  'compare',
  'roundtable.advocate',
  'roundtable.critic',
  'roundtable.synthesizer',
  'review.generator',
  'review.reviewer',
  'solo',
] as const

export type PromptKey = (typeof PROMPT_KEYS)[number]

export function getPromptsDir(): string {
  return path.join(getConfigHome(), 'prompts')
}

export function promptFilePath(key: PromptKey): string {
  return path.join(getPromptsDir(), `${key}.md`)
}

/** key → env 名：roundtable.advocate → LLM_PROMPT_ROUNDTABLE_ADVOCATE */
export function promptEnvName(key: PromptKey): string {
  return `LLM_PROMPT_${key.toUpperCase().replace(/\./g, '_')}`
}

export interface PromptStatus {
  key: PromptKey
  file: string
  /** env = 真实环境变量覆盖；file = prompts 目录自定义；default = 内置默认 */
  source: 'env' | 'file' | 'default'
}

/** 每个角色 prompt 的当前来源（env > 文件 > 内置默认） */
export function promptStatuses(): PromptStatus[] {
  return PROMPT_KEYS.map(key => {
    const file = promptFilePath(key)
    const source = process.env[promptEnvName(key)]?.trim()
      ? ('env' as const)
      : fileContent(file)
        ? ('file' as const)
        : ('default' as const)
    return { key, file, source }
  })
}

function fileContent(file: string): string | null {
  try {
    const content = fs.readFileSync(file, 'utf-8').trim()
    return content || null
  } catch {
    return null
  }
}

/** 把 prompts 目录中的自定义文件注入 env（已设的真实 env 优先）。空文件忽略 */
export function applyPromptFilesToEnv(): void {
  for (const key of PROMPT_KEYS) {
    const envName = promptEnvName(key)
    if (process.env[envName]) continue
    const content = fileContent(promptFilePath(key))
    if (content) process.env[envName] = content
  }
}

/** 用默认 prompt 内容生成缺失的文件（不覆盖已有文件）。返回新写入的路径 */
export function scaffoldPromptFiles(defaults: Record<PromptKey, string>): string[] {
  fs.mkdirSync(getPromptsDir(), { recursive: true })
  const written: string[] = []
  for (const key of PROMPT_KEYS) {
    const file = promptFilePath(key)
    if (fs.existsSync(file)) continue
    fs.writeFileSync(file, defaults[key].trimEnd() + '\n')
    written.push(file)
  }
  return written
}
