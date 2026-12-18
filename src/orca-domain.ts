import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { defaultHomeDir, orcaAppDataRoots, statSafe } from './adapters/common.ts'

const req = createRequire(import.meta.url)

export interface OrcaDomainSessionRecord {
  orcaSessionId: string
  workspaceId: string
  provider: string
  adoptedNativeId: string | null
  nativeIds: string[]
  lastActivityAt: number
}

export interface OrcaDomainIndex {
  recordsByWorkspaceKey: Map<string, OrcaDomainSessionRecord[]>
  activeOrcaSessionByWorkspaceKey: Map<string, string>
  openTabSessionIds: Set<string>
}

export function normalizeNativeIdVariants(raw?: string | null): string[] {
  if (!raw || typeof raw !== 'string') return []
  const trimmed = raw.trim()
  if (!trimmed) return []
  const out = new Set<string>()
  out.add(trimmed.toLowerCase())
  // pi stores full .jsonl file paths in adopted_native_id while pi adapter uses basename without .jsonl
  if (/\.jsonl$/i.test(trimmed)) {
    const base = path
      .basename(trimmed)
      .replace(/\.jsonl$/i, '')
      .toLowerCase()
    if (base) {
      out.add(base)
      // Codex can store a rollout file path as Orca's native ID, while the
      // adapter exposes the thread UUID from session_meta. Match that UUID
      // embedded at the end of rollout-<timestamp>-<thread-id>.jsonl.
      const codexRolloutId = base.match(
        /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,
      )
      if (codexRolloutId?.[1]) out.add(codexRolloutId[1].toLowerCase())
    }
  }
  return [...out]
}

/**
 * Generates canonical lookup keys for an Orca workspaceId so that
 * `repoId::path::workspace:<uuid>`, `wt2:local:<uuid>`, and `folder:<uuid>`
 * all resolve to the same workspace cleanly.
 */
export function workspaceLookupKeys(workspaceId?: string | null): string[] {
  if (!workspaceId || typeof workspaceId !== 'string') return []
  const trimmed = workspaceId.trim()
  if (!trimmed) return []
  const keys = new Set<string>()
  const low = trimmed.toLowerCase()
  keys.add(low)

  // workspace.readContext and workspace.list use `identity:` prefixed ids
  // (e.g. `identity:wt2:local:<uuid>`); normalize them alongside the plain forms.
  const plain = low.replace(/^(?:identity|worktree):/, '')
  if (plain !== low) keys.add(plain)

  // Match `...::workspace:<uuid>` <-> `wt2:local:<uuid>`
  const wsTail = plain.match(/::workspace:([0-9a-f-]{8,})$/i)
  if (wsTail?.[1]) keys.add(`wsuuid:${wsTail[1]}`)

  const wt2 = plain.match(/^wt2:[^:]+:([0-9a-f-]{8,})$/i)
  if (wt2?.[1]) keys.add(`wsuuid:${wt2[1]}`)

  const folder = plain.match(/^folder:([0-9a-f-]{8,})$/i)
  if (folder?.[1]) keys.add(`folder:${folder[1]}`)

  return [...keys]
}

function dbSig(dbPath: string): string {
  const mainSt = statSafe(dbPath)
  if (!mainSt) return ''
  const walSt = statSafe(`${dbPath}-wal`)
  return `${mainSt.size}:${Math.round(mainSt.mtimeMs)}:${walSt?.size || 0}:${Math.round(walSt?.mtimeMs || 0)}`
}

let cachedIndex: { sig: string; index: OrcaDomainIndex } | null = null

