import fs from 'node:fs'
import path from 'node:path'
import type { SessionMetrics } from '../protocol.ts'
import { buildSessionMetrics, defaultHomeDir, normalizeModelName, walkFiles, type RawStep } from './common.ts'

export function defaultKimiSessionsRoot(homeDir = defaultHomeDir(), override?: string): string {
  if (override && override.trim()) return override.trim()
  return path.join(homeDir, '.kimi-code', 'sessions')
}

interface KimiState {
  id: string
  cwd?: string
  title?: string
  createdAt?: number
  updatedAt?: number
}

function firstInputText(input: unknown): string {
  if (!Array.isArray(input)) return ''
  for (const part of input) {
    if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
      const t = String((part as Record<string, unknown>).text).trim()
      if (t) return t
    }
  }
  return ''
}

function readKimiState(sessionDir: string): KimiState | null {
  try {
    const raw = fs.readFileSync(path.join(sessionDir, 'state.json'), 'utf8')
    const rec = JSON.parse(raw) as Record<string, unknown>
    if (!rec || typeof rec !== 'object') return null
    return {
      id: typeof rec.id === 'string' && rec.id ? rec.id : path.basename(sessionDir),
      cwd: typeof rec.cwd === 'string' ? rec.cwd : undefined,
      title: typeof rec.title === 'string' ? rec.title : undefined,
      createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : undefined,
      updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : undefined,
    }
  } catch {
    return null
  }
}

export function parseKimiSessionDir(sessionDir: string, mtimeMs: number): SessionMetrics | null {
  // Only the main agent is counted: subagent wire files share the same user turns
  // and would double-count tokens if aggregated alongside main.
  let wirePath = path.join(sessionDir, 'agents', 'main', 'wire.jsonl')
  if (!fs.existsSync(wirePath)) {
    const agentsDir = path.join(sessionDir, 'agents')
    const alt = walkFiles(agentsDir, (p) => path.basename(p) === 'wire.jsonl')
    wirePath = alt[0] || wirePath
  }
  let raw = ''
  try {
    raw = fs.readFileSync(wirePath, 'utf8')
  } catch {
    throw Error('无法读取 Kimi 日志')
  }

  const state = readKimiState(sessionDir)
  const sessionId = state?.id || path.basename(sessionDir)
  const cwd = state?.cwd
  let title = state?.title || ''
  let turnCount = 0,
    skipped = 0
  const seen = new Set<string>()
  let firstPromptText = ''
  const stepBeginByUuid = new Map<string, number>()
  const usageRecords: Array<{ time: number; model?: string }> = []
  const stepEnds: Array<{
    uuid: string
    turnId: string
    ordinal: number
    time: number
    input: number
    cached: number
    cacheWrite: number
    output: number
    ttftMs: number | null
    genMs: number | null
  }> = []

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

    if (row.type === 'turn.prompt') {
      const origin = (row.origin || {}) as Record<string, unknown>
      if (origin.kind === 'user') {
        turnCount++
        if (!firstPromptText) firstPromptText = firstInputText(row.input)
      }
      continue
    }

    if (row.type === 'usage.record') {
      usageRecords.push({
        time: at,
        model: normalizeModelName(String(row.model || '')),
      })
      continue
    }

    if (row.type !== 'context.append_loop_event') continue
    const ev = (row.event || {}) as Record<string, unknown>
    if (ev.type === 'step.begin' && typeof ev.uuid === 'string' && at) {
      stepBeginByUuid.set(ev.uuid, at)
      continue
    }
    if (ev.type !== 'step.end') continue
    if (typeof ev.uuid === 'string' && ev.uuid) {
      if (seen.has(ev.uuid)) continue
      seen.add(ev.uuid)
    }
    const usage = (ev.usage || {}) as Record<string, unknown>
    const ttftRaw = Number(ev.llmFirstTokenLatencyMs ?? NaN)
    const genRaw = Number(ev.llmStreamDurationMs)
    stepEnds.push({
      uuid: String(ev.uuid || ''),
      ordinal: turnCount,
      turnId: String(ev.turnId ?? ''),
      time: at || Number(ev.time) || 0,
      input: Math.max(0, Number(usage.inputOther) || 0),
      cached: Math.max(0, Number(usage.inputCacheRead) || 0),
      cacheWrite: Math.max(0, Number(usage.inputCacheCreation) || 0),
      output: Math.max(0, Number(usage.output) || 0),
      ttftMs: Number.isFinite(ttftRaw) && ttftRaw >= 0 ? ttftRaw : null,
      genMs: Number.isFinite(genRaw) && genRaw > 0 ? genRaw : null,
    })
  }

  // step.end carries usage and latencies but not the model; pair each with the
  // nearest unmatched usage.record in time (they are emitted per model call).
  const usedUsage = new Set<number>()
  const steps: RawStep[] = stepEnds
    .filter((se) => se.input + se.cached + se.cacheWrite + se.output > 0)
    .map((se) => {
      let model: string | undefined
      let bestIdx = -1
      let bestDelta = Infinity
      for (let i = 0; i < usageRecords.length; i++) {
        if (usedUsage.has(i)) continue
        const delta = Math.abs(usageRecords[i].time - se.time)
        if (delta < bestDelta) {
          bestDelta = delta
          bestIdx = i
        }
      }
      if (bestIdx >= 0 && bestDelta <= 20_000) {
        usedUsage.add(bestIdx)
        model = usageRecords[bestIdx].model
      }
      const turnNum = Number(se.turnId)
      const startedAt = stepBeginByUuid.get(se.uuid) || (se.genMs ? se.time - se.genMs : se.time)
      return {
        id: se.uuid || undefined,
        turnIndex: se.ordinal || (Number.isFinite(turnNum) ? turnNum + 1 : 1),
        startedAt,
        endedAt: se.time || startedAt,
        model,
        input: se.input,
        cached: se.cached,
        cacheWrite: se.cacheWrite,
        output: se.output,
        reasoning: 0,
        ttftMs: se.ttftMs,
        genMs: se.genMs,
        durMs: se.time > startedAt ? se.time - startedAt : null,
      }
    })

  if (!turnCount && stepEnds.length) turnCount = 1

  const session = buildSessionMetrics({
    source: 'kimi',
    sessionId,
    title: title || firstPromptText || `Kimi ${sessionId.replace(/^session_/, '').slice(0, 8)}`,
    cwd,
    updatedAt: Math.max(mtimeMs, state?.updatedAt || 0),
    running: Date.now() - mtimeMs < 8000,
    turnCount,
    steps,
  })

  if (session) Object.assign(session, { skipped })
  return session
}
