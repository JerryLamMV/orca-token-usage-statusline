import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { defaultHomeDir, orcaAppDataRoots, walkFiles, normFsPath, isPathInside } from './adapters/common.ts'
import { reader } from './adapters/transcripts.js'
import { defaultDshHome, parseDshSessionFile } from './adapters/dsh.ts'
import { defaultKimiSessionsRoot, parseKimiSessionDir } from './adapters/kimi.ts'
import { defaultPiSessionsRoot, parsePiFile } from './adapters/pi.ts'
import { workspaceLookupKeys, normalizeNativeIdVariants, loadOrcaDomainIndex } from './orca-domain.ts'

export const sources = ['codex', 'kimi', 'pi', 'dsh']
export const keyOf = (s) => s.source + ':' + s.sessionId
export function projectKey(s) {
  return s?.project || normFsPath(s?.cwd) || (s ? 'unknown/' + s.key : '')
}
export function rootsFor(cfg, home, app) {
  return {
    codex: cfg.codexPath
      ? [cfg.codexPath]
      : [
          path.join(home, '.codex', 'sessions'),
          ...app.flatMap((base) =>
            ['home/sessions', 'sessions'].map((d) => path.join(base, 'codex-runtime-home', d)),
          ),
        ],
    kimi: [defaultKimiSessionsRoot(home, cfg.kimiPath)],
    pi: [defaultPiSessionsRoot(home, cfg.piPath)],
    dsh: [path.join(defaultDshHome(home, cfg.dshPath), 'sessions')],
  }
}
const eligible = {
  codex: (f) => f.endsWith('.jsonl'),
  pi: (f) => f.endsWith('.jsonl'),
  kimi: (f) => path.basename(f) === 'wire.jsonl' && path.basename(path.dirname(f)) === 'main',
  dsh: (f) => /^session(\.v\d+)?\.jsonl(\.zstd)?$/.test(path.basename(f)),
}
function merge(parts) {
  parts.sort((a, b) => b.updatedAt - a.updatedAt)
  const current = parts.find((p) => !p.archived) || parts[0],
    key = keyOf(current)
  const data = {
    ...current,
    key,
    title: current.title || current.source + ' · ' + current.sessionId.slice(0, 12),
  }
  if (parts.length === 1) return data
  // Rollout copies and continuations can share a thread. Keep each request once.
  const unique = new Map()
  for (const p of parts)
    for (const step of p.steps) {
      const id = step.id || [step.endedAt, step.input, step.cached, step.output, step.model].join('/')
      if (!unique.has(id)) unique.set(id, step)
    }
  const turns = new Map()
  data.steps = [...unique.values()]
    .sort((a, b) => a.endedAt - b.endedAt)
    .map((r) => {
      const id = r.turnId || r.turnIndex
      if (!turns.has(id)) turns.set(id, turns.size + 1)
      return { ...r, turnIndex: turns.get(id) }
    })
  data.turnCount = Math.max(
    data.turnCount,
    turns.size + (current.turnCount > (current.steps.at(-1)?.turnIndex || 0) ? 1 : 0),
  )
  return data
}
export function relate(sessions, workspaces = []) {
  const roots = [...new Set(workspaces.map((w) => normFsPath(w.path)).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  )
  const byKey = new Map(sessions.map((s) => [s.key, s]))
  for (const s of sessions) {
    let root = s
    const visited = new Set()
    while (root.parent && !visited.has(root.key)) {
      visited.add(root.key)
      const parent = byKey.get(root.source + ':' + root.parent)
      if (!parent) break
      root = parent
    }
    s.root = root.key
    s.project = roots.find((r) => isPathInside(root.cwd, r)) || normFsPath(root.cwd) || 'unknown/' + root.key
    if (root !== s) {
      const turn = s.steps[0]?.rootTurn
      s.parentTurn =
        (turn && root.steps.find((r) => r.turnId === turn)?.turnIndex) ||
        root.steps.findLast((r) => r.startedAt <= s.steps[0]?.startedAt)?.turnIndex ||
        root.turnCount
    }
  }
  return sessions
}

// Persist only accounting fields. Display titles may come from user prompts and stay in memory.
function serialize(s) {
  const { source, sessionId, parent, cwd, model, updatedAt, turnCount, steps, since, skipped, alias } = s
  return JSON.stringify({
    source,
    sessionId,
    parent,
    cwd,
    model,
    updatedAt,
    turnCount,
    steps,
    since,
    skipped,
    alias,
  })
}
export function createIndex(file, home = defaultHomeDir(), app = orcaAppDataRoots(home)) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  db.exec(
    'PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS segments (id TEXT PRIMARY KEY,sig TEXT NOT NULL,payload TEXT NOT NULL)',
  )
  const put = db.prepare('INSERT OR REPLACE INTO segments VALUES(?,?,?)')
  const cache = new Map(
    db
      .prepare('SELECT * FROM segments')
      .all()
      .map((x) => [x.id, { sig: x.sig, s: JSON.parse(x.payload) }]),
  )
  let read = reader(),
    revision = 0
  function scan(cfg = {}, force = false) {
    const roots = rootsFor(cfg, home, app),
      present = new Set(),
      files = new Set(),
      failures = [],
      pending = []
    if (force) read = reader()
    for (const source of sources) {
      if (cfg[source] === false) continue
      for (const dir of new Set(roots[source])) {
        if (!dir || !path.isAbsolute(dir) || /^[\\/]{2}/.test(dir)) continue
        for (const f of walkFiles(dir, eligible[source])) {
          const id = createHash('sha256')
            .update(source + ':' + normFsPath(f))
            .digest('hex')
          if (present.has(id)) continue
          present.add(id)
          files.add(f)
          try {
            const st = fs.statSync(f)
            const kd = source === 'kimi' ? path.resolve(f, '../../..') : null
            const sig = [
              4,
              st.size,
              st.mtimeMs,
              st.ino,
              kd && fs.statSync(path.join(kd, 'state.json'), { throwIfNoEntry: false })?.mtimeMs,
            ].join('/')
            if (!force && cache.get(id)?.sig === sig) continue
            const s =
              source === 'codex'
                ? read.read(source, f, st)
                : source === 'kimi'
                  ? parseKimiSessionDir(kd, st.mtimeMs)
                  : source === 'dsh'
                    ? parseDshSessionFile(f, st.mtimeMs)
                    : parsePiFile(f, st.mtimeMs)
            if (!s || (!s.steps.length && !s.turnCount)) {
              continue
            }
            if (source === 'pi') s.alias = path.basename(f, '.jsonl')
            pending.push({ s, id, sig })
          } catch {
            failures.push(source)
          }
        }
      }
    }
    read.prune(files)
    if (pending.length) {
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const x of pending) put.run(x.id, x.sig, serialize(x.s))
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
      for (const x of pending) cache.set(x.id, x)
      revision++
    }
    const groups = new Map()
    for (const [id, { s }] of cache) {
      if (cfg[s.source] === false) continue
      const key = keyOf(s)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push({ ...s, archived: !present.has(id) })
    }
    const sessions = Array.from(groups.values(), merge).sort((a, b) => b.updatedAt - a.updatedAt)
    return {
      sessions,
      files: files.size,
      failures,
      revision,
      skipped: sessions.reduce((n, s) => n + (s.skipped || 0), 0),
    }
  }
  function clear() {
    db.exec('DELETE FROM segments; PRAGMA wal_checkpoint(TRUNCATE)')
    cache.clear()
    read = reader()
    revision++
  }
  return { scan, clear, close: () => db.close() }
}

