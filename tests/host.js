import { startWorker, deactivate } from '../src/worker.ts'

export async function fixture() {
  const handlers = {},
    events = {},
    values = {},
    preferences = { showGit: false, units: 'k' },
    bars = []
  const workspace = { workspaceId: 'workspace', activeSessionId: 'session1' }
  const now = Date.now() - 300000
  const steps = Array.from({ length: 110 }, (_, i) => ({
    turnIndex: 1,
    model: 'demo',
    endedAt: now + i * 1000,
    output: i + 1,
    input: 5000,
    cached: 2500,
    ttftMs: 200,
    durMs: 2000,
  }))
  const sessions = [1, 2].map((i) => ({
    sessionId: 'session' + i,
    source: 'codex',
    key: 'codex:session' + i,
    title: 'Example <private> ' + i,
    cwd: '/demo',
    model: 'demo',
    turnCount: 1,
    updatedAt: now,
    steps: i === 1 ? steps : [],
  }))
  const subscribe = () => ({ dispose() {} })
  const host = {
    host: {
      has: () => true,
      async call(name, arg) {
        if (name === 'workspace.readContext') return workspace
        if (name === 'workspace.list') return { workspaces: [{ id: workspace.workspaceId, path: '/demo' }] }
        if (name === 'statusBar.update') bars.push(arg)
      },
    },
    events: {
      on: (k, f) => {
        events[k] = f
        return subscribe()
      },
    },
    commands: { register: subscribe },
    storage: {
      get: (k) => values[k],
      set: (k, v) => {
        values[k] = v
      },
    },
    settings: {
      get: () => preferences,
      set: (k, v) => {
        preferences[k] = v
      },
      onDidChange: subscribe,
    },
    log: console.error,
    panels: {
      handle: (k, f) => {
        handlers[k] = f
        return subscribe()
      },
      post() {},
    },
  }
  const scan = () => ({ sessions, files: 2, revision: steps.length, failures: [], skipped: 0 })
  await startWorker(host, {
    scan,
    close() {},
    clear() {
      steps.length = 0
    },
  })
  return { request: (k, v) => handlers[k](v), workspace, bars, steps, close: deactivate }
}
