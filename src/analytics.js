import rates from './rates.js'
import { projectKey } from './sessions.js'
const byModel = new Map()
const bareRates = new Map()
for (const [id, rate] of Object.entries(rates)) {
  const [provider, ...rest] = id.toLowerCase().split('/')
  const key = (rest.length ? rest.join('/') : id).toLowerCase()
  if (!bareRates.has(key)) bareRates.set(key, [])
  bareRates.get(key).push([provider, rate])
}
for (const [key, list] of bareRates) {
  if (list.length === 1) {
    byModel.set(key, list[0][1])
    continue
  }
  if (list.every(([, r]) => JSON.stringify(r) === JSON.stringify(list[0][1]))) {
    byModel.set(key, list[0][1])
    continue
  }
  const preferred = key.startsWith('glm') ? 'zai' : key.startsWith('kimi') ? 'moonshotai' : ''
  const hit = preferred && list.find(([provider]) => provider === preferred)
  byModel.set(key, hit ? hit[1] : null)
}
export const priceDate = '2026-12-18'
export const rateKeys = ['input', 'output', 'cache_read', 'cache_write']
export function validatePrices(input = {}) {
  const custom = {},
    aliases = {}
  for (const obj of [input.custom, input.aliases])
    if (obj !== undefined && (!obj || Array.isArray(obj) || typeof obj !== 'object'))
      throw Error('请检查价格文件格式')
  for (const [key, r] of Object.entries(input.custom || {})) {
    if (
      !key.trim() ||
      key.length > 160 ||
      Object.hasOwn(Object.prototype, key.trim().toLowerCase()) ||
      !r ||
      !rateKeys.every((k) => Number.isFinite(r[k]) && r[k] >= 0 && r[k] < 1e9)
    )
      throw Error('请输入四个非负单价')
    custom[key.trim().toLowerCase()] = Object.fromEntries(rateKeys.map((k) => [k, r[k]]))
  }
  for (const [key, value] of Object.entries(input.aliases || {})) {
    if (
      !key.trim() ||
      Object.hasOwn(Object.prototype, key.trim().toLowerCase()) ||
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > 160 ||
      key.length > 160
    )
      throw Error('别名无效')
    aliases[key.trim().toLowerCase()] = value.trim().toLowerCase()
  }
  for (const target of Object.values(aliases))
    if (Object.hasOwn(aliases, target) || !price(target, { custom }))
      throw Error('别名需要指向有价格的原始模型')
  if (JSON.stringify({ custom, aliases }).length > 80000) throw Error('自定义价表过大')
  return { custom, aliases }
}
export function price(model, config = {}) {
  let key = String(model || '').toLowerCase()
  if (Object.hasOwn(config.aliases || {}, key)) key = config.aliases[key]
  return Object.hasOwn(config.custom || {}, key)
    ? config.custom[key]
    : Object.hasOwn(rates, key)
      ? rates[key]
      : byModel.get(key) || null
}
const pad = (n) => String(n).padStart(2, '0')
export function day(ts) {
  const d = new Date(ts)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}
export function midnight(now, delta = 0) {
  const d = new Date(now)
  return +new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta)
}
export function period(q = {}, now = Date.now()) {
  if (q.range === 'custom') {
    const start = +new Date(q.from + 'T00:00:00'),
      end = midnight(+new Date(q.to + 'T00:00:00'), 1)
    if (!(start < end && end <= midnight(start, 36600) && day(start) === q.from && day(end - 1) === q.to))
      throw Error('日期范围无效')
    return [start, end]
  }
  return [
    q.range === 'all' ? 0 : midnight(now, 1 - Math.max(1, Math.min(366, Number(q.range) || 1))),
    midnight(now, 1),
  ]
}

