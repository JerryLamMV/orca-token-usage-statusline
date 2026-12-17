import path from 'node:path'
import fs from 'node:fs'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
const run = promisify(execFile)
const options = { windowsHide: true, timeout: 5000, maxBuffer: 2 * 1024 * 1024 }
export async function openPanel() {
  const bins =
    process.platform === 'win32'
      ? [
          path.join(path.dirname(process.execPath), 'resources', 'bin', 'orca.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
        ]
      : [
          '/Applications/Orca.app/Contents/Resources/bin/orca',
          '/opt/homebrew/bin/orca',
          '/usr/local/bin/orca',
          '/usr/bin/orca',
        ]
  const bin = bins.find((p) => path.isAbsolute(p) && fs.existsSync(p)) || 'orca'
  const { stdout } = await run(bin, ['plugin', 'list'], options)
  const key = stdout.match(/^([\w-]+\.token-usage-statusbar)\s+/m)?.[1] || 'local.token-usage-statusbar'
  await run(bin, ['plugin', 'open', key, '--panel', 'usage'], options)
}
export function parseStatus(status, diff) {
  const lines = status.split('\0').filter(Boolean)
  const top = lines.shift() || ''
  const branch = top.replace(/^## (?:No commits yet on |Initial commit on )?/, '').split('...')[0]
  const files = []
  let unstaged = 0,
    changed = 0,
    untracked = 0,
    staged = 0,
    added = 0,
    removed = 0,
    conflicts = 0
  for (let i = 0; i < lines.length; i++) {
    const xy = lines[i].slice(0, 2)
    files.push({ status: xy, path: lines[i].slice(3) })
    if (xy !== '??' && xy[1] !== ' ') unstaged++
    if (xy === '??') untracked++
    else if (xy[0] !== ' ') staged++
    if (/U|AA|DD/.test(xy)) conflicts++
    if (/[RC]/.test(xy)) i++
    changed++
  }
  for (const line of diff.split('\n')) {
    const parts = line.split('\t')
    added += Number(parts[0]) || 0
    removed += Number(parts[1]) || 0
  }
  return {
    branch,
    files,
    unstaged,
    changed,
    staged,
    untracked,
    conflicts,
    added,
    removed,
    ahead: Number(top.match(/ahead (\d+)/)?.[1] || 0),
    behind: Number(top.match(/behind (\d+)/)?.[1] || 0),
  }
}
async function git(cwd, ...args) {
  const { stdout } = await run(
    'git',
    ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args],
    {
      ...options,
      cwd,
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    },
  )
  return stdout
}
export async function repositories(cwd, workspace = cwd) {
  if (!cwd || !path.isAbsolute(cwd) || /^[\\/]{2}/.test(cwd)) return []
  const dirs = new Set()
  try {
    dirs.add((await git(cwd, 'rev-parse', '--show-toplevel')).trim())
  } catch {}
  if (!dirs.size && workspace && workspace !== cwd) return repositories(workspace)
  if (!dirs.size)
    try {
      for (const d of await fs.promises.readdir(cwd, { withFileTypes: true })) {
        if (d.isDirectory() && fs.existsSync(path.join(cwd, d.name, '.git'))) dirs.add(path.join(cwd, d.name))
      }
    } catch {}
  const result = []
  for (const dir of dirs) {
    try {
      const [status, diff] = await Promise.all([
        git(dir, 'status', '--porcelain=v1', '--untracked-files=all', '-b', '-z', '--ignore-submodules=all'),
        git(dir, 'diff', '--no-ext-diff', '--no-textconv', '--numstat', 'HEAD', '--').catch(() =>
          git(dir, 'diff', '--cached', '--numstat', '--no-ext-diff', '--no-textconv'),
        ),
      ])
      result.push({ name: path.basename(dir), ...parseStatus(status, diff) })
    } catch {}
  }
  return result
}
