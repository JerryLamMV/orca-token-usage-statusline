// Incremental JSONL readers. Keep counters and timing only, never tool arguments/results.
import fs from 'node:fs'
import path from 'node:path'
import { cleanTitle, normalizeModelName, parseIsoMs } from './common.ts'

const num = (x) => (Number.isFinite(+x) && +x > 0 ? +x : 0)
const pieces = (c) => (Array.isArray(c) ? c : typeof c === 'string' ? [{ text: c }] : [])
const plain = (c) =>
  pieces(c)
    .map((x) => x?.text || '')
    .join(' ')
    .trim()
export function transcript(source, file) {
  const s = { source, sessionId: path.basename(file, '.jsonl'), title: '', steps: [], turnCount: 0 }
  const seen = new Set()
  let start = 0,
    first = 0,
    chars = 0,
    currentTurn = '',
    lastTotal = 0,
    explicitTurns = false
  const begin = (t) => {
    start = t
    first = chars = 0
  }
  function turn(t, id) {
    if (!id || id !== currentTurn) {
      s.turnCount++
      currentTurn = id || String(s.turnCount)
    }
    s.since = t
    begin(t)
  }
  function add(usage, t, model, id) {
    const cached = num(usage.cached_input_tokens ?? usage.cache_read_input_tokens)
    const input = Math.max(0, num(usage.input_tokens) - cached)
    const cacheWrite = num(usage.cache_write_input_tokens ?? usage.cache_creation_input_tokens)
    const output = num(usage.output_tokens)
    if (!input && !output && !cached && !cacheWrite) return
    const startedAt = start || t
    const durMs = t > startedAt && t - startedAt < 3_600_000 ? t - startedAt : null
    const ttftMs = first && first >= startedAt && first <= t && start ? first - startedAt : null
    const step = {
      id,
      turnId: currentTurn,
      turnIndex: s.turnCount || 1,
      startedAt,
      endedAt: t,
      durMs,
      ttftMs,
      model: normalizeModelName(model) || s.model,
      input,
      cached,
      cacheWrite,
      output,
      reasoning: num(usage.reasoning_output_tokens ?? usage.output_tokens_details?.thinking_tokens),
      chars: chars,
    }
    s.steps.push(step)
    s.model = step.model
    begin(t)
  }
  function codex(type, p, t) {
    const kind = p.type || ''
    if (type === 'session_meta') {
      s.parent = p.parent_thread_id || p.source?.subagent?.thread_spawn?.parent_thread_id
      s.sessionId = (s.parent || p.source?.subagent ? p.id : p.session_id || p.id) || s.sessionId
      s.cwd = p.cwd
    } else if (type === 'turn_context') {
      s.cwd = p.cwd || s.cwd
      s.model = normalizeModelName(p.model) || s.model
      if (!start) begin(t)
    } else if (type === 'event_msg') {
      if (kind === 'task_started') {
        explicitTurns = true
        turn(t, p.turn_id)
      } else if (kind === 'task_complete' || kind === 'turn_aborted') {
        const step = s.steps.findLast((r) => r.turnIndex === s.turnCount)
        if (step && num(p.time_to_first_token_ms)) {
          const head = s.steps.find((r) => r.turnIndex === s.turnCount)
          head.ttftMs = p.time_to_first_token_ms
          head.actualTtft = true
        }
        s.since = 0
      } else if (kind === 'user_message') {
        if (!explicitTurns && (!s.since || s.steps.at(-1)?.turnIndex === s.turnCount)) turn(t)
        if (!s.title && p.message) s.title = cleanTitle(p.message)
      } else if (kind === 'item_completed') {
        const a = p.item || {}
        if (a.type === 'UserMessage' && !s.title) s.title = cleanTitle(plain(a.content), '')
        if (
          ['AgentMessage', 'Reasoning'].includes(a.type) &&
          p.started_at_ms >= start &&
          p.started_at_ms <= t
        )
          first = Math.min(first || t, p.started_at_ms)
      } else if (kind === 'token_count') {
        const info = p.info
        const total = info?.total_token_usage?.total_tokens
        if (info?.last_token_usage && (!total || total !== lastTotal) && !s.hasRecords) {
          add(info.last_token_usage, t, s.model, total ? 'sum:' + total : null)
          lastTotal = total
        }
      }
    } else if (type === 'response_item') {
      if (kind === 'message') {
        const text = plain(p.content)
        if (
          p.role === 'user' &&
          text &&
          !/^<(environment_context|permissions|skills|instructions)|^# AGENTS\.md/.test(text)
        ) {
          if (!s.title) s.title = cleanTitle(text)
          if (!explicitTurns && (!s.since || s.steps.at(-1)?.turnIndex === s.turnCount)) turn(t)
          begin(t)
        } else if (p.role === 'assistant') {
          first ||= t
          chars += text.length
        }
      } else if (kind.endsWith('_call_output')) {
        begin(t)
      } else if (kind.endsWith('_call') && kind !== 'web_search_call') {
        first ||= t
      } else if (kind === 'reasoning') first ||= t
    } else if (type === 'token_usage_record' && p.usage) {
      const total = p.thread_token_usage?.total_tokens
      const id = p.response_id || (total ? 'sum:' + total : null)
      if (id && seen.has(id)) return
      if (id) seen.add(id)
      if (!s.hasRecords && total && total === lastTotal) {
        s.hasRecords = true
        return
      }
      s.hasRecords = true
      lastTotal = total
      add(p.usage, t, p.model, id)
      if (s.steps.length) s.steps.at(-1).rootTurn = p.root_turn_id
    }
  }
  return {
    s,
    line(raw) {
      if (!raw) return
      try {
        const row = JSON.parse(raw)
        const t = parseIsoMs(row.timestamp)
        codex(row.type, row.payload || {}, t)
      } catch {
        s.skipped = (s.skipped || 0) + 1
      }
    },
  }
}

// Never split a UTF-8 character or publish an unfinished JSON record on append.
export function reader() {
  const cache = new Map()
  function read(source, file, stat = fs.statSync(file)) {
    let c = cache.get(file)
    if (c && c.size === stat.size && c.mtime === stat.mtimeMs && c.ino === stat.ino) return c.parser.s
    if (!c || c.ino !== stat.ino || stat.size <= c.size || c.final) {
      c = { parser: transcript(source, file), offset: 0, ino: stat.ino }
    }
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.allocUnsafe(256 * 1024)
      let pos = c.offset,
        rest = Buffer.alloc(0)
      while (pos < stat.size) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, stat.size - pos), pos)
        if (!n) break
        pos += n
        const all = Buffer.concat([rest, buf.subarray(0, n)])
        const end = all.lastIndexOf(10)
        if (end >= 0) {
          for (const line of all.toString('utf8', 0, end).split('\n')) c.parser.line(line)
          c.offset = pos - (all.length - end - 1)
        }
        rest = all.subarray(end + 1)
      }
      if (rest.length && rest.toString().trimEnd().endsWith('}')) {
        try {
          JSON.parse(rest.toString())
          c.parser.line(rest.toString())
          c.final = true
        } catch {}
      }
    } finally {
      fs.closeSync(fd)
    }
    c.size = stat.size
    c.mtime = stat.mtimeMs
    c.parser.s.updatedAt = stat.mtimeMs
    cache.set(file, c)
    return c.parser.s
  }
  return {
    read,
    prune(files) {
      for (const file of cache.keys()) if (!files.has(file)) cache.delete(file)
    },
  }
}