function variants(id) {
  return normalizeNativeIdVariants(id)
}
export function choose(sessions, workspace, agents = [], pinned, index) {
  const local = sessions.filter((s) => !s.parent && !s.archived)
  const match = (ids, source) => {
    const keys = new Set(ids.flatMap(variants))
    const hits = local.filter(
      (s) =>
        (!source || s.source === source) &&
        [s.sessionId, s.alias].filter(Boolean).some((id) => keys.has(id.toLowerCase())),
    )
    return hits.length === 1 ? hits[0] : null
  }
  const pick = (s, mode = 'auto') => (s ? { active: s, mode } : { active: null, mode: 'unknown' })
  const recordHit = (record) => {
    for (const id of record.nativeIds) {
      const hit = match([id], sources.includes(record.provider) ? record.provider : null)
      if (hit) return hit
    }
    return null
  }
  const working = agents.filter((a) => a.state === 'working' && a.sessionId)
  const pickWorking = () => {
    if (working.length !== 1) return null
    return match([working[0].sessionId])
  }
  const pickRecentOpen = () => {
    if (!index) return null
    for (const key of workspaceLookupKeys(workspace.id)) {
      const list = index.recordsByWorkspaceKey.get(key) || []
      let best = null
      for (const r of list) {
        const at = Number(r.lastActivityAt) || 0
        if (!r.nativeIds.length || at <= 0) continue
        if (index.openTabSessionIds && !index.openTabSessionIds.has(r.orcaSessionId.toLowerCase())) continue
        if (!best || at > (Number(best.lastActivityAt) || 0)) best = r
      }
      if (!best) continue
      const hit = recordHit(best)
      if (hit) return hit
    }
    return null
  }
  if (!workspace || workspace.remote) return pick(null)
  if (pinned)
    return pick(
      local.find((s) => s.key === pinned),
      'pinned',
    )
  if (workspace.focus) {
    const hit = match([workspace.focus])
    if (hit) return pick(hit)
  }
  if (!index) {
    try {
      index = loadOrcaDomainIndex()
    } catch {}
  }
  if (index)
    for (const key of workspaceLookupKeys(workspace.id)) {
      const active = workspace.focus?.toLowerCase() || index.activeOrcaSessionByWorkspaceKey.get(key)
      if (!active) continue
      const list = index.recordsByWorkspaceKey.get(key) || []
      const record = list.find((r) => r.orcaSessionId.toLowerCase() === active)
      if (!record) continue
      if (!record.nativeIds.length) return { active: null, mode: 'empty' }
      let hit = recordHit(record)
      // Orca flushes the active-tab snapshot lazily, so it can keep pointing at an
      // older open tab after the person switched to another session in this workspace.
      // Prefer an open session whose activity is clearly newer than the snapshot's tab.
      const base = Number(record.lastActivityAt) || 0
      if (base > 0) {
        let newer = null
        for (const r of list) {
          if (r === record) continue
          if (index.openTabSessionIds && !index.openTabSessionIds.has(r.orcaSessionId.toLowerCase())) continue
          const at = Number(r.lastActivityAt) || 0
          if (at > base + 5000 && (!newer || at > (Number(newer.lastActivityAt) || 0))) newer = r
        }
        if (newer) {
          const newerHit = recordHit(newer)
          if (newerHit) hit = newerHit
        }
      }
      if (hit) return pick(hit)
      const activeWork = pickWorking()
      if (activeWork) return pick(activeWork)
      break
    }
  const activeWork = pickWorking()
  if (activeWork) return pick(activeWork)
  const recentOpen = pickRecentOpen()
  if (recentOpen) return pick(recentOpen)
  if (
    !workspace.focus &&
    agents.length === 1 &&
    agents[0].sessionId &&
    !workspace.shared &&
    workspace.terminalCount === 1
  )
    return pick(match([agents[0].sessionId]))
  return pick(null)
}
