'use strict'
const $ = (id) => document.getElementById(id)
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const bridge = window.orca.plugin
const request = (name, data) => bridge.request(name, data, { timeoutMs: 60000 })
const icons = {
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M9 5a2 2 0 1 0 0 4 2 2 0 1 0 0-4M15 15a2 2 0 1 0 0 4 2 2 0 1 0 0-4',
  close: 'M6 6l12 12M6 18L18 6',
  down: 'M6 9l6 6 6-6',
}
const icon = (k) =>
  `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9"><path d="${icons[k]}"/></svg>`
const action = (k, title) =>
  `<button class="icon" title="${title}" aria-label="${title}" data-do="${k}">${icon(k)}</button>`
const btn = (k, title, value = '', cls = '') =>
  `<button type="button" data-do="${k}" data-value="${esc(value)}" class="${cls}">${esc(title)}</button>`
const select = (id, values, current, label) =>
  `<select aria-label="${label}" id="${id}">${Object.entries(values)
    .map(
      ([v, name]) =>
        `<option value="${esc(v)}" ${v === String(current) ? 'selected' : ''}>${esc(name)}</option>`,
    )
    .join('')}</select>`
const agents = { codex: 'Codex', kimi: 'Kimi Code', dsh: 'DeepSeek Harness', pi: 'pi' }
const tabs = { live: '实时对话', stats: '用量统计', cost: '费用', git: 'Git' }
const scopes = { turn: '本轮', session: '当前会话', project: '当前项目', today: '今日', all: '全部项目' }
const types = {
  overview: '总览',
  requests: '逐请求',
  daily: '每日用量',
  models: '模型排行',
  projects: '项目排行',
  sessions: '会话排行',
}
const ranges = {
  1: '今天',
  7: '近 7 天',
  30: '近 30 天',
  90: '近 90 天',
  all: '全部历史',
  custom: '自定义日期',
}
const units = ['input', 'output', 'cache_read', 'cache_write']
const stamp = (ts) =>
  new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
const day = (ts) => new Date(ts).toLocaleDateString('sv-SE')
const base = (x) =>
  String(x || '')
    .split(/[\\/]/)
    .at(-1)
