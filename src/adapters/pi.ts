import fs from 'node:fs'
import path from 'node:path'
import type { SessionMetrics } from '../protocol.ts'
import {
  buildSessionMetrics,
  defaultHomeDir,
  normalizeModelName,
  parseIsoMs,
  type RawStep,
} from './common.ts'

export function defaultPiSessionsRoot(homeDir = defaultHomeDir(), override?: string): string {
  if (override && override.trim()) return override.trim()
  return path.join(homeDir, '.pi', 'agent', 'sessions')
}

function firstText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  for (const part of content) {
    if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
      const t = String((part as Record<string, unknown>).text).trim()
      if (t) return t
    }
  }
  return ''
}

export function parsePiFile(filePath: string, mtimeMs: number): SessionMetrics | null {
  let raw = ''
  try {
    raw = fs.readFileSync(filePath, 'utf8')
  } catch {
    throw Error('无法读取 pi 日志')
  }

  let sessionId = path.basename(filePath, '.jsonl')
  let cwd: string | undefined
  let title = ''
  let turnCount = 0,
    skipped = 0
  const seen = new Set<string>()
  let model: string | undefined
  let prevUserTs = 0
  const steps: RawStep[] = []

  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let entry: Record<string, unknown>
    try {
      entry = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      skipped++
      continue
    }

    if (entry.type === 'session' && typeof entry.cwd === 'string' && entry.cwd) {
      if (typeof entry.id === 'string') sessionId = entry.id
      cwd = entry.cwd
      continue
    }
    if (entry.type !== 'message') continue
    const msg = entry.message as Record<string, unknown> | undefined
    if (!msg) continue
    const role = String(msg.role || '')
    const at = parseIsoMs(msg.timestamp) || parseIsoMs(entry.timestamp)

    if (role === 'user' || role === 'synthetic') {
      turnCount++
      if (!title) {
        const txt = firstText(msg.content)
        if (txt) title = txt
      }
      if (at) prevUserTs = at
      continue
    }
    if (role !== 'assistant') continue
    if (typeof entry.id === 'string' && entry.id) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
    }

    const usage = (msg.usage || {}) as Record<string, unknown>
    const mModel = normalizeModelName(String(msg.model || ''))
    if (mModel) model = mModel
    const output = Math.max(0, Number(usage.output || 0))
    const reasoning = Math.max(0, Number(usage.reasoning || 0))
    const input = Math.max(0, Number(usage.input || 0))
    const cached = Math.max(0, Number(usage.cacheRead || usage.cache_read || 0))
    const cacheWrite = Math.max(0, Number(usage.cacheWrite || usage.cache_write || 0))
    const durMs = typeof msg.durationMs === 'number' && msg.durationMs > 0 ? msg.durationMs : null

    if (input + cached + cacheWrite + output > 0) {
      steps.push({
        id: typeof entry.id === 'string' ? entry.id : undefined,
        turnIndex: Math.max(1, turnCount),
        startedAt: prevUserTs || at,
        endedAt: at,
        model: mModel,
        input,
        cached,
        cacheWrite,
        output,
        reasoning,
        ttftMs: null,
        durMs,
      })
    }
  }

  const session = buildSessionMetrics({
    source: 'pi',
    sessionId,
    title: title || `pi ${sessionId.slice(0, 8)}`,
    cwd,
    model,
    updatedAt: mtimeMs,
    running: Date.now() - mtimeMs < 8000,
    turnCount,
    steps,
  })

  if (session) Object.assign(session, { skipped })
  return session
}
