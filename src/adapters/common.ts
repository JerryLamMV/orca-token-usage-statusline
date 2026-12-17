import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SessionMetrics } from '../protocol.ts'
export interface RawStep {
  id?: string
  turnIndex: number
  startedAt: number
  endedAt: number
  model?: string
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  ttftMs?: number | null
  durMs?: number | null
  genMs?: number | null
  live?: boolean
}

export function defaultHomeDir(): string {
  return os.homedir()
}

export function orcaAppDataRoots(homeDir = defaultHomeDir()): string[] {
  const roots: string[] = []
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming')
    roots.push(path.join(appData, 'orca'))
  } else if (process.platform === 'darwin') {
    roots.push(path.join(homeDir, 'Library', 'Application Support', 'orca'))
  } else {
    roots.push(path.join(process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), 'orca'))
  }
  return [...new Set(roots)]
}

export function statSafe(p: string): fs.Stats | null {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

export function walkFiles(dir: string, pred: (fullPath: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walkFiles(full, pred, out)
    else if (ent.isFile() && pred(full)) out.push(full)
  }
  return out
}

export function parseIsoMs(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v > 1e12 ? Math.round(v) : Math.round(v * 1000)
  }
  if (typeof v === 'string' && v) {
    const t = Date.parse(v)
    if (Number.isFinite(t)) return t
  }
  return 0
}

export function normFsPath(p?: string | null): string {
  let s = (p || '').replace(/^file:\/\//i, '')
  try {
    if (/%[0-9a-f]{2}/i.test(s)) s = decodeURIComponent(s)
  } catch {
    /* keep raw string */
  }
  const result = s
    .replace(/^\/([A-Za-z]:\/)/, '$1')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
  return process.platform === 'win32' || /^[A-Za-z]:/.test(result) ? result.toLowerCase() : result
}

export function isPathInside(target?: string | null, root?: string | null): boolean {
  const t = normFsPath(target)
  const r = normFsPath(root)
  if (!t || !r) return false
  return t === r || t.startsWith(`${r}/`)
}

export function normalizeModelName(raw?: string | null): string | undefined {
  let m = String(raw || '').trim()
  if (!m || m === '<synthetic>' || m === 'unknown') return undefined
  m = m
    .replace(/\[\d+[km]\]$/i, '')
    .replace(/:(free|beta|latest)$/i, '')
    .replace(/@[a-z0-9-]+$/i, '')
  m = m.replace(/-\d{4}-\d{2}-\d{2}$/, '').replace(/-20\d{6}$/, '')
  return m
}

export function cleanTitle(raw?: string | null, fallback = '未命名会话'): string {
  const s = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return fallback
  return s.length > 48 ? `${s.slice(0, 47)}…` : s
}

export function buildSessionMetrics(data: Omit<SessionMetrics, 'key'>): SessionMetrics | null {
  if (!data.turnCount && !data.steps.length) return null
  return {
    ...data,
    model: data.model || data.steps.at(-1)?.model,
    key: data.source + ':' + data.sessionId,
    title: cleanTitle(data.title),
  }
}
