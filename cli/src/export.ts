// SavedConversation → Markdown 落盘（复用 Web 端 exportToMarkdown 纯函数）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { exportToMarkdown } from '@/lib/export'
import type { ConversationMeta, SavedConversation } from '@/lib/session-types'
import { expandHome, loadConfig, type CliConfig } from './config'

/** SavedConversation.participants → frontmatter 用的 label 数组 */
function participantLabels(content: SavedConversation): string[] | undefined {
  return content.participants?.map(p => p.label)
}

export function buildMarkdown(meta: ConversationMeta, content: SavedConversation): string {
  const participants = participantLabels(content)
  if (meta.mode === 'compare') {
    return exportToMarkdown(meta, content.userMessage, [], null, content.compareHistory || [], participants)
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
      undefined,
      participants,
    )
  }
  if (meta.mode === 'solo') {
    return exportToMarkdown(meta, content.userMessage, [], null, undefined, participants, content.soloHistory || [])
  }
  // review
  return exportToMarkdown(meta, content.userMessage, content.messages || [], undefined, undefined, participants)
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

function exportFileSlug(meta: ConversationMeta): string {
  const date = new Date(meta.createdAt).toISOString().slice(0, 10)
  // 除文件系统非法字符外，同时剔除 Obsidian 文件名不支持的 # ^ [ ]
  const title = (meta.title || 'untitled').replace(/[\\/:*?"<>|#^[\]\s]+/g, '-').slice(0, 40)
  return `triochat-${title}-${date}`
}

export function defaultExportPath(meta: ConversationMeta): string {
  return path.join(resolveExportDir(), `${exportFileSlug(meta)}.md`)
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

export const DEFAULT_AUTO_EXPORT_DIR = '~/Documents/TrioChat'

/**
 * 自动导出：会话每次更新时把 Markdown 覆写到 autoExportDir（文件名带会话 id，
 * 稳定覆写、不同会话不互撞）。autoExport 缺省视为开启，false 时返回 null。
 * 目录不可创建/写入失败时抛错，由调用方提示 —— 自动路径不得打断会话，
 * 调用方须自行 catch。
 */
export function autoExportSession(
  config: Pick<CliConfig, 'autoExport' | 'autoExportDir'> | null,
  meta: ConversationMeta,
  content: SavedConversation,
): string | null {
  if (config?.autoExport === false) return null
  const dir = path.resolve(expandHome(config?.autoExportDir || DEFAULT_AUTO_EXPORT_DIR))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${exportFileSlug(meta)}-${meta.id}.md`)
  fs.writeFileSync(file, buildMarkdown(meta, content), 'utf-8')
  return file
}
