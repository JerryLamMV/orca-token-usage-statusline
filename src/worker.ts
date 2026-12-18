import type { OrcaWorkerApi, Disposable } from 'orca/worker'
import path from 'node:path'
import { orcaAppDataRoots, normFsPath, isPathInside } from './adapters/common.ts'
import { createIndex, relate, choose, projectKey, sources } from './sessions.js'
import { rowsFor, report, snapshot, validatePrices, priceDate, price } from './analytics.js'
import { layouts, labels, configFor, status } from './format.js'
import rates from './rates.js'
import { openPanel, repositories } from './local.js'

const clean = (x: any) => JSON.parse(JSON.stringify(x))
let dispose: () => void
export function deactivate() {
  dispose?.()
}
export default async function activate(orca: OrcaWorkerApi) {
  const dbPath = path.join(
    orcaAppDataRoots()[0],
    'plugins-data',
    'local.token-usage-statusbar',
    'usage.sqlite',
  )
  return startWorker(orca, createIndex(dbPath))
}
export async function startWorker(orca: OrcaWorkerApi, index: ReturnType<typeof createIndex>) {
  dispose?.()
  const subs: Disposable[] = []
  let polling = false,
    stopped = false,
    timer: any,
    inFlight: any,
    queued = false,
    sequence = 0
  let cfg: any,
    custom: any = (await orca.storage.get('layouts')) || {}
  let prices: any = validatePrices((await orca.storage.get('prices')) || {})
  let pinned = '',
    workspaceId = '',
    lastBar = '',
    revision = '',
    dataKey = '',
    lastScan = 0,
    lastGit = 0,
    gitDir = ''
  let scan: any,
    rows: any[] = [],
    sessions: any[] = [],
    active: any,
    state: any,
    git: any[] = []
  let gitTask: Promise<void> | null = null,
    titles = new Map(),
    titleTime = 0
  const call = async (name: any, params?: any) =>
    orca.host.has(name) ? await orca.host.call(name, params).catch(() => null) : null
  const settings = async () => {
    cfg = configFor(await orca.settings.get(), custom)
  }
  await settings()

  function schedule(delay = 1000) {
    clearTimeout(timer)
    if (inFlight && delay <= 100) queued = true
    if (!stopped) timer = setTimeout(() => refresh().catch(failed), delay)
  }
  function failed(err: any) {
    orca.log('用量刷新失败 ' + String(err?.message || err?.code || 'unknown').slice(0, 160))
    schedule(5000)
  }
  async function context() {
    const [ctx, list, ag] = await Promise.all([
      call('workspace.readContext'),
      call('workspace.list', { includeStatus: false }),
      call('agents.list'),
    ])
    const all = (list?.workspaces || []).filter((x: any) => !x.hostId || x.hostId === 'local')
    const current = list?.workspaces?.find((x: any) => x.id === ctx?.workspaceId)
    const id = ctx?.workspaceId || ''
    if (id !== workspaceId) {
      pinned = ''
      workspaceId = id
      titleTime = 0
      lastScan = 0
      lastGit = 0
    }
    const ws = ctx
      ? {
          id,
          path: current?.path,
          name: ctx.displayName,
          focus: ctx.activeSessionId || ctx.activeAgent?.sessionId,
          remote: !!current?.hostId && current.hostId !== 'local',
          terminalCount: ctx.terminals?.length,
          shared: all.filter((x: any) => normFsPath(x.path) === normFsPath(current?.path)).length > 1,
        }
      : null
    return { ws, all, agents: ag?.agents || [] }
  }
  function readGit(dir: string, force: boolean, root?: string) {
    if (dir !== gitDir) {
      git = []
      gitDir = dir
      lastGit = 0
    }
    if (!dir || gitTask || (!force && Date.now() - lastGit < cfg.gitInterval * 1000)) return
    lastGit = Date.now()
    gitTask = repositories(dir, root)
      .then((result) => {
        if (!stopped && dir === gitDir && JSON.stringify(git) !== JSON.stringify(result)) {
          git = result
          sequence++
          schedule(20)
        }
      })
      .catch(failed)
      .finally(() => {
        gitTask = null
      })
  }
  async function run(force: boolean) {
    const { ws, all, agents } = await context()
    if (stopped) return
    const now = Date.now()
    if (expires && now > expires) {
      frozen = []
      expires = 0
    }
    const working = agents.some((a: any) => a.state === 'working')
    polling = working
    if (force || !scan || now - lastScan >= (working || state?.live ? cfg.interval : cfg.idle) * 1000 - 60) {
      scan = index.scan(cfg, force)
      lastScan = now
    }
    if (now - titleTime > 60000 || force) {
      titleTime = now
      const result = await call('agent.listSessions', { limit: 200 })
      if (result?.sessions) titles = new Map(result.sessions.map((r: any) => [r.sessionId, r.title]))
    }
    const key = [
      scan.revision,
      scan.sessions.length,
      all.map((w: any) => w.path).join('|'),
      sources.map((k) => cfg[k]),
    ].join('/')
    if (key !== dataKey || force) {
      sessions = relate(scan.sessions, all)
      rows = rowsFor(sessions, prices)
      dataKey = key
      sequence++
    } else {
      const archived = new Map(scan.sessions.map((s: any) => [s.key, s.archived]))
      for (const s of sessions) s.archived = archived.get(s.key)
    }
    for (const s of sessions) if (titles.get(s.sessionId)) s.title = titles.get(s.sessionId).slice(0, 70)
    const choice = choose(sessions, ws, agents, pinned)
    active = choice.active
    if (!active) pinned = ''
    const project = projectKey(active) || normFsPath(ws?.path)
    const directory = active?.cwd && (pinned || isPathInside(active.cwd, ws?.path)) ? active.cwd : ws?.path
    readGit(cfg.showGit !== false && !ws?.remote ? directory || '' : '', force, ws?.path)
    const liveAgent =
      active && agents.find((a: any) => a.sessionId === active.sessionId && a.state === 'working')
    const since = active?.since && now - active.updatedAt < 180000 ? active.since : liveAgent?.stateStartedAt
    const snap = snapshot(rows, active, now, project)
    if (since && snap.last?.at < since) snap.last = null
    // Keep the last request's TTFT and speed visible after a round ends, even
    // when the session has no rows tagged with the current turn number.
    if (!since && !snap.last) snap.last = snap.lastSession
    const diag = {
      files: scan.files,
      sessions: sessions.length,
      requests: rows.length,
      skipped: scan.skipped,
      failures: scan.failures.length,
      archived: sessions.filter((s) => s.archived).length,
      byAgent: Object.fromEntries(sources.map((k) => [k, sessions.filter((s) => s.source === k).length])),
    }
    const compactGit = git.map(({ files, ...g }) => g)
    state = {
      ...snap,
      cfg,
      mode: choice.mode,
      key: active?.key,
      projectPath: project,
      workspace: ws?.name,
      model: active?.model,
      agent: active?.source,
      title: active?.title,
      rounds: active?.turnCount || 0,
      updated: now,
      version: sequence,
      git: compactGit,
      diag,
      live: !!since,
      elapsed: since ? Math.max(0, now - since) : 0,
    }
    const bar = status(state, cfg)
    state.bar = bar
    const signature = JSON.stringify(bar)
    if (lastBar !== signature && !stopped) {
      await orca.host.call('statusBar.update', { ...bar, id: 'usage', visible: true })
      lastBar = signature
    }
    const version = [
      sequence,
      state.key,
      state.mode,
      state.live,
      workspaceId,
      signature,
      state.title,
      state.live ? Math.floor(state.elapsed / 1000) : '',
      Math.floor(now / 60000),
    ].join(':')
    if (version !== revision && !stopped) {
      revision = version
      orca.panels.post('usage.updated', clean(state))
    }
    return state
  }
  function refresh(force = false): Promise<any> {
    if (inFlight) {
      if (force) return inFlight.then(() => refresh(true))
      queued = true
      return inFlight
    }
    inFlight = run(force).finally(() => {
      inFlight = null
      const scanDelay = (polling || state?.live ? cfg.interval : cfg.idle) * 1000 - (Date.now() - lastScan)
      const gitDelay = gitDir && !gitTask ? cfg.gitInterval * 1000 - (Date.now() - lastGit) : Infinity
      const delay = queued ? 40 : Math.max(50, Math.min(scanDelay, gitDelay, 2000))
      queued = false
      schedule(delay)
    })
    return inFlight
  }
  const handle = (name: string, fn: (q: any) => any) =>
    subs.push(
      orca.panels.handle(name, async (v: any) => {
        if (!state) await refresh()
        return clean(await fn(v || {}))
      }),
    )
  handle('state', () => state)
  handle('refresh', async () => {
    lastScan = 0
    lastGit = 0
    titleTime = 0
    if (inFlight) await inFlight
    await refresh()
    await gitTask
    return refresh()
  })
  handle('doctor', () => ({
    ...state.diag,
    mode: state.mode,
    agent: state.agent,
    git: git.length,
    version: sequence,
    bar: state.bar.text,
  }))
  handle('report', (q) => report(rows, active, { ...q, project: state.projectPath }))
  // Freeze a single result set so new requests cannot shift the next page.
  let exportId = 0,
    frozen: any[] = [],
    expires = 0
  handle('export', (q) => {
    const offset = Math.max(0, Math.trunc(q.offset) || 0)
    if (!offset) {
      if (!['requests', 'models', 'daily', 'projects', 'sessions'].includes(q.type))
        throw Error('导出类型无效')
      frozen = report(rows, active, { ...q, project: state.projectPath }, Date.now(), true).rows
      exportId++
    } else if (q.id !== exportId || expires < Date.now()) throw Error('导出已过期，请重试')
    expires = Date.now() + 60000
    const count = frozen.length,
      page = frozen.slice(offset, offset + 100)
    if (offset + page.length >= count) frozen = []
    return { id: exportId, count, rows: page }
  })
  handle('git', (q) => {
    const g = git[Number(q.index) || 0]
    return g ? g.files.slice(q.offset || 0, (q.offset || 0) + 100) : []
  })
  handle('sessions', (q) => {
    const list = sessions.filter(
      (s) =>
        !s.archived &&
        !s.parent &&
        (!q.agent || s.source === q.agent) &&
        (!q.search ||
          [s.title, s.project, s.source, s.sessionId]
            .join(' ')
            .toLowerCase()
            .includes(String(q.search).toLowerCase())),
    )
    return {
      count: list.length,
      items: list
        .slice(q.offset || 0, (q.offset || 0) + 60)
        .map((s) => ({
          key: s.key,
          title: s.title,
          project: s.project,
          source: s.source,
          updatedAt: s.updatedAt,
        })),
    }
  })
  handle('pin', async (q) => {
    if (q.key && !sessions.some((s) => s.key === q.key && !s.parent && !s.archived)) throw Error('会话已失效')
    pinned = q.key || ''
    if (inFlight) await inFlight
    return refresh()
  })
  handle('options', () => ({
    cfg,
    labels,
    layouts,
    custom,
    prices,
    priceDate,
    priceCount: Object.keys(rates).length,
  }))
  handle('preferences', async (q) => {
    if (q.custom) {
      const next: any = {}
      for (const style of Object.keys(layouts)) next[style] = configFor({ style }, q.custom).layout
      await orca.storage.set('layouts', next)
      custom = next
    }
    const current = await orca.settings.get()
    for (const k of [
      'style',
      'summaryWidth',
      'units',
      'currency',
      'fx',
      'interval',
      'idle',
      'gitInterval',
      'showGit',
      ...sources,
    ]) {
      if (Object.hasOwn(q, k) && current[k] !== q[k]) await orca.settings.set(k, q[k])
    }
    await settings()
    sequence++
    return refresh(true)
  })
  handle('prices', (q) => ({
    prices,
    priceDate,
    priceCount: Object.keys(rates).length,
    keys: Object.keys(rates),
    models: [...new Set(rows.map((r) => r.model))].map((model) => ({ model, rate: price(model, prices) })),
    rate: price(q.model, prices),
  }))
  handle('setPrices', async (q) => {
    const next = validatePrices(q)
    await orca.storage.set('prices', next)
    prices = next
    dataKey = ''
    if (inFlight) await inFlight
    return refresh()
  })
  handle('index', async (q) => {
    if (!['rebuild', 'purge'].includes(q.action)) throw Error('操作无效')
    if (inFlight) await inFlight
    if (q.action === 'purge') {
      index.clear()
      frozen = []
      exportId++
    }
    dataKey = ''
    return refresh(true)
  })
  const command = (name: string, fn: () => any) =>
    subs.push(orca.commands.register('token-usage-statusbar.' + name, fn))
  command('open', async () => {
    await openPanel()
    orca.panels.post('usage.home', {})
  })
  command('refresh', async () => {
    lastScan = 0
    lastGit = 0
    return (await refresh()).bar.text
  })
  command('today', async () => (await refresh()).today)
  command('doctor', async () => (await refresh()).diag)
  subs.push(
    orca.events.on('workspace.changed', () => {
      lastScan = 0
      schedule(50)
    }),
    orca.events.on('agent.status.changed', () => {
      lastScan = 0
      schedule(100)
    }),
    orca.settings.onDidChange(() => {
      void settings().then(() => {
        lastScan = 0
        sequence++
        schedule(90)
      })
    }),
  )
  dispose = () => {
    stopped = true
    clearTimeout(timer)
    for (const s of subs) s.dispose()
    index.close()
  }
  await refresh()
}