function readProfileTabHints(appRoot: string): {
  aliasKeysByCanonical: Map<string, string[]>
  activeOrcaSessionByWsKey: Map<string, string>
  mtimeMs: number
} {
  const aliasKeysByCanonical = new Map<string, string[]>()
  const activeOrcaSessionByWsKey = new Map<string, string>()

  const psPath = path.join(appRoot, 'profiles', 'local-default', 'profile-state.db')
  const psMtimeMs = statSafe(psPath)?.mtimeMs || 0
  if (!fs.existsSync(psPath)) return { aliasKeysByCanonical, activeOrcaSessionByWsKey, mtimeMs: 0 }

  try {
    const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (p: string, o: object) => any }
    const db = new DatabaseSync(psPath, { open: true, readOnly: true })
    try {
      const aliasRow = db
        .prepare("SELECT payload FROM profile_state_documents WHERE domain = 'worktreeIdentityAliases'")
        .get() as { payload?: string } | undefined
      if (aliasRow?.payload) {
        const parsed = JSON.parse(aliasRow.payload) as Record<string, unknown>
        for (const [rawKey, rawAliases] of Object.entries(parsed)) {
          const canonical = rawKey.replace(/^[^|]+\|/, '')
          const list: string[] = []
          if (Array.isArray(rawAliases)) {
            for (const a of rawAliases) {
              if (typeof a === 'string' && a.trim()) list.push(a.trim())
            }
          }
          if (canonical && list.length) {
            aliasKeysByCanonical.set(canonical.toLowerCase(), list)
          }
        }
      }

      const wsRow = db
        .prepare("SELECT payload FROM profile_state_documents WHERE domain = 'workspaceSession'")
        .get() as { payload?: string } | undefined
      if (wsRow?.payload) {
        const ws = JSON.parse(wsRow.payload) as {
          tabGroups?: Record<string, Array<{ activeTabId?: string | null }>>
          activeGroupIdByWorktree?: Record<string, string | null>
        }
        const tabGroups = ws.tabGroups || {}
        const activeGroups = ws.activeGroupIdByWorktree || {}
        for (const [wsId, groups] of Object.entries(tabGroups)) {
          if (!Array.isArray(groups) || !groups.length) continue
          const activeGroupId = activeGroups[wsId]
          const grp = (activeGroupId ? groups.find((g: any) => g?.id === activeGroupId) : null) || groups[0]
          const activeTabId = typeof grp?.activeTabId === 'string' ? grp.activeTabId : ''
          const m = activeTabId.match(/^structured-agent-session-([0-9a-f-]{8,})$/i)
          if (m?.[1]) {
            const orcaSid = m[1].toLowerCase()
            for (const k of workspaceLookupKeys(wsId)) {
              activeOrcaSessionByWsKey.set(k, orcaSid)
            }
            const aliases = aliasKeysByCanonical.get(wsId.toLowerCase()) || []
            for (const a of aliases) {
              for (const k of workspaceLookupKeys(a)) {
                activeOrcaSessionByWsKey.set(k, orcaSid)
              }
            }
          }
        }
      }
    } finally {
      db.close()
    }
  } catch {
    /* best-effort profile-state read */
  }

  return { aliasKeysByCanonical, activeOrcaSessionByWsKey, mtimeMs: psMtimeMs }
}

/**
 * Orca flushes the profile-state database lazily (often only when the app idles or quits),
 * so a recorded `activeTabId` can keep pointing at a session that was closed hours ago while
 * another agent keeps working in the same workspace. Such a stale pin would win over the
 * genuinely newest session in `pickActiveSession()`, making the status bar stick to an agent
 * the user already left.
 *
 * A pin is only trusted when either
 *  - the session is still listed in `agent_session_tabs` (live tab order), or
 *  - the profile-state snapshot was written after that workspace's newest activity,
 *    i.e. the snapshot cannot be missing a newer session.
 */
export function pruneStaleActiveTabs(
  recordsByWorkspaceKey: Map<string, OrcaDomainSessionRecord[]>,
  activeOrcaSessionByWorkspaceKey: Map<string, string>,
  openTabSessionIds: Set<string>,
  profileStateMtimeMs: number,
): void {
  for (const [wsKey, activeId] of [...activeOrcaSessionByWorkspaceKey]) {
    const list = recordsByWorkspaceKey.get(wsKey)
    if (!list?.length) continue
    const pinned = list.find((r) => r.orcaSessionId.toLowerCase() === activeId)
    if (!pinned) continue
    const newestActivity = list.reduce((max, r) => Math.max(max, r.lastActivityAt), 0)
    const stillOpen = openTabSessionIds.has(activeId)
    const snapshotFresh = profileStateMtimeMs >= newestActivity && newestActivity > 0
    if (!stillOpen && !snapshotFresh) activeOrcaSessionByWorkspaceKey.delete(wsKey)
  }
}

