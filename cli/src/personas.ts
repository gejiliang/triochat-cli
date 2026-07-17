// 角色库文件层：~/.triochat/personas/<name>.md（TRIOCHAT_HOME 跟随）。
// user 目录与内置角色库合并，用户同名（按显示名）覆盖内置。
// 与 config.ts 同理，本文件不 import 任何在 env 注入前运行的核心模块——
// 但 @/lib/personas 是纯数据模块（不读 env），可以 import。
import fs from 'node:fs'
import path from 'node:path'
import { BUILTIN_PERSONAS, type Persona } from '@/lib/personas'
import { getConfigHome } from './config'

export function getPersonasDir(): string {
  return path.join(getConfigHome(), 'personas')
}

/** 文件名 → slug id：非字母数字（含中文）之外的字符归一为连字符 */
function slugify(name: string): string {
  const slug = name.trim().toLowerCase().replace(/\s+/g, '-')
  return slug || 'persona'
}

/** 从文件内容解析角色：description = 首行截 40 字，systemPrompt = 全文（去首尾空白） */
export function personaFromContent(name: string, content: string): Persona {
  const systemPrompt = content.trim()
  const firstLine = systemPrompt.split('\n')[0]?.trim() || name
  return {
    id: slugify(name),
    name,
    description: firstLine.slice(0, 40),
    systemPrompt,
  }
}

/** 内置 10 个 + 用户目录角色合并；用户角色与内置角色显示名相同时覆盖内置 */
export function listPersonas(): Persona[] {
  const dir = getPersonasDir()
  const userPersonas: Persona[] = []
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.md')) continue
      const name = file.slice(0, -3)
      let content: string
      try {
        content = fs.readFileSync(path.join(dir, file), 'utf-8')
      } catch {
        continue
      }
      if (!content.trim()) continue // 空文件忽略
      userPersonas.push(personaFromContent(name, content))
    }
  }
  const userNames = new Set(userPersonas.map(p => p.name))
  const builtins = BUILTIN_PERSONAS.filter(p => !userNames.has(p.name))
  return [...builtins, ...userPersonas]
}

/** 落盘新角色（同名覆盖），返回文件路径 */
export function savePersona(name: string, prompt: string): string {
  const dir = getPersonasDir()
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${name}.md`)
  fs.writeFileSync(file, prompt.trimEnd() + '\n', { mode: 0o600 })
  return file
}