export function rowsFor(sessions, overrides) {
  const rows = []
  for (const s of sessions) {
    const project = projectKey(s),
      group = s.key
    for (const st of s.steps) {
      const model = st.model || (s.steps.length === 1 ? s.model : null) || '—'
      const rate = price(model, overrides)
      const [input, cached, write, output, reasoning] = [
        st.input,
        st.cached,
        st.cacheWrite,
        st.output,
        st.reasoning,
      ].map((n) => (Number.isFinite(n) ? Math.max(0, n) : 0))
      const bill = rate
        ? [input * rate.input, cached * rate.cache_read, write * rate.cache_write, output * rate.output].map(
            (x) => x / 1e6,
          )
        : [null, null, null, null]
      const duration = st.durMs || null,
        ttft = st.ttftMs ?? null
      const gen =
        st.genMs || (duration && ttft != null && duration - ttft >= 150 ? duration - ttft : duration)
      rows.push({
        at: st.endedAt || s.updatedAt,
        model,
        agent: s.source,
        session: s.root || group,
        sourceSession: group,
        project,
        turn: s.parentTurn || st.turnIndex,
        approx: !st.genMs,
        ttftApprox: s.source === 'codex' && !st.actualTtft,
        total: input + cached + write + output,
        input,
        cached,
        write,
        output,
        reasoning,
        chars: st.chars || 0,
        ttft,
        duration,
        gen,
        speed: gen > 0 && output ? (output * 1000) / gen : null,
        inCost: bill[0],
        readCost: bill[1],
        writeCost: bill[2],
        outCost: bill[3],
        cost: rate ? bill.reduce((a, b) => a + b, 0) : null,
        saved: rate ? (cached * (rate.input - rate.cache_read)) / 1e6 : null,
        unknown: !rate,
      })
    }
  }
  return rows.sort((a, b) => a.at - b.at)
}
const keys = [
  'total',
  'input',
  'cached',
  'write',
  'output',
  'reasoning',
  'chars',
  'inCost',
  'readCost',
  'writeCost',
  'outCost',
  'cost',
  'saved',
]
export function summarize(rows) {
  const x = Object.fromEntries(keys.map((k) => [k, 0]))
  let gen = 0,
    out = 0,
    first = 0,
    n = 0,
    duration = 0,
    peak = 0,
    unknown = 0
  const sessions = new Set(),
    turns = new Set()
  for (const r of rows) {
    for (const k of keys) x[k] += r[k]
    if (r.speed) {
      gen += r.gen
      out += r.output
      peak = Math.max(peak, r.speed)
    }
    if (r.ttft != null) {
      first += r.ttft
      n++
    }
    duration += r.duration || 0
    if (r.unknown) unknown++
    sessions.add(r.session)
    turns.add(r.session + ':' + r.turn)
  }
  if (unknown && unknown === rows.length)
    for (const k of ['cost', 'saved', 'inCost', 'readCost', 'writeCost', 'outCost']) x[k] = null
  return {
    ...x,
    approx: rows.some((r) => r.approx && r.speed),
    ttftApprox: rows.some((r) => r.ttftApprox && r.ttft != null),
    count: rows.length,
    turns: turns.size,
    sessions: sessions.size,
    duration: duration || null,
    speed: gen ? (out * 1000) / gen : null,
    peak: peak || null,
    ttft: n ? first / n : null,
    unknown,
    hit: x.total === x.output ? null : (x.cached * 100) / (x.total - x.output),
  }
}
function groups(rows, get) {
  const m = new Map()
  for (const r of rows) {
    const key = get(r)
    if (!m.has(key)) m.set(key, [])
    m.get(key).push(r)
  }
  return [...m].map(([key, list]) => ({ key, at: list.at(-1).at, ...summarize(list) }))
}
export function distribution(rows) {
  return Object.fromEntries(
    ['speed', 'ttft', 'duration'].map((k) => {
      const values = rows
        .map((r) => r[k])
        .filter(Number.isFinite)
        .sort((a, b) => a - b)
      return [k, [0.5, 0.95].map((p) => values[Math.ceil(p * values.length) - 1] ?? null)]
    }),
  )
}
export function filter(rows, active, q, now = Date.now()) {
  let [a, b] = period(q.scope === 'today' ? {} : q, now)
  if (q.scope === 'today') {
    a = midnight(now)
    b = midnight(now, 1)
  }
  const key = active?.key,
    project = projectKey(active) || q.project,
    word = String(q.search || '').toLowerCase()
  return rows.filter(
    (r) =>
      r.at >= a &&
      r.at < b &&
      (q.scope === 'turn'
        ? r.session === key && r.turn === active.turnCount
        : q.scope === 'session'
          ? r.session === key
          : q.scope === 'project'
            ? r.project === project
            : true) &&
      (!q.agent || q.agent === r.agent) &&
      (!word || [r.model, r.project, r.session, r.agent].some((s) => String(s).toLowerCase().includes(word))),
  )
}
export function report(rows, active, q = {}, now = Date.now(), full = false) {
  const base = filter(rows, active, q, now)
  const total = summarize(base)
  const type = q.type || 'overview'
  const models = ['overview', 'models', 'cost'].includes(type)
    ? groups(base, (r) => r.model).sort((a, b) => b.total - a.total)
    : []
  let result = [],
    hourly = false
  if (type === 'overview') {
    result = models
  } else if (type === 'requests') result = base
  else if (type === 'models' || type === 'cost') result = models
  else if (type === 'sessions') {
    result = groups(base, (r) => r.session)
  } else if (type === 'projects') result = groups(base, (r) => r.project)
  else if (type === 'daily') result = groups(base, (r) => day(r.at))
  else if (type === 'trend') {
    let [start, end] = period(q.scope === 'today' ? {} : q, now)
    if (q.scope === 'today') {
      start = midnight(now)
      end = midnight(now, 1)
    }
    start ||= midnight(base[0]?.at || now)
    hourly = end - start <= 48 * 3600000
    const stamp = (t) => day(t) + (hourly ? ' ' + pad(new Date(t).getHours()) + ':00' : '')
    const map = new Map(groups(base, (r) => stamp(r.at)).map((x) => [x.key, x]))
    const compare = start === midnight(now) && end === midnight(now, 1)
    const prev = compare
      ? groups(
          filter(
            rows,
            active,
            { ...q, scope: q.scope === 'today' ? 'all' : q.scope, range: 'all' },
            now,
          ).filter((r) => r.at >= midnight(now, -1) && r.at < start),
          (r) => new Date(r.at).getHours(),
        )
      : []
    for (let t = start; t < end && result.length < 36600; t = hourly ? t + 3600000 : midnight(t, 1)) {
      const key = stamp(t),
        r = map.get(key) || { key, ...summarize([]) }
      result.push({
        ...r,
        at: t,
        yesterday: compare ? prev.find((p) => p.key === new Date(t).getHours())?.total || 0 : null,
      })
    }
  }
  if (type === 'trend' && q.compress && result.length > 96) {
    const stride = Math.ceil(result.length / 96),
      compressed = []
    for (let i = 0; i < result.length; i += stride) {
      const slice = result.slice(i, i + stride)
      compressed.push({
        key: slice[0].key + ' ~ ' + slice.at(-1).key,
        at: slice[0].at,
        total: slice.reduce((n, r) => n + r.total, 0),
      })
    }
    result = compressed
  }
  const sort = q.sort || (type === 'daily' || type === 'requests' || type === 'trend' ? 'at' : 'total')
  const dir = q.dir === 'asc' || (!q.dir && type === 'trend') ? 1 : -1
  if (result.length && Object.hasOwn(result[0], sort))
    result.sort(
      (a, b) =>
        dir *
        (typeof a[sort] === 'string'
          ? a[sort].localeCompare(b[sort] || '')
          : (a[sort] || 0) - (b[sort] || 0)),
    )
  const offset = Math.max(0, Math.trunc(q.offset) || 0),
    limit = Math.min(100, Math.max(1, +q.limit || (type === 'trend' && q.compress ? 96 : 20)))
  return {
    total,
    count: result.length,
    rows: full ? result : result.slice(offset, offset + limit),
    hourly,
    distribution: q.percentiles ? distribution(base) : undefined,
    models: type === 'overview' ? models.slice(0, 8) : undefined,
    calendar:
      type === 'overview'
        ? groups(base, (r) => day(r.at))
            .slice(-366)
            .map((r) => [r.key, r.total])
        : undefined,
    agents: type === 'overview' ? groups(base, (r) => r.agent).slice(0, 12) : undefined,
  }
}

export function snapshot(rows, active, now = Date.now(), projectPath) {
  const session = rows.filter((r) => r.session === active?.key)
  const project = projectKey(active) || projectPath
  const turn = session.filter((r) => r.turn === active.turnCount)
  const today = rows.filter((r) => r.at >= midnight(now) && r.at < midnight(now, 1))
  const recent = groups(session, (r) => r.turn)
    .reverse()
    .slice(0, 40)
  const last = new Map(session.map((r) => [r.turn, r.model]))
  const lastOwn = turn.findLast((r) => r.sourceSession === active.key)
  const lastSession = session.findLast((r) => r.sourceSession === active?.key)
  return {
    session: summarize(session),
    project: summarize(rows.filter((r) => r.project === project)),
    turn: summarize(turn),
    today: summarize(today),
    recent: recent.map((r) => ({ ...r, model: last.get(r.key) })),
    last: lastOwn,
    lastSession,
    models: groups(session, (r) => r.model)
      .sort((a, b) => b.total - a.total)
      .slice(0, 40),
    children: groups(
      session.filter((r) => r.sourceSession !== active.key),
      (r) => r.sourceSession,
    ).slice(-60),
    spark: session.slice(-32).map((r) => r.speed),
  }
}
