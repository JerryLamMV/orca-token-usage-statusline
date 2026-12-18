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