const empty = (msg) => `<p class="empty">${esc(msg)}</p>`
const pair = (a, b) => `<div class="pair"><span class="muted">${esc(a)}</span><b>${esc(b)}</b></div>`
const heading = (a, b = '') => `<div class="heading"><h3>${esc(a)}</h3>${b}</div>`
const num = (n) => (n == null ? '—' : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }))
const time = (ms) => (ms == null ? '—' : ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s')
const pct = (n) => (n == null ? '—' : Math.round(n) + '%')
const speed = (r) => (r?.speed ? (r.approx ? '~' : '') + r.speed.toFixed(1) : '—')
const money = (n) =>
  n == null
    ? '价格未知'
    : (S.cfg.currency === 'USD' ? '$' : '¥') +
      (n * (S.cfg.currency === 'USD' ? 1 : S.cfg.fx)).toFixed(n > 0 && n < 0.01 ? 5 : 2)
function tok(n) {
  if (n == null) return '—'
  const u =
    S.cfg.units === 'zh'
      ? [
          [1e8, '亿'],
          [1e4, '万'],
        ]
      : [
          [1e9, 'B'],
          [1e6, 'M'],
          [1e3, 'k'],
        ]
  for (const [d, s] of u) if (n >= d) return Number((n / d).toFixed(2)) + s
  return num(n)
}
const kpis = (items) =>
  '<div class="kpis">' +
  items.map(([a, b]) => `<div><small>${esc(a)}</small><b>${esc(b)}</b></div>`).join('') +
  '</div>'
const estimate = (r) => money(r.cost) + (r.unknown && r.cost != null ? ' *' : '')
const coverage = (r) =>
  r.unknown && r.count
    ? `<p class="hint warn">${r.unknown} / ${r.count} 次请求价格未知，${r.cost == null ? '暂无可用估算。' : '仅合计已定价部分。'}</p>`
    : ''
let S,
  tab = 'live',
  nonce = 0,
  toastTimer,
  lastReport = '',
  settings,
  priceInfo,
  download,
  dialogPage = 0
const q = {
  scope: 'all',
  range: '30',
  type: 'overview',
  offset: 0,
  limit: 20,
  search: '',
  agent: '',
  from: day(Date.now() - 6 * 86400000),
  to: day(Date.now()),
}
const cq = { ...q, scope: 'session', range: 'all', type: 'cost' }
const query = () => (tab === 'cost' ? cq : q)
function toast(msg) {
  clearTimeout(toastTimer)
  $('notice').textContent = msg
  toastTimer = setTimeout(() => ($('notice').textContent = ''), 4200)
}
function fail(e) {
  const message = String(e?.message || e)
  if ($('dialog').open) $('message').textContent = message
  else toast(message)
}
function modal(title, html) {
  $('dialog').innerHTML =
    `<div class="toolbar"><h2>${esc(title)}</h2>${action('close', '关闭')}</div>${html}<p class="warn" role="status" id="message"></p>`
  if (!$('dialog').open) $('dialog').showModal()
}
function spark(values) {
  const data = values.filter(Number.isFinite)
  if (data.length < 2) return ''
  const max = Math.max(...data, 1)
  const points = data.map((v, i) => [(i * 300) / (data.length - 1), 48 - (v / max) * 43].join(',')).join(' ')
  return `<svg class="spark" role="img" aria-label="最近 ${data.length} 次有速度记录的请求" viewBox="0 0 300 52" preserveAspectRatio="none"><defs><linearGradient id="fade" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".24"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><polygon fill="url(#fade)" points="0,52 ${points} 300,52"/><polyline points="${points}" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" fill="none"/></svg>`
}
function usage(r, scope) {
  return `<section class="card">
    <div class="split"><h3>${scopes[scope]}</h3><b class="metric" title="${num(r.total)}">${tok(r.total)} <small>Token</small></b></div>
    <div class="stack">${[r.input, r.cached, r.output, r.write].map((n) => `<i style="width:${(100 * n) / (r.total || 1)}%"></i>`).join('')}</div>
    ${kpis([
      ['普通输入', tok(r.input)],
      ['缓存读取', tok(r.cached)],
      ['输出', tok(r.output)],
      ['缓存写入', tok(r.write)],
      ['缓存命中', pct(r.hit)],
      ['请求次数', num(r.count)],
    ])}
    <div class="split heading"><small>${scope === 'session' ? num(S.rounds) + ' 回合' : time(r.duration)} · ${speed(r)} t/s</small>${btn('scope', estimate(r), scope, 'primary')}</div>
  </section>`
}
function ranks(list, all, mode = 'models') {
  return list
    .map(
      (r, i) =>
        `<div title="${esc(r.key)}"><div class="split"><span class="truncate">${esc(mode === 'projects' ? base(r.key) : r.key)}</span><b>${tok(r.total)} · ${pct((r.total * 100) / (all || 1))}</b></div><div class="track"><i class="${i % 2 ? 'alt' : ''}" style="width:${(100 * r.total) / (all || 1)}%"></i></div></div>`,
    )
    .join('')
}
function live() {
  const r = S.last
  const selector = `<div class="row"><button class="pick split" data-do="pick"><span class="truncate">${esc(S.title || (S.mode === 'empty' ? '新会话' : '选择当前会话'))}</span>${icon('down')}</button>${S.mode === 'pinned' ? btn('follow', '恢复跟随') : ''}</div>`
  const summary = `<div class="grid">${['project', 'today'].map((k) => `<button class="card pick" data-do="drill" data-value="${k}"><small>${scopes[k]} ↗</small><div class="metric">${tok(S[k].total)}</div><small>${S[k].sessions} 会话 · ${estimate(S[k])}</small></button>`).join('')}</div>`
  const note = [S.turn, S.session, S.project, S.today].some((r) => r.unknown && r.cost != null)
    ? '<p class="hint warn">* 费用仅含已定价的请求。</p>'
    : ''
  if (S.mode === 'unknown')
    return selector + empty('暂时无法确认聚焦会话。请选择会话，或查看项目和今日统计。') + summary + note
  return (
    selector +
    `<section class="card hero">
    <div class="split"><b class="truncate">${esc(agents[S.agent] || '新会话')} · ${esc(S.model || '等待请求')}</b><span class="pill">${S.live ? '生成中' : S.mode === 'pinned' ? '已固定' : S.mode === 'empty' ? '空会话' : '跟随中'}</span></div>
    <div class="split heading"><div><span class="big">${speed(r)}</span> <small>t/s</small></div><div class="right"><small>首字延迟</small><div class="metric">${r?.ttftApprox && r.ttft != null ? '~' : ''}${time(r?.ttft)}</div></div></div>
    ${spark(S.spark)}<div class="split"><small>${S.live ? '已用 ' + time(S.elapsed) : '本轮最近请求'}</small><small>${r?.approx ? '~ 估算速度' : '按本地记录更新'}</small></div>
  </section>` +
    usage(S.turn, 'turn') +
    usage(S.session, 'session') +
    summary +
    note +
    (S.models.length
      ? heading('会话模型', btn('drill', '全部明细', 'session')) +
        '<div class="card">' +
        ranks(S.models, S.session.total) +
        '</div>'
      : '') +
    (S.children.length
      ? `<details><summary>子任务明细 · 已含在会话累计内</summary>${S.children.map((r) => pair(r.key.slice(-12), tok(r.total) + ' · ' + estimate(r))).join('')}</details>`
      : '') +
    heading('最近回合', `<small>${S.recent.length} 条</small>`) +
    '<div class="card">' +
    (S.recent
      .map(
        (r) =>
          `<div class="item"><div><b>#${r.key} · ${esc(r.model)}</b><small class="truncate">${stamp(r.at)} · ${r.count} 请求</small></div><div class="right">${tok(r.total)} · ${estimate(r)}<small class="truncate">TTFT ${r.ttftApprox && r.ttft != null ? '~' : ''}${time(r.ttft)} · ${speed(r)} t/s · ${time(r.duration)}</small></div></div>`,
      )
      .join('') || empty('等待首个回合')) +
    '</div>'
  )
}
function filters(f) {
  return `<div class="controls">${select('scope', scopes, f.scope, '范围')}${f.scope === 'today' ? '' : select('range', ranges, f.range, '时间')}${select('agent', { '': '全部 Agent', ...agents }, f.agent, 'Agent')}</div>
    ${f.range === 'custom' && f.scope !== 'today' ? `<div class="controls"><input id="from" aria-label="开始日期" type="date" value="${f.from}"><input type="date" id="to" aria-label="结束日期" value="${f.to}"></div>` : ''}
    <div class="controls">${tab === 'stats' ? select('type', types, f.type, '视图') : ''}<input id="search" style="width:48%" placeholder="搜索模型、路径、会话 ID" aria-label="搜索" value="${esc(f.search)}" type="search"></div>`
}
function costCard(r) {
  return `<div class="card hero"><small>API 等价估算 · ${S.cfg.currency}</small><div class="big">${money(r.cost)}</div>${coverage(r)}
    ${pair('普通输入', money(r.inCost))}${pair('缓存读取', money(r.readCost))}${pair('缓存写入', money(r.writeCost))}${pair('输出', money(r.outCost))}
    ${pair('缓存读取节省', money(r.saved))}</div>`
}
function charts(data) {
  const days = data.calendar || []
  const map = new Map(days),
    max = Math.max(...map.values(), 0)
  const end = q.range === 'custom' && q.scope !== 'today' ? new Date(q.to + 'T12:00:00') : new Date()
  const cells = []
  for (let i = 363; i >= 0; i--) {
    const d = new Date(end)
    d.setDate(end.getDate() - i)
    const k = day(d),
      n = map.get(k) || 0
    cells.push(`<i title="${k} · ${num(n)}" style="--h:${n ? 20 + 80 * Math.sqrt(n / max) : 0}%"></i>`)
  }
  return `<section class="card">${heading('Token 趋势', btn('type', '每日明细', 'daily'))}<div id="trend"></div></section>
  <section class="card"><div class="split"><h3>活动热力图</h3><small>近 52 周 · 筛选内</small></div><div class="heat">${cells.join('')}</div><small>${num(max)} Token / 活跃峰值日</small></section>`
}
function pager(data, f) {
  return data.count > f.limit
    ? `<div class="split">${btn('page', '上一页', -1)}<small>${1 + Math.floor(f.offset / f.limit)} / ${Math.ceil(data.count / f.limit)}</small>${btn('page', '下一页', 1)}</div>`
    : ''
}
function details(data, f) {
  return (
    '<div class="card">' +
    data.rows
      .map((r) => {
        const title = f.type === 'requests' ? r.model : f.type === 'projects' ? base(r.key) : r.key
        return `<details><summary>${esc(title)} · ${tok(r.total)} · ${estimate(r)}</summary>
       <small>${esc(r.session || r.key)} · ${stamp(r.at)}</small>
       ${f.type === 'requests' ? pair('智能体', agents[r.agent]) + pair('项目', r.project) + pair('回合', '#' + r.turn) + (r.session !== r.sourceSession ? pair('子任务', r.sourceSession) : '') : ''}
       ${kpis([
         ['普通输入', num(r.input)],
         ['缓存读取', num(r.cached)],
         ['缓存写入', num(r.write)],
         ['输出', num(r.output)],
         ['首字延迟', (r.ttftApprox && r.ttft != null ? '~' : '') + time(r.ttft)],
         ['速度', speed(r) + ' t/s'],
         ['请求', r.count || 1],
         ['耗时', time(r.duration)],
         ['推理', num(r.reasoning)],
       ])}
       ${f.type === 'cost' ? costCard(r) : ''}</details>`
      })
      .join('') +
    '</div>' +
    pager(data, f)
  )
}
async function loadReport() {
  const id = ++nonce,
    f = { ...query() }
  const data = await request('report', f)
  if (id !== nonce || !$('result')) return
  const t = data.total
  if (data.count && f.offset >= data.count) {
    query().offset = 0
    return loadReport()
  }
  lastReport = data.count
  const footer = `<div class="controls">${tab === 'stats' ? select('exportType', Object.fromEntries(Object.entries(types).filter(([k]) => k !== 'overview')), f.type === 'overview' ? 'daily' : f.type, '导出范围') : ''}${btn('export', 'CSV', 'csv')}${btn('export', 'JSON', 'json')}</div>`
  if (!t.count) {
    $('result').innerHTML =
      empty('该范围暂无用量记录') + (tab === 'cost' ? btn('prices', '管理模型单价') : '')
    return
  }
  const main =
    tab === 'cost'
      ? costCard(t) + btn('prices', '管理单价与别名', '', 'full') + heading('模型费用') + details(data, f)
      : `<div class="card hero"><small>累计用量 · Token</small><div class="big" title="${num(t.total)}">${tok(t.total)}</div>${kpis(
          [
            ['请求数', num(t.count)],
            ['会话数', num(t.sessions)],
            ['回合数', num(t.turns)],
            ['平均速度', speed(t) + ' t/s'],
            ['缓存命中', pct(t.hit)],
            ['估算费用', money(t.cost)],
          ],
        )}${coverage(t)}</div>` +
        (f.type === 'overview'
          ? charts(data) +
            heading('模型排行', btn('type', '展开', 'models')) +
            '<div class="card">' +
            ranks(data.models, t.total) +
            '</div>' +
            heading('Agent 分布') +
            '<div class="card">' +
            ranks(data.agents, t.total) +
            '</div>'
          : details(data, f))
  $('result').innerHTML = main + heading('导出筛选结果') + footer
  if ($('trend')) {
    const chart = await request('report', { ...f, type: 'trend', limit: 100, offset: 0, compress: true })
    if (id !== nonce || !$('trend')) return
    const arr = chart.rows,
      max = Math.max(...arr.map((r) => r.total), 1)
    $('trend').innerHTML =
      `<div class="chart">${arr.map((r) => `<i title="${esc(r.key)} · ${num(r.total)}" style="--h:${r.total ? Math.max(2, (100 * r.total) / max) : 0}%"></i>`).join('')}</div><div class="split"><small>${esc(arr[0]?.key)}</small><small>${esc(arr.at(-1)?.key)}</small></div>` +
      (chart.count > 100 ? `<small>显示前 100 天，共 ${chart.count} 天。可按日期缩小范围。</small>` : '')
  }
}
function gitPage() {
  if (!S.cfg.showGit) return empty('Git 监控已关闭') + btn('settings', '打开设置')
  if (!S.git.length) return empty('尚未发现本地 Git 仓库')
  return (
    heading('仓库状态', `<small>${S.git.length} 个仓库</small>`) +
    S.git
      .map(
        (g, i) => `<section class="card">
    <div class="split"><h3>${esc(g.name)}</h3><span class="pill">${g.changed ? '有更改' : '干净'}</span></div>
    ${pair('分支', g.branch)}${pair('领先 / 落后', '↑' + g.ahead + '  ↓' + g.behind)}
    ${kpis([
      ['已暂存', g.staged],
      ['未暂存', g.unstaged],
      ['未跟踪', g.untracked],
      ['冲突', g.conflicts],
      ['新增行', '+' + g.added],
      ['删除行', '−' + g.removed],
    ])}
    ${g.changed ? heading(g.changed + ' 个文件', btn('files', '查看变更', i)) : ''}</section>`,
      )
      .join('') +
    '<p class="hint">与本地上游引用比较，不自动拉取。行数仅统计已跟踪文件的文本变化。</p>'
  )
}
function render() {
  nonce++
  $('app').removeAttribute('aria-busy')
  $('app').innerHTML =
    `<div class="top"><header><div class="row"><span class="mark">${icon('pulse')}</span><b>用量中心</b></div><div class="row"><small>${new Date(S.updated).toLocaleTimeString('zh-CN')}</small>${action('refresh', '立即刷新')}${action('settings', '设置')}</div></header><nav>${Object.entries(
      tabs,
    )
      .map(([k, v]) => btn('tab', v, k, k === tab ? 'active' : ''))
      .join('')}</nav></div>
    <main>${tab === 'live' ? live() : tab === 'git' ? gitPage() : filters(query()) + '<div id="result"><p class="empty">读取中…</p></div>'}</main>`
  if ($('result')) loadReport().catch(fail)
}

async function picker() {
  modal(
    '固定会话',
    `<div class="controls">${select('pickAgent', { '': '全部 Agent', ...agents }, '', '选择智能体')}${btn('follow', '自动跟随')}</div><input id="keyword" type="search" placeholder="搜索标题、项目、会话 ID" aria-label="搜索会话"><div id="pickList"></div>`,
  )
  $('keyword').focus()
  await showList(0)
}
let pickSeq = 0
async function showList(offset) {
  const seq = ++pickSeq
  const r = await request('sessions', { offset, agent: $('pickAgent').value, search: $('keyword').value })
  if (seq !== pickSeq || !$('pickList')) return
  dialogPage = offset
  $('pickList').innerHTML =
    heading(
      r.count + ' 个会话',
      `<div class="row">${offset ? btn('more', '上一页', -60) : ''}${offset + 60 < r.count ? btn('more', '下一页', 60) : ''}</div>`,
    ) +
    '<div class="list">' +
    r.items
      .map(
        (s) =>
          `<button data-do="pin" data-value="${esc(s.key)}"><span class="truncate">${esc(s.title)}</span><small class="truncate">${agents[s.source]} · ${esc(base(s.project))} · ${stamp(s.updatedAt)}</small></button>`,
      )
      .join('') +
    '</div>'
}
async function files(i, offset = 0) {
  const list = await request('git', { index: i, offset })
  modal(
    S.git[i].name + ' · 文件变更',
    `<p class="hint">左列依次为暂存区、工作区状态，?? 表示未跟踪。</p>` +
      list
        .map(
          (f) =>
            `<div class="file"><code>${esc(f.status.replaceAll(' ', '·'))}</code><span>${esc(f.path)}</span></div>`,
        )
        .join('') +
      `<div class="controls">${offset > 0 ? btn('files', '上一页', i + ':' + (offset - 100)) : ''}${offset + 100 < S.git[i].changed ? btn('files', '下一页', i + ':' + (offset + 100)) : ''}</div>`,
  )
}
const numeric = (k, v, title, min, max, step = 1) =>
  `<label>${esc(title)}<input id="${k}" type="number" required value="${v ?? ''}" min="${min}" max="${max}" step="${step}"></label>`
const check = (k, v, t) => `<label><input type="checkbox" id="${k}" ${v ? 'checked' : ''}> ${esc(t)}</label>`
function order(style) {
  const list = settings.custom[style] || settings.layouts[style]
  $('order').innerHTML = [...new Set([...list, ...Object.keys(settings.labels)])]
    .map(
      (k) =>
        `<div class="order" data-key="${k}">${check('i-' + k, list.includes(k), settings.labels[k])}${btn('up', '↑', k)}${btn('down', '↓', k)}</div>`,
    )
    .join('')
}
function captureOrder() {
  const selected = [...$('order').children]
    .filter((d) => d.querySelector('input').checked)
    .map((d) => d.dataset.key)
  if (!selected.length) throw Error('至少保留一项指标')
  settings.custom[settings.current] = selected
}
async function preferences() {
  settings = await request('options')
  const c = settings.cfg
  settings.current = c.style
  modal(
    '用量中心设置',
    `<form id="prefs">
    <div class="grid"><label>状态栏模式${select('style', { standard: '标准', mini: '精简', detail: '详细' }, c.style, '模式')}</label>
    ${numeric('summaryWidth', c.summaryWidth, '字符上限', 24, 64)}
    <label>计数单位${select('units', { k: 'k / M / B', zh: '万 / 亿' }, c.units, '单位')}</label>
    <label>币种${select('currency', { CNY: '人民币', USD: '美元' }, c.currency, '币种')}</label>
    ${numeric('fx', c.fx, '1 美元折合人民币', 0.0001, 10000, 'any')}${numeric('interval', c.interval, '工作刷新（秒）', 1, 60)}
    ${numeric('idle', c.idle, '空闲刷新（秒）', 2, 300)}${numeric('gitInterval', c.gitInterval, 'Git 刷新（秒）', 2, 300)}</div>
    <details><summary>状态栏显示与排序</summary><div id="order"></div></details>
    <details><summary>本地数据源</summary>${Object.entries(agents)
      .map(([k, t]) => pair(t, S.diag.byAgent[k]) + check(k, c[k] !== false, '启用 ' + t))
      .join(
        '',
      )}<p>${check('showGit', c.showGit !== false, '启用 Git 页面与只读采集')}</p><p class="hint">自定义路径可在 Orca 插件设置中修改。</p></details>
    <button type="submit" class="primary full">保存设置</button></form>
    ${heading('本地数据')}${pair('会话 / 已归档', S.diag.sessions + ' / ' + S.diag.archived)}${pair('请求 / 读取失败', S.diag.requests + ' / ' + S.diag.failures)}${pair('跳过无效行', S.diag.skipped)}
    <div class="controls">${btn('prices', '模型价格')}${btn('index', '重建索引', 'rebuild')}${btn('purge', '清除历史', '', 'warn')}</div>`,
  )
  order(c.style)
  $('prefs').onsubmit = async (ev) => {
    ev.preventDefault()
    try {
      captureOrder()
      const next = { custom: settings.custom }
      for (const k of [
        'style',
        'currency',
        'units',
        'fx',
        'summaryWidth',
        'idle',
        'interval',
        'gitInterval',
        'showGit',
        ...Object.keys(agents),
      ]) {
        const node = $(k)
        next[k] =
          node.type === 'checkbox' ? node.checked : node.type === 'number' ? node.valueAsNumber : node.value
      }
      S = await request('preferences', next)
      $('dialog').close()
      render()
      toast('设置已保存')
    } catch (e) {
      fail(e)
    }
  }
}
async function prices() {
  priceInfo = await request('prices')
  const p = priceInfo
  const models = [
    ...new Set([
      ...p.models.map((m) => m.model),
      ...Object.keys(p.prices.custom),
      ...Object.keys(p.prices.aliases),
    ]),
  ]
  modal(
    '离线模型价格',
    `<p class="hint">内置 ${p.priceCount} 项 · ${p.priceDate} · 美元 / 百万 Token<br>修改后按现价重算所有历史费用。</p>
  <label>模型名<input class="full" id="model" list="models" placeholder="输入或选择模型"></label>
  <datalist id="models">${[...models, ...p.keys].map((k) => `<option value="${esc(k)}"></option>`).join('')}</datalist>
  <p class="hint">映射别名时填写目标模型，留空则使用下方自定义单价。</p><input id="alias" list="models" class="full" aria-label="目标模型" placeholder="目标模型名（可选）">
  <div class="grid heading">${units.map((k, i) => numeric('rate' + i, null, ['普通输入', '输出', '缓存读取', '缓存写入'][i], 0, 999999999, 'any')).join('')}</div>
  <div class="controls">${btn('rate', '保存单价或别名', '', 'primary')}${btn('delrate', '移除覆盖')}</div>
  <div class="controls">${btn('import', '导入 JSON')}${btn('pricefile', '导出配置')}${btn('reset', '恢复内置')}</div>
  <input hidden id="importFile" type="file" accept=".json">
  ${heading('已发现的模型')}<div class="list">${models.map((k) => btn('edit', k + (p.prices.aliases[k] ? ' → ' + p.prices.aliases[k] : p.prices.custom[k] ? ' · 自定义' : p.models.find((m) => m.model === k)?.rate ? '' : ' · 价格未知'), k)).join('')}</div>`,
  )
  $('importFile').onchange = async () => {
    try {
      const file = $('importFile').files[0]
      if (!file || file.size > 150000) throw Error('请选择小于 150 KB 的 JSON 配置')
      const json = JSON.parse(await file.text())
      if (!json.custom || !json.aliases) throw Error('缺少 custom 或 aliases')
      await savePrices(json)
    } catch (e) {
      fail(e)
    }
  }
}
async function populate(model) {
  $('model').value = model
  const name = model.trim().toLowerCase()
  $('alias').value = priceInfo.prices.aliases[name] || ''
  const { rate } = await request('prices', { model: name })
  if (!$('model') || $('model').value !== model) return
  units.forEach((k, i) => ($('rate' + i).value = rate?.[k] ?? ''))
}
async function savePrices(next) {
  S = await request('setPrices', next)
  render()
  await prices()
  $('message').textContent = '价格已更新，历史费用已重算'
}
async function changeRate(remove) {
  const model = $('model').value.trim().toLowerCase(),
    alias = $('alias').value.trim().toLowerCase()
  if (!model) throw Error('请输入模型名称')
  const p = structuredClone(priceInfo.prices)
  delete p.custom[model]
  delete p.aliases[model]
  if (!remove && alias) {
    if (alias === model || !(await request('prices', { model: alias })).rate || p.aliases[alias])
      throw Error('请选择有价格的原始模型')
    p.aliases[model] = alias
  } else if (!remove) {
    p.custom[model] = Object.fromEntries(units.map((k, i) => [k, $('rate' + i).valueAsNumber]))
  }
  await savePrices(p)
}
async function save(name, data) {
  if (!window.orca.files?.saveAs) throw Error('请在 Orca 桌面版面板中保存')
  const result = await window.orca.files.saveAs({
    suggestedName: name,
    data,
    mimeType: name.endsWith('.csv') ? 'text/csv' : 'application/json',
  })
  if (result.status === 'saved') {
    $('dialog').close()
    toast('已保存 ' + name)
  }
}
function csvCell(v) {
  let s = String(v ?? '')
  if (typeof v === 'string' && /^[\s]*[=+\-@]/.test(s)) s = "'" + s
  return '"' + s.replaceAll('"', '""') + '"'
}
async function prepare(format) {
  const f = { ...query(), type: $('exportType')?.value || 'models', offset: 0, limit: 100 }
  const all = []
  modal('生成导出文件', '<p>正在读取筛选结果…</p>')
  do {
    const data = await request('export', f)
    f.id = data.id
    if (!$('dialog').open) return
    all.push(...data.rows)
    if (!data.rows.length || all.length >= data.count) break
    f.offset = all.length
  } while (true)
  if (!all.length) throw Error('没有可导出的数据')
  const keys = [...new Set(all.flatMap((r) => Object.keys(r)))]
  const body =
    format === 'json'
      ? JSON.stringify(all, null, 2)
      : '\uFEFF' +
        [keys, ...all.map((r) => keys.map((k) => r[k]))].map((row) => row.map(csvCell).join(',')).join('\r\n')
  if (new TextEncoder().encode(body).length > 64 * 1024 * 1024) throw Error('文件超过 64 MB，请缩小筛选范围')
  download = { name: 'usage-' + f.type + '-' + day(Date.now()) + '.' + format, body }
  modal(
    '导出已就绪',
    `<p>${types[f.type]} · ${all.length} 行，金额单位为美元，时间为毫秒时间戳。包含项目路径和会话标识，不含对话正文。</p>${btn('save', '另存为', '', 'primary full')}`,
  )
}
async function click(el) {
  const a = el.dataset.do,
    v = el.dataset.value
  switch (a) {
    case 'close':
      return $('dialog').close()
    case 'tab':
      tab = v
      break
    case 'pick':
      return picker()
    case 'more':
      return showList(dialogPage + Number(v))
    case 'follow':
    case 'pin':
      S = await request('pin', { key: v || null })
      $('dialog').close()
      break
    case 'scope':
      tab = 'cost'
      cq.scope = v
      cq.offset = 0
      cq.range = 'all'
      cq.search = ''
      cq.agent = ''
      break
    case 'drill':
      tab = 'stats'
      q.scope = v
      q.range = 'all'
      q.type = 'overview'
      q.offset = 0
      q.search = ''
      q.agent = ''
      break
    case 'type':
      q.type = v
      q.offset = 0
      break
    case 'page': {
      const f = query()
      f.offset = Math.max(
        0,
        Math.min(Math.floor((lastReport - 1) / f.limit) * f.limit, f.offset + Number(v) * f.limit),
      )
      break
    }
    case 'refresh':
      el.disabled = true
      try {
        S = await request('refresh')
        toast('已刷新')
      } finally {
        el.disabled = false
      }
      break
    case 'files':
      return files(...v.split(':').map(Number))
    case 'settings':
      return preferences()
    case 'prices':
      return prices()
    case 'rate':
    case 'delrate':
      return changeRate(a === 'delrate')
    case 'edit':
      await populate(v)
      $('dialog').scrollTop = 0
      return
    case 'pricefile':
      return save('orca-prices.json', JSON.stringify(priceInfo.prices, null, 2))
    case 'import':
      return $('importFile').click()
    case 'reset':
      return modal('恢复内置价表', '<p>这将清除所有自定义价格和别名。</p>' + btn('confirmReset', '确认恢复'))
    case 'confirmReset':
      return savePrices({})
    case 'export':
      return prepare(v)
    case 'save':
      return save(download.name, download.body)
    case 'up':
    case 'down': {
      const row = el.closest('.order')
      if (a === 'up') row.previousElementSibling?.before(row)
      else row.nextElementSibling?.after(row)
      return
    }
    case 'purge':
      return modal(
        '清除历史统计',
        '<p>将删除本插件的统计缓存并从现存日志重新建立索引。已删除会话的统计将永久丢失，原始会话文件不受影响。</p>' +
          btn('index', '确认清除', 'purge', 'warn'),
      )
    case 'index':
      S = await request('index', { action: v })
      $('dialog').close()
      toast('索引已更新')
      break
  }
  render()
  window.scrollTo(0, 0)
}
$('dialog').addEventListener('close', () => {
  download = null
  if (S) render()
})
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('button[data-do]')
  if (el) {
    ev.preventDefault()
    click(el).catch(fail)
  }
})
let debounce
document.addEventListener('input', (ev) => {
  if (!['search', 'keyword'].includes(ev.target.id)) return
  clearTimeout(debounce)
  if (ev.target.id === 'keyword')
    debounce = setTimeout(() => {
      if ($('keyword')) showList(0).catch(fail)
    }, 150)
  else {
    query().search = ev.target.value
    query().offset = 0
    debounce = setTimeout(() => {
      if ($('result')) loadReport().catch(fail)
    }, 200)
  }
})
document.addEventListener('change', (ev) => {
  const { id, value } = ev.target
  if (['scope', 'range', 'type', 'from', 'to', 'agent'].includes(id)) {
    const f = query()
    f[id] = value
    f.offset = 0
    render()
  } else if (id === 'pickAgent') showList(0).catch(fail)
  else if (id === 'model') populate(value).catch(fail)
  else if (id === 'style') {
    try {
      captureOrder()
      settings.current = value
      order(value)
    } catch (e) {
      ev.target.value = settings.current
      fail(e)
    }
  }
})
bridge.on('usage.home', () => {
  tab = 'live'
  if (S) render()
})
bridge.on('usage.updated', (s) => {
  const changed =
    s.key !== S?.key ||
    s.version !== S?.version ||
    s.mode !== S?.mode ||
    s.projectPath !== S?.projectPath ||
    day(s.updated) !== day(S?.updated || 0)
  S = s
  if ($('dialog').open) return
  if (tab === 'live' || (tab === 'git' && changed)) {
    const y = scrollY,
      opened = [...document.querySelectorAll('main details')].map((d) => d.open)
    render()
    document.querySelectorAll('main details').forEach((d, i) => (d.open = !!opened[i]))
    window.scrollTo(0, y)
  } else if (changed && $('result') && !document.querySelector('main details[open]')) loadReport().catch(fail)
})
request('state')
  .then((s) => {
    S = s
    render()
  })
  .catch((e) => {
    $('app').textContent = '加载失败 · ' + String(e.message)
    fail(e)
  })
