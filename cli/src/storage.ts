// 本地会话存储：~/.triochat/sessions/*.json
// 文件格式直接复用 Web 端的持久化类型（仅类型导入，无运行时依赖）
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { ConversationMeta, SavedConversation } from '@/lib/session-types'
import { getSessionsDir } from './config'

export interface StoredSession {
  meta: ConversationMeta
  content: SavedConversation
}

export function newConversationMeta(mode: ConversationMeta['mode'], title: string): ConversationMeta {
  const now = Date.now()
  return {
    id: crypto.randomUUID().slice(0, 8),
    mode,
    title: title.slice(0, 60),
    createdAt: now,
    updatedAt: now,
  }
}

function sessionFileName(meta: ConversationMeta): string {
  const date = new Date(meta.createdAt).toISOString().slice(0, 19).replace(/[:]/g, '-')
  return `${date}-${meta.id}.json`
}

export function saveSession(meta: ConversationMeta, content: SavedConversation): string {
  const dir = getSessionsDir()
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, sessionFileName(meta))
  const session: StoredSession = { meta: { ...meta, updatedAt: Date.now() }, content }
  fs.writeFileSync(file, JSON.stringify(session, null, 2) + '\n', { mode: 0o600 })
  return file
}

/** 按更新时间倒序列出会话 */
export function listSessions(): { file: string; meta: ConversationMeta }[] {
  const dir = getSessionsDir()
  if (!fs.existsSync(dir)) return []

  const sessions: { file: string; meta: ConversationMeta }[] = []
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    const file = path.join(dir, name)
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as StoredSession
      if (parsed?.meta?.id && parsed?.meta?.mode) sessions.push({ file, meta: parsed.meta })
    } catch {
      // 跳过损坏文件
    }
  }
  return sessions.sort(
    (a, b) => b.meta.updatedAt - a.meta.updatedAt || b.meta.createdAt - a.meta.createdAt
  )
}

/** target 支持 /list 输出的序号（从 1 开始）或会话 id */
export function loadSession(target: string): StoredSession | null {
  const sessions = listSessions()
  const index = Number.parseInt(target, 10)
  const entry = Number.isInteger(index) && index >= 1 && index <= sessions.length
    ? sessions[index - 1]
    : sessions.find(s => s.meta.id === target)
  if (!entry) return null

  try {
    return JSON.parse(fs.readFileSync(entry.file, 'utf-8')) as StoredSession
  } catch {
    return null
  }
}
