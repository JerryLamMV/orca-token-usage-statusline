import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { createIndex, choose, relate } from '../src/sessions.js'
import {
  rowsFor,
  report,
  snapshot,
  summarize,
  validatePrices,
  price,
  day,
  midnight,
} from '../src/analytics.js'
import { configFor, status, layouts } from '../src/format.js'
import { parseStatus, repositories } from '../src/local.js'
import { workspaceLookupKeys } from '../src/orca-domain.ts'

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-fixture-'))
  t.after(() => {
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('usage-fixture-'))
      fs.rmSync(dir, { force: true, recursive: true })
  })
  return dir
}
const now = new Date(2026, 11, 15, 12).valueOf()
const row = (type, payload, ms = 0) => ({ type, payload, timestamp: new Date(now + ms).toISOString() })
const use = { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100, reasoning_output_tokens: 30 }
const head = [
  row('session_meta', { id: 'a', cwd: '/project' }),
  row('event_msg', { type: 'task_started', turn_id: 'q1' }),
  row('event_msg', { type: 'user_message', message: 'private-test-phrase' }),
  row('turn_context', { model: 'demo' }),
]
const events = [
  ...head,
  row(
    'token_usage_record',
    { response_id: 'resp1', usage: use, thread_token_usage: { total_tokens: 1100 } },
    5000,
  ),
  row(
    'event_msg',
    { type: 'token_count', info: { total_token_usage: { total_tokens: 1100 }, last_token_usage: use } },
    5010,
  ),
]
const lines = (arr) => arr.map((x) => JSON.stringify(x)).join('\n') + '\n'
const file = (home, name, raw) => {
  const f = path.join(home, name)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, raw)
  return f
}
const cfg = { dsh: false, pi: false, kimi: false }
test('Codex 双事件、重复扫描、拆分写入与跨进程历史保留', (t) => {
  const root = folder(t)
  const f = file(root, '.codex/sessions/a.jsonl', lines(events))
  const db = path.join(root, 'data.sqlite')
  let idx = createIndex(db, root, [])
  const scan = () => idx.scan(cfg).sessions
  assert.equal(scan()[0].steps.length, 1)
  assert.equal(summarize(rowsFor(scan())).total, 1100)
  const more = lines([row('token_usage_record', { response_id: 'resp2', usage: use }, 7000)])
  fs.appendFileSync(f, more.slice(0, 30))
  assert.equal(scan()[0].steps.length, 1)
  fs.appendFileSync(f, more.slice(30))
  assert.equal(scan()[0].steps.length, 2)
  idx.close()
  assert.equal(fs.readFileSync(db).includes('private-test-phrase'), false)
  fs.unlinkSync(f)
  idx = createIndex(db, root, [])
  assert.equal(scan()[0].archived, true)
  assert.equal(summarize(rowsFor(scan())).total, 2200)
  idx.clear()
  assert.deepEqual(scan(), [])
  idx.close()
})
test('Kimi、pi、DSH 压缩日志，缺失首字延迟保留空值', (t) => {
  const root = folder(t)
  const k = '.kimi-code/sessions/ws/session_k/'
  file(root, k + 'state.json', JSON.stringify({ id: 'k', cwd: '/project' }))
  file(
    root,
    k + 'agents/main/wire.jsonl',
    lines([
      { type: 'turn.prompt', origin: { kind: 'user' } },
      { type: 'usage.record', time: now, model: 'kimi-test' },
      {
        type: 'context.append_loop_event',
        time: now,
        event: {
          type: 'step.end',
          uuid: 'a',
          turnId: 0,
          llmStreamDurationMs: 1500,
          llmFirstTokenLatencyMs: 120,
          usage: { inputOther: 20, inputCacheRead: 5, inputCacheCreation: 5, output: 15 },
        },
      },
    ]),
  )
  file(
    root,
    '.pi/agent/sessions/w/p.jsonl',
    lines([
      { type: 'session', id: 'pi-id', cwd: '/project' },
      { type: 'message', message: { role: 'user', timestamp: now - 500 } },
      {
        type: 'message',
        message: {
          role: 'assistant',
          model: 'test',
          timestamp: now,
          usage: { input: 100, output: 10, cacheRead: 8, cacheWrite: 1 },
        },
      },
    ]),
  )
  const dsh = [
    { type: 'session', id: 'd', cwd: '/project' },
    { type: 'turn/start', time: now - 3000 },
    { type: 'step/start', time: now - 2100, data: { turn: 0, step: 0 } },
    {
      type: 'assistant/message',
      time: now,
      data: {
        turn: 0,
        step: 0,
        message: { id: 'r', source: { model: 'ds' } },
        usage: { inputTokens: 100, cacheReadTokens: 30, outputTokens: 60 },
        stream: [{ time: now - 2000 }],
      },
    },
  ]
  file(root, '.dsh/sessions/w/session-d/session.v2.jsonl.zstd', zstdCompressSync(lines([...dsh, dsh.at(-1)])))
  const i = createIndex(':memory:', root, [])
  const result = i.scan({ dshPath: path.join(root, '.dsh') })
  const rows = rowsFor(result.sessions)
  const get = (k) => rows.find((r) => r.agent === k)
  assert.equal(rows.length, 3)
  assert.equal(get('dsh').speed, 30)
  assert.equal(get('dsh').ttft, 100)
  assert.equal(get('pi').total, 119)
  assert.equal(get('pi').ttft, null)
  assert.equal(get('pi').speed, null)
  assert.equal(get('kimi').total, 45)
  assert.equal(get('kimi').speed, 10)
  assert.equal(get('kimi').ttft, 120)
  i.close()
})
function session(id, input, parent, cwd = '/project/sub', ts = now) {
  return {
    key: 'codex:' + id,
    sessionId: id,
    parent,
    cwd,
    source: 'codex',
    turnCount: 1,
    steps: [{ endedAt: ts, startedAt: ts - 1000, turnIndex: 1, input, model: 'demo' }],
  }
}
test('严格聚焦、空会话、歧义和固定', () => {
  const sessions = [session('a', 10), session('b', 12)]
  const ws = { id: 'w', path: '/project', shared: true }
  const index = {
    activeOrcaSessionByWorkspaceKey: new Map([['w', 'focus']]),
    recordsByWorkspaceKey: new Map([['w', [{ orcaSessionId: 'focus', nativeIds: ['b'] }]]]),
  }
  const pick = (pin) => choose(sessions, ws, [{ sessionId: 'a', state: 'working' }], pin, index)
  assert.equal(pick().active.sessionId, 'b')
  assert.equal(pick('codex:a').active.sessionId, 'a')
  index.recordsByWorkspaceKey.get('w')[0].nativeIds = []
  assert.equal(pick().mode, 'empty')
  index.activeOrcaSessionByWorkspaceKey.clear()
  // 唯一处于 working 的 agent 可证明当前焦点，不再要求手动选择
  assert.equal(pick().active.sessionId, 'a')
  assert.equal(
    choose(
      sessions,
      ws,
      [
        { sessionId: 'a', state: 'working' },
        { sessionId: 'b', state: 'working' },
      ],
      null,
      index,
    ).mode,
    'unknown',
  )
  assert.equal(choose(sessions, null, [], null, index).active, null)
})
test('身份前缀工作区 ID 能与本地会话记录对应', () => {
  const keys = workspaceLookupKeys('identity:wt2:local:f7738f73-00b8-4577-b2ed-6f128cdfa126')
  assert.ok(keys.includes('identity:wt2:local:f7738f73-00b8-4577-b2ed-6f128cdfa126'))
  assert.ok(keys.includes('wt2:local:f7738f73-00b8-4577-b2ed-6f128cdfa126'))
  assert.ok(keys.includes('wsuuid:f7738f73-00b8-4577-b2ed-6f128cdfa126'))
})
test('延迟写入的标签快照过期时跟随更晚活跃的已打开会话', () => {
  const sessions = [session('a', 10), session('b', 12)]
  const ws = { id: 'w', path: '/project' }
  const index = {
    activeOrcaSessionByWorkspaceKey: new Map([['w', 'old']]),
    recordsByWorkspaceKey: new Map([
      [
        'w',
        [
          { orcaSessionId: 'old', provider: 'codex', nativeIds: ['b'], lastActivityAt: 1000 },
          { orcaSessionId: 'live', provider: 'codex', nativeIds: ['a'], lastActivityAt: 10000 },
        ],
      ],
    ]),
    openTabSessionIds: new Set(['old', 'live']),
  }
  assert.equal(choose(sessions, ws, [], null, index).active.sessionId, 'a')
  // 未打开的更晚记录（例如后台补写）不抢焦点
  index.openTabSessionIds.delete('live')
  assert.equal(choose(sessions, ws, [], null, index).active.sessionId, 'b')
})
test('无焦点且没有工作 agent 时回退到最近活跃的已打开会话', () => {
  const sessions = [session('a', 10), session('b', 12)]
  const ws = { id: 'w', path: '/project', shared: true }
  const index = {
    activeOrcaSessionByWorkspaceKey: new Map(),
    recordsByWorkspaceKey: new Map([
      [
        'w',
        [
          { orcaSessionId: 'old', provider: 'codex', nativeIds: ['b'], lastActivityAt: 1000 },
          { orcaSessionId: 'live', provider: 'codex', nativeIds: ['a'], lastActivityAt: 10000 },
        ],
      ],
    ]),
    openTabSessionIds: new Set(['old', 'live']),
  }
  const done = [
    { sessionId: 'a', state: 'done' },
    { sessionId: 'b', state: 'done' },
  ]
  assert.equal(choose(sessions, ws, done, null, index).active.sessionId, 'a')
  // 工作中的多个 agent 无法区分时仍保持选择
  index.recordsByWorkspaceKey.get('w')[1].lastActivityAt = 0
  index.recordsByWorkspaceKey.get('w')[0].lastActivityAt = 0
  assert.equal(choose(sessions, ws, done, null, index).mode, 'unknown')
})
test('父子请求单次归属、工作区与独立工作树', () => {
  const sessions = relate(
    [
      session('a', 1000),
      session('child', 300, 'a'),
      session('b', 200),
      session('wt', 700, null, '/project/worktree'),
    ],
    [{ path: '/project' }, { path: '/project/worktree' }],
  )
  const rows = rowsFor(sessions)
  const state = snapshot(rows, sessions[0], now)
  assert.equal(state.session.total, 1300)
  assert.equal(state.project.total, 1500)
  assert.equal(state.today.total, 2200)
  assert.equal(state.children[0].total, 300)
  assert.equal(report(rows, sessions[0], { type: 'sessions' }, now).count, 3)
  assert.equal(report(rows, null, { type: 'projects' }, now).count, 2)
})
test('按本地自然日筛选、全部历史、导出不包含标题', () => {
  const rows = rowsFor([
    session('a', 20),
    session('b', 30, null, '/x', midnight(now) - 1),
    session('c', 40, null, '/x', midnight(now, -700)),
  ])
  const query = (q) => report(rows, null, q, now)
  assert.equal(query({ range: 1 }).total.total, 20)
  assert.equal(query({ range: 'all' }).total.total, 90)
  assert.equal(query({ type: 'daily', range: 'all' }).count, 3)
  assert.equal(query({ range: 'custom', from: day(midnight(now, -1)), to: day(now) }).total.total, 50)
  assert.equal(
    query({ type: 'trend', range: 'all', compress: true }).rows.reduce((n, r) => n + r.total, 0),
    90,
  )
  assert.equal('title' in query({ type: 'requests' }).rows[0], false)
  assert.throws(() => query({ range: 'custom', from: 'bad', to: day(now) }))
})
test('别名重算、未知价格、缓存节省与不重复计入推理', () => {
  const s = session('a', 200)
  Object.assign(s.steps[0], { output: 100, cached: 800, reasoning: 30 })
  const prices = validatePrices({
    custom: { target: { input: 2, output: 4, cache_read: 1, cache_write: 3 } },
    aliases: { demo: 'target' },
  })
  const unknown = summarize(rowsFor([s]))
  assert.equal(unknown.cost, null)
  const r = rowsFor([s], prices)[0]
  assert.equal(r.total, 1100)
  assert.ok(Math.abs(r.cost - 0.0016) < 1e-10)
  assert.equal(r.saved, 0.0008)
  const partial = summarize([r, ...rowsFor([s])])
  assert.equal(partial.unknown, 1)
  assert.equal(partial.cost, r.cost)
  assert.throws(() => validatePrices({ custom: { demo: { input: -1 } } }))
})
test('内置价表按约定使用 zai、DeepSeek 高峰价和 Kimi 指定价', () => {
  const cfg = validatePrices()
  assert.deepEqual(price('zhipuai/glm-5.4', cfg), price('zai/glm-5.3', cfg))
  assert.deepEqual(price('glm-5.4', cfg), price('zai/glm-5.3', cfg))
  assert.deepEqual(price('deepseek-dsf', cfg), price('deepseek/deepseek-flash', cfg))
  assert.equal(price('deepseek-flash', cfg).input, 0.3)
  assert.equal(price('deepseek-v4-pro', cfg).output, 3.96)
  assert.deepEqual(price('kimi-code/kimi-for-coding', cfg), price('moonshotai/kimi-k2.8-preview', cfg))
  assert.deepEqual(price('kimi-code/k3.1-pro', cfg), price('moonshotai/kimi-k3.1-pro', cfg))
})
test('Git 分支、重命名、冲突、双区文件与二进制文件', () => {
  const g = parseStatus(
    '## main...origin/main [ahead 2, behind 1]\0MM one\0R  new\0old\0?? newfile\0UU conflict\0',
    '2\t3\tone\n-\t-\tfile.bin',
  )
  assert.deepEqual(
    [g.branch, g.ahead, g.behind, g.changed, g.untracked, g.conflicts, g.added, g.removed],
    ['main', 2, 1, 4, 1, 1, 2, 3],
  )
})
test('多仓库与只读工作树采集', async (t) => {
  const root = folder(t)
  const run = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { windowsHide: true })
  for (const d of ['first', 'second']) {
    const dir = path.join(root, d)
    fs.mkdirSync(dir)
    run(dir, 'init', '-q')
    file(dir, 'test.txt', 'test\n')
    run(dir, 'add', 'test.txt')
  }
  fs.mkdirSync(path.join(root, 'other'))
  assert.equal((await repositories(path.join(root, 'other'), root)).length, 2)
  const before = fs.readFileSync(path.join(root, 'first/.git/index'))
  const all = await repositories(root)
  assert.equal(all.length, 2)
  assert.equal(all[0].staged, 1)
  assert.equal((await repositories(path.join(root, 'first'))).length, 1)
  assert.deepEqual(fs.readFileSync(path.join(root, 'first/.git/index')), before)
})
test('全部模式遵守 Orca 状态栏长度限制', () => {
  const s = session('a', 800000)
  const state = {
    ...snapshot(rowsFor([s]), s, now),
    mode: 'pinned',
    git: [{ branch: 'feature/' + 'a'.repeat(160), changed: 11, added: 222, removed: 111, conflicts: 2 }],
    model: 'model'.repeat(50),
    agent: 'codex',
  }
  for (const style of Object.keys(layouts)) {
    assert.equal(layouts[style].includes('git'), false)
    for (const width of [24, 40, 64, 120]) {
      const bar = status(state, configFor({ style, summaryWidth: width }))
      assert.ok(bar.text.length <= Math.min(64, width))
      assert.ok(bar.text.startsWith('[固定]'))
      assert.equal(bar.text.includes('⎇'), false)
      assert.equal(bar.tooltip.includes('feature/'), false)
      assert.notEqual(bar.tone, 'warning')
      if (width >= 64) {
        const durationLabel = '本轮耗时'
        assert.ok(bar.text.includes('TTFT'))
        assert.ok(bar.text.includes(durationLabel))
        assert.ok(bar.text.indexOf(durationLabel) < bar.text.indexOf('TTFT'))
        assert.ok(bar.text.includes('项目累计 800k'))
        assert.ok(bar.text.includes('今日 800k'))
      }
    }
  }
})
test('状态栏显示 TTFT 与本轮耗时，生成中计时不重复显示', () => {
  const s = session('live', 100)
  Object.assign(s.steps[0], { ttftMs: 200, durMs: 1000, actualTtft: true })
  const state = {
    ...snapshot(rowsFor([s]), s, now),
    mode: 'following',
    agent: 'codex',
    live: true,
    elapsed: 1500,
  }
  const bar = status(state, configFor({ style: 'standard', summaryWidth: 64 }))
  assert.ok(bar.text.includes('TTFT 0.2s'))
  assert.ok(bar.text.includes('本轮耗时 1.5s'))
  assert.equal(bar.text.match(/1\.5s/g)?.length, 1)
  assert.ok(bar.tooltip.includes('本轮耗时 1.5s'))
})
test('选择会话排在状态栏最前，本轮结束后只变色并保留 TTFT 和速度', () => {
  const s = session('live', 100)
  Object.assign(s.steps[0], { output: 50, ttftMs: 200, durMs: 1000, actualTtft: true })
  const snap = snapshot(rowsFor([s]), s, now)
  assert.ok(snap.lastSession)
  const live = status(
    { ...snap, mode: 'pinned', agent: 'codex', live: true, elapsed: 1500 },
    configFor({ style: 'standard', summaryWidth: 64 }),
  )
  const done = status(
    { ...snap, mode: 'pinned', agent: 'codex', live: false, elapsed: 0 },
    configFor({ style: 'standard', summaryWidth: 64 }),
  )
  assert.equal(live.tone, 'success')
  assert.equal(done.tone, 'neutral')
  assert.ok(live.text.includes('TTFT 0.2s'))
  assert.ok(done.text.includes('TTFT 0.2s'))
  assert.ok(live.text.includes('62.5 t/s'))
  assert.ok(done.text.includes('62.5 t/s'))
  for (const part of [/TTFT [^│]+/, /[\d.]+ t\/s/]) {
    assert.equal(live.text.match(part)?.[0], done.text.match(part)?.[0])
  }
  const unknown = status(
    { ...snap, last: undefined, mode: 'unknown', agent: 'codex', live: false },
    configFor({ style: 'standard', summaryWidth: 64 }),
  )
  assert.ok(unknown.text.startsWith('选择会话'))
})

test('复制和迁移日志只计一次，保留仍存在的会话供选择', (t) => {
  const root = folder(t)
  const src = file(root, '.codex/sessions/original.jsonl', lines(events))
  const idx = createIndex(':memory:', root, [])
  t.after(() => idx.close())
  idx.scan(cfg)
  const copy = file(root, '.codex/sessions/copy.jsonl', lines(events))
  fs.utimesSync(copy, new Date(0), new Date(0))
  const first = idx.scan(cfg)
  assert.equal(first.sessions.length, 1)
  assert.equal(first.sessions[0].steps.length, 1)
  fs.unlinkSync(src)
  const current = idx.scan(cfg).sessions[0]
  assert.equal(current.archived, false)
  assert.equal(current.steps.length, 1)
})
test('新回合没有用量时不显示上一回合的生成速度', () => {
  const active = session('live', 100)
  active.turnCount = 2
  const snap = snapshot(rowsFor([active]), active, now)
  assert.equal(snap.turn.count, 0)
  assert.equal(snap.last, undefined)
  assert.equal(snap.session.total, 100)
})
