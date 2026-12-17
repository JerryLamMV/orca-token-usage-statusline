export const names = { codex: 'Codex', kimi: 'Kimi Code', dsh: 'DeepSeek Harness', pi: 'pi' }
export const layouts = {
  standard: ['speed', 'turn', 'today', 'git'],
  mini: ['speed', 'turn', 'git'],
  detail: ['agent', 'model', 'speed', 'ttft', 'turn', 'cache', 'today', 'git'],
}
export const labels = {
  speed: '生成速度',
  turn: '本轮',
  session: '会话累计',
  today: '今日',
  cost: '会话费用',
  git: 'Git 状态',
  ttft: '首字延迟',
  model: '模型',
  agent: '智能体',
  project: '项目',
  cache: '缓存命中率',
  rounds: '回合数',
  duration: '耗时',
}
const clamp = (x, d, min, max) => (Number.isFinite(+x) ? Math.max(min, Math.min(+x, max)) : d)
export function configFor(s = {}, saved = {}) {
  const style = Object.hasOwn(layouts, s.style) ? s.style : 'standard'
  const custom = Array.isArray(saved[style])
    ? [...new Set(saved[style].filter((k) => Object.hasOwn(labels, k)))]
    : []
  return {
    ...s,
    style,
    summaryWidth: clamp(s.summaryWidth, 64, 24, 64),
    currency: s.currency === 'USD' ? 'USD' : 'CNY',
    interval: clamp(s.interval, 1, 1, 60),
    idle: clamp(s.idle, 10, 2, 300),
    gitInterval: clamp(s.gitInterval, 5, 2, 300),
    fx: clamp(s.fx, 7, 0.0001, 10000),
    layout: custom.length ? custom : layouts[style],
  }
}
export function tokens(n, style = 'k') {
  if (!Number.isFinite(n)) return '—'
  const units =
    style === 'zh'
      ? [
          [1e8, '亿'],
          [1e4, '万'],
        ]
      : [
          [1e9, 'B'],
          [1e6, 'M'],
          [1e3, 'k'],
        ]
  for (const [v, label] of units) if (n >= v) return Number((n / v).toFixed(n >= 10 * v ? 1 : 2)) + label
  return String(n)
}
export function gitText(git, mini = false) {
  if (!git.length) return ''
  const sum = (k) => git.reduce((a, g) => a + g[k], 0)
  const parts = [
    git.length === 1 ? git[0].branch : git.length + ' repos',
    sum('ahead') ? '↑' + sum('ahead') : '',
    sum('behind') ? '↓' + sum('behind') : '',
  ]
  if (!mini && sum('changed')) parts.push(sum('changed') + ' files', '+' + sum('added'), '−' + sum('removed'))
  if (sum('conflicts')) parts.push('!' + sum('conflicts'))
  return '⎇ ' + parts.filter(Boolean).join(' ')
}
export function status(s, cfg) {
  const { turn, session, today, project, last, mode, live, elapsed, git } = s
  const missing = mode === 'unknown',
    mini = cfg.style === 'mini'
  const tok = (n) => tokens(n, cfg.units)
  const cost =
    session.cost == null
      ? '价格未知'
      : (session.unknown ? '部分' : '') +
        '≈' +
        (cfg.currency === 'CNY' ? '¥' : '$') +
        (session.cost * (cfg.currency === 'CNY' ? cfg.fx : 1)).toFixed(2)
  const speed = last?.speed
    ? (last.approx ? '~' : '') + last.speed.toFixed(1) + ' t/s'
    : live
      ? '生成中'
      : '— t/s'
  const seconds = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(1) + 's')
  const parts = {
    speed: missing ? '选择会话' : speed + (live ? ' ' + seconds(elapsed) : ''),
    turn: (mini ? '' : '本轮 ') + (missing ? '—' : tok(turn.total)),
    session: (mini ? '' : '会话 ') + (missing ? '—' : tok(session.total)),
    today: '今日 ' + tok(today.total),
    project: '项目 ' + tok(project.total),
    cost: missing ? '' : cost,
    git: gitText(git, mini),
    agent: names[s.agent],
    model: s.model,
    ttft: 'TTFT ' + (last?.ttftApprox && last.ttft != null ? '~' : '') + seconds(last?.ttft),
    cache: '缓存 ' + (session.hit == null ? '—' : Math.round(session.hit) + '%'),
    rounds: (missing ? '—' : s.rounds) + ' 回合',
    duration: '耗时 ' + seconds(live ? elapsed : turn.duration),
  }
  const visible = cfg.layout.map((k) => parts[k]).filter(Boolean)
  const prefix = mode === 'pinned' ? '[固定] ' : ''
  let sep = mini ? ' · ' : ' │ '
  let text = prefix + visible.join(sep)
  if (text.length > cfg.summaryWidth) {
    sep = '│'
    text = prefix + visible.join(sep)
  }
  if (text.length > cfg.summaryWidth && parts.git && visible.includes(parts.git)) {
    const compact =
      git.length === 1
        ? git[0].branch.slice(0, 11) + (git[0].changed ? ' ±' + git[0].changed : '')
        : git.length + '仓库'
    visible[visible.indexOf(parts.git)] = '⎇ ' + compact
    text = prefix + visible.join(sep)
  }
  if (text.length > cfg.summaryWidth) {
    while (visible.length > 1 && (prefix + visible.join(sep)).length > cfg.summaryWidth - 2) visible.pop()
    text = (prefix + visible.join(sep)).slice(0, cfg.summaryWidth - 2) + ' …'
  }
  const tooltip = [
    (names[s.agent] || '') + ' ' + (s.model || ''),
    parts.speed + ' · ' + parts.ttft,
    [
      '本轮 ' + (missing ? '—' : tok(turn.total)),
      ...(cfg.layout.includes('session') ? ['会话 ' + (missing ? '—' : tok(session.total))] : []),
      parts.today,
    ].join(' / '),
    [parts.project, parts.cache, ...(cfg.layout.includes('cost') ? [parts.cost] : [])]
      .filter(Boolean)
      .join(' · '),
    gitText(git),
    '点击打开用量中心',
  ]
    .filter(Boolean)
    .join('  ｜  ')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    text: text.trim() || '用量中心',
    tooltip: tooltip.slice(0, 160),
    tone: git.some((g) => g.conflicts) ? 'warning' : live ? 'success' : 'neutral',
  }
}
