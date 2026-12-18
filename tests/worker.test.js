import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './host.js'
import { price, validatePrices } from '../src/analytics.js'
test('固定会话、切换工作区和设置更新', async (t) => {
  const { request, workspace, bars, close } = await fixture()
  t.after(close)
  assert.equal((await request('state')).mode, 'auto')
  assert.equal((await request('pin', { key: 'codex:session2' })).key, 'codex:session2')
  workspace.workspaceId = 'new'
  const state = await request('refresh')
  assert.equal(state.mode, 'auto')
  assert.equal(state.key, 'codex:session1')
  const updated = await request('preferences', {
    style: 'mini',
    custom: { mini: ['today', 'session'] },
    currency: 'USD',
  })
  assert.deepEqual(updated.cfg.layout, ['today', 'session'])
  assert.ok(bars.at(-1).text.startsWith('今日'))
  assert.ok(bars.every((b) => b.text.length <= 64))
  assert.ok(bars.every((b) => !('icon' in b)))
})
test('导出跨页快照在新增请求、重算价格时保持一致', async (t) => {
  const { request, steps, close } = await fixture()
  t.after(close)
  const query = { type: 'requests', range: 'all' }
  const first = await request('export', query)
  assert.equal(first.count, 110)
  steps.push({ ...steps.at(-1), output: 111, endedAt: Date.now() })
  await request('setPrices', { custom: { demo: { input: 1, output: 1, cache_read: 0.1, cache_write: 1 } } })
  const last = await request('export', { ...query, id: first.id, offset: 100 })
  const rows = [...first.rows, ...last.rows]
  assert.equal(new Set(rows.map((r) => r.output)).size, 110)
  assert.ok(rows.every((r) => r.unknown && !('title' in r)))
  const next = await request('report', query)
  assert.equal(next.count, 111)
  assert.ok(next.total.cost > 0)
  assert.equal(next.total.unknown, 0)
  await request('index', { action: 'purge' })
  assert.equal((await request('doctor')).requests, 0)
})
test('同名不同价的模型需要明确服务商，拒绝错误别名和无效价格', () => {
  assert.equal(price('qwen-plus'), null)
  assert.ok(price('alibaba-cn/qwen-plus'))
  assert.throws(() => validatePrices({ aliases: { demo: 'demo' } }))
  assert.throws(() => validatePrices({ aliases: { demo: 'unknown-test-model' } }))
  assert.throws(() => validatePrices({ custom: [] }))
})