export function loadOrcaDomainIndex(homeDir = defaultHomeDir()): OrcaDomainIndex {
  const roots = orcaAppDataRoots(homeDir)
  const sigParts: string[] = []
  for (const r of roots) {
    sigParts.push(dbSig(path.join(r, 'agent-session-domain.db')))
    sigParts.push(dbSig(path.join(r, 'profiles', 'local-default', 'profile-state.db')))
  }
  const sig = sigParts.join('|')
  if (cachedIndex && cachedIndex.sig === sig) return cachedIndex.index

  const recordsByWorkspaceKey = new Map<string, OrcaDomainSessionRecord[]>()
  const activeOrcaSessionByWorkspaceKey = new Map<string, string>()
  const openTabSessionIds = new Set<string>()
  let profileStateMtimeMs = 0

  const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (p: string, o: object) => any }

  for (const appRoot of roots) {
    const {
      aliasKeysByCanonical,
      activeOrcaSessionByWsKey,
      mtimeMs: psMtimeMs,
    } = readProfileTabHints(appRoot)
    profileStateMtimeMs = Math.max(profileStateMtimeMs, psMtimeMs)
    for (const [k, v] of activeOrcaSessionByWsKey) {
      activeOrcaSessionByWorkspaceKey.set(k, v)
    }

    const domPath = path.join(appRoot, 'agent-session-domain.db')
    if (!fs.existsSync(domPath)) continue

    try {
      const db = new DatabaseSync(domPath, { open: true, readOnly: true })
      try {
        const rows = db
          .prepare(
            `SELECT
              r.session_id AS session_id,
              r.adopted_native_id AS adopted_native_id,
              r.record_json AS record_json,
              j.workspace_id AS journal_ws_id,
              j.last_activity_at AS journal_last_activity
            FROM agent_session_records r
            LEFT JOIN journal_chat_state j ON j.session_id = r.session_id`,
          )
          .all() as Array<{
          session_id: string
          adopted_native_id: string | null
          record_json: string
          journal_ws_id: string | null
          journal_last_activity: number | null
        }>

        // Live tab order. Missing on older Orca builds, hence the optional read.
        try {
          const tabRows = db.prepare('SELECT session_id FROM agent_session_tabs').all() as Array<{
            session_id: string
          }>
          for (const t of tabRows) {
            if (typeof t?.session_id === 'string' && t.session_id) {
              openTabSessionIds.add(t.session_id.toLowerCase())
            }
          }
        } catch {
          /* older schema: no tab table */
        }

        for (const row of rows) {
          let parsed: Record<string, any> = {}
          try {
            parsed = JSON.parse(row.record_json)
          } catch {
            continue
          }
          const wsId =
            (typeof row.journal_ws_id === 'string' && row.journal_ws_id.trim()) ||
            (typeof parsed?.location?.workspaceId === 'string' && parsed.location.workspaceId.trim()) ||
            ''
          if (!wsId) continue

          const provider = typeof parsed.provider === 'string' ? parsed.provider.toLowerCase() : ''
          const lastActivityAt = Math.max(
            Number(row.journal_last_activity || 0),
            Number(parsed.updatedAt || 0),
            Number(parsed.createdAt || 0),
          )

          // Build ordered native IDs (newest handle first)
          const orderedNativeIds: string[] = []
          const seenNid = new Set<string>()
          const pushNativeId = (raw: unknown) => {
            if (typeof raw !== 'string' || !raw.trim()) return
            const val = raw.trim()
            const low = val.toLowerCase()
            if (seenNid.has(low)) return
            seenNid.add(low)
            orderedNativeIds.push(val)
          }

          pushNativeId(row.adopted_native_id)
          if (Array.isArray(parsed.providerHandleChain)) {
            for (let i = parsed.providerHandleChain.length - 1; i >= 0; i--) {
              const h = parsed.providerHandleChain[i]?.handle
              if (!h || typeof h !== 'object') continue
              pushNativeId(h.nativeId)
              pushNativeId(h.sessionId)
              pushNativeId(h.threadId)
            }
          }

          const rec: OrcaDomainSessionRecord = {
            orcaSessionId: row.session_id,
            workspaceId: wsId,
            provider,
            adoptedNativeId: row.adopted_native_id,
            nativeIds: orderedNativeIds,
            lastActivityAt,
          }

          const allKeys = new Set<string>(workspaceLookupKeys(wsId))
          const aliases = aliasKeysByCanonical.get(wsId.toLowerCase()) || []
          for (const a of aliases) {
            for (const k of workspaceLookupKeys(a)) allKeys.add(k)
          }

          for (const k of allKeys) {
            const list = recordsByWorkspaceKey.get(k)
            if (list) list.push(rec)
            else recordsByWorkspaceKey.set(k, [rec])
          }
        }
      } finally {
        db.close()
      }
    } catch {
      /* keep working even if agent-session-domain.db is absent or locked */
    }
  }

  pruneStaleActiveTabs(
    recordsByWorkspaceKey,
    activeOrcaSessionByWorkspaceKey,
    openTabSessionIds,
    profileStateMtimeMs,
  )

  // Sort records in each workspace by activeTab preference then lastActivityAt DESC
  for (const [k, list] of recordsByWorkspaceKey) {
    const activeOrcaId = activeOrcaSessionByWorkspaceKey.get(k)
    list.sort((a, b) => {
      const aAct = activeOrcaId && a.orcaSessionId.toLowerCase() === activeOrcaId ? 1 : 0
      const bAct = activeOrcaId && b.orcaSessionId.toLowerCase() === activeOrcaId ? 1 : 0
      if (aAct !== bAct) return bAct - aAct
      return b.lastActivityAt - a.lastActivityAt
    })
  }

  const index: OrcaDomainIndex = {
    recordsByWorkspaceKey,
    activeOrcaSessionByWorkspaceKey,
    openTabSessionIds,
  }
  cachedIndex = { sig, index }
  return index
}
