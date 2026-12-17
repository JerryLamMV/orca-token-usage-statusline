import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import type { SessionMetrics } from '../protocol.ts'
import { buildSessionMetrics, defaultHomeDir, normalizeModelName, type RawStep } from './common.ts'

const req = createRequire(import.meta.url)

export function defaultDshHome(homeDir = defaultHomeDir(), override?: string): string {
  if (override && override.trim()) return override.trim()
  if (process.env.DSH_HOME && process.env.DSH_HOME.trim()) return process.env.DSH_HOME.trim()
  return path.join(homeDir, '.dsh')
}

function decompressZstd(buf: Buffer): string | null {
  try {
    const z = req('node:zlib') as { zstdDecompressSync?: (b: Buffer) => Buffer }
    if (typeof z.zstdDecompressSync !== 'function') return null
    return z.zstdDecompressSync(buf).toString('utf8')
  } catch {
    return null
  }
}

function readSessionLog(filePath: string): string | null {
  try {
    if (filePath.endsWith('.zstd')) return decompressZstd(fs.readFileSync(filePath))
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

function firstContentText(content: unknown): string {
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

export function parseDshSessionFile(filePath: string, mtimeMs: number): SessionMetrics | null {
  const raw = readSessionLog(filePath)
  if (raw == null) throw Error('无法读取 DSH 日志')

  let sessionId = ''
  let cwd: string | undefined
  let title = ''
  let turnCount = 0
  let since = 0,
    skipped = 0
  let selectedModel: string | undefined
  const stepStartByKey = new Map<string, number>()
  const seenMessageIds = new Set<string>()
  const steps: RawStep[] = []

  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let row: Record<string, unknown>
    try {
      row = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      skipped++
      continue
    }
    const at = typeof row.time === 'number' ? row.time : 0
    const data = (row.data || {}) as Record<string, unknown>

    if (row.type === 'session') {
      if (typeof row.id === 'string' && row.id) sessionId = row.id
      if (typeof row.cwd === 'string' && row.cwd) cwd = row.cwd
      continue
    }

    if (row.type === 'request/context' || row.type === 'model/selection') {
      selectedModel = normalizeModelName(String(data.model || '')) || selectedModel
    }
    if (row.type === 'turn/end') since = 0
    if (row.type === 'turn/start') {
      since = at
      turnCount++
      continue
    }

    if (row.type === 'user/message') {
      if (data.role === 'user' && (data.source as Record<string, unknown> | undefined)?.kind === 'user') {
        if (!title) title = firstContentText(data.content)
      }
      continue
    }

    if (row.type === 'step/start') {
      const turn = Number(data.turn)
      const step = Number(data.step)
      if (Number.isFinite(turn) && Number.isFinite(step) && at) {
        stepStartByKey.set(`${turn}:${step}`, at)
      }
      continue
    }

    if (row.type !== 'assistant/message') continue
    const msg = (data.message || {}) as Record<string, unknown>
    const msgId = typeof msg.id === 'string' ? msg.id : ''
    if (msgId) {
      if (seenMessageIds.has(msgId)) continue
      seenMessageIds.add(msgId)
    }
    const usage = (data.usage || {}) as Record<string, unknown>
    const input = Math.max(0, Number(usage.inputTokens) || 0)
    const cached = Math.max(0, Number(usage.cacheReadTokens) || 0)
    const cacheWrite = Math.max(0, Number(usage.cacheWriteTokens) || 0)
    const output = Math.max(0, Number(usage.outputTokens) || 0)
    if (input + cached + cacheWrite + output <= 0) continue

    const turn = Math.max(1, Number(data.turn) || 0)
    const stepNum = Number(data.step) || 0
    const source = (msg.source || {}) as Record<string, unknown>
    const model = normalizeModelName(String(source.model || '')) || selectedModel
    const stream = Array.isArray(data.stream) ? (data.stream as Array<Record<string, unknown>>) : []
    const firstChunkTime = typeof stream[0]?.time === 'number' ? (stream[0].time as number) : 0
    const startedAt = stepStartByKey.get(`${Number(data.turn)}:${stepNum}`) || firstChunkTime || at
    const ttftMs =
      firstChunkTime && startedAt && firstChunkTime > startedAt ? firstChunkTime - startedAt : null
    const genMs = at && firstChunkTime && at > firstChunkTime ? at - firstChunkTime : null

    steps.push({
      id: msgId || undefined,
      turnIndex: turnCount || turn,
      startedAt,
      endedAt: at || startedAt,
      model,
      input,
      cached,
      cacheWrite,
      output,
      reasoning: 0,
      ttftMs,
      genMs,
      durMs: at > startedAt ? at - startedAt : null,
    })
  }

  if (!sessionId) sessionId = path.basename(path.dirname(filePath))
  if (!turnCount) turnCount = Math.max(0, ...steps.map((s) => s.turnIndex))

  const session = buildSessionMetrics({
    source: 'dsh',
    sessionId,
    title: title || `DSH ${sessionId.replace(/^session-/, '').slice(0, 8)}`,
    cwd,
    updatedAt: mtimeMs,
    running: Date.now() - mtimeMs < 8000,
    turnCount,
    steps,
  })

  if (session) Object.assign(session, { since, skipped })
  return session
}
