// SavedConversation → Markdown 落盘（复用 Web 端 exportToMarkdown 纯函数）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { exportToMarkdown } from '@/lib/export'
import type { ConversationMeta, SavedConversation } from '@/lib/session-types'
import { expandHome, loadConfig } from './config'

export function buildMarkdown(meta: ConversationMeta, content: SavedConversation): string {
  if (meta.mode === 'compare') {
    return exportToMarkdown(meta, content.userMessage, [], null, content.compareHistory || [])
  }
  if (meta.mode === 'roundtable') {
    const messages = (content.roundtableHistory || []).map(entry => ({
      speakerId: entry.speakerId,
      speakerLabel: entry.speakerLabel,
      content: entry.content,
      round: entry.round,
    }))
    return exportToMarkdown(
      meta,
      content.originalQuestion || content.userMessage,
      messages,
      content.conclusion ?? null,
    )
  }
  // review
  return exportToMarkdown(meta, content.userMessage, content.messages || [])
}

/**
 * 默认导出目录：config.exportDir（支持 ~，自动创建）→ ~/Downloads（存在时）→ cwd
 */
export function resolveExportDir(): string {
  const configured = loadConfig()?.exportDir
  if (configured) {
    const dir = path.resolve(expandHome(configured))
    try {
      fs.mkdirSync(dir, { recursive: true })
      return dir
    } catch {
      // 配置目录不可创建时退回默认链
    }
  }
  const downloads = path.join(os.homedir(), 'Downloads')
  if (fs.existsSync(downloads)) return downloads
  return process.cwd()
}

export function defaultExportPath(meta: ConversationMeta): string {
  const date = new Date(meta.createdAt).toISOString().slice(0, 10)
  const title = (meta.title || 'untitled').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40)
  return path.join(resolveExportDir(), `triochat-${title}-${date}.md`)
}

export function exportSessionToFile(
  meta: ConversationMeta,
  content: SavedConversation,
  targetPath?: string,
): string {
  const file = targetPath ? path.resolve(expandHome(targetPath)) : defaultExportPath(meta)
  fs.writeFileSync(file, buildMarkdown(meta, content), 'utf-8')
  return file
}
