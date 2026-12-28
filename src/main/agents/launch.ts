import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { KNOWN_AGENTS } from './known'

export type AgentProcess = ChildProcessByStdio<Writable, Readable, Readable>

const isWindows = process.platform === 'win32'

/**
 * Where to look for programs. Apps opened from a dock or menu often get a shorter PATH than a
 * terminal does, so this adds the places installers commonly use.
 */
function programFolders(): string[] {
  const home = homedir()
  const extra = isWindows
    ? [join(process.env['APPDATA'] ?? home, 'npm')]
    : [join(home, '.local/bin'), join(home, 'bin'), '/usr/local/bin', '/opt/homebrew/bin', join(home, '.bun/bin'), join(home, '.npm-global/bin')]
  const installed = Object.values(KNOWN_AGENTS).map((agent) => join(home, agent.installedIn))
  return [...new Set([...(process.env['PATH'] ?? '').split(delimiter), ...extra, ...installed])].filter(isAbsolute)
}

export async function findProgram(name: string): Promise<string | null> {
  const candidates = isAbsolute(name)
    ? [name]
    : programFolders().flatMap((folder) => (isWindows ? ['.exe', '.cmd', ''] : ['']).map((ending) => join(folder, name + ending)))
  for (const path of candidates) {
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path
  }
  return null
}

/** Splits a typed command into its parts, keeping quoted parts whole. */
export function splitCommand(command: string): string[] {
  return [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(([, a, b, c]) => a ?? b ?? c ?? '')
}

export function launch(program: string, args: string[], cwd: string, env: Record<string, string> = {}): AgentProcess {
  // Windows can only start .cmd files through its shell.
  const shell = isWindows && /\.(cmd|bat)$/i.test(program)
  return spawn(shell ? `"${program}"` : program, args, {
    cwd, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    // Its own group, so anything it starts can be stopped along with it.
    detached: !isWindows,
    env: { ...process.env, ...env, PATH: programFolders().join(delimiter) }
  })
}

/** Closes an agent, politely at first. Resolves once it has gone. */
export async function shutDown(child: AgentProcess, graceMs = 2000): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise<void>((resolve) => child.once('close', () => resolve()))
  child.stdin.end()
  const force = setTimeout(() => {
    if (isWindows) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    else {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // It closed by itself in the meantime.
      }
    }
  }, graceMs)
  await gone
  clearTimeout(force)
}
