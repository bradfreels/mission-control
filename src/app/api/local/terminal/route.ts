import { NextRequest, NextResponse } from 'next/server'
import { existsSync, statSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import os from 'node:os'
import { requireRole } from '@/lib/auth'
import { runCommand } from '@/lib/command'

/**
 * Returns an OS-appropriate list of allowed base directory prefixes.
 * Can be extended via MC_TERMINAL_ALLOWED_DIRS env var (colon-separated paths).
 */
function getAllowedDirectoryPrefixes(): string[] {
  const platform = os.platform()

  // Default prefixes per platform
  const defaults: string[] = platform === 'darwin'
    ? ['/Users/', '/tmp/', '/var/folders/']
    : ['/home/', '/tmp/', '/var/tmp/', '/srv/']

  // Env override: MC_TERMINAL_ALLOWED_DIRS=path1:path2
  const fromEnv = (process.env.MC_TERMINAL_ALLOWED_DIRS || '')
    .split(':')
    .map(p => p.trim())
    .filter(Boolean)

  return [...defaults, ...fromEnv]
}

function isAllowedDirectory(input: string): boolean {
  const cwd = resolve(input)
  if (!cwd.startsWith('/')) return false
  if (!existsSync(cwd)) return false
  try {
    // Resolve symlinks before checking prefixes to prevent symlink escape attacks
    const realCwd = realpathSync(cwd)
    if (!realCwd.startsWith('/')) return false
    const prefixes = getAllowedDirectoryPrefixes()
    if (!prefixes.some(p => realCwd.startsWith(p))) {
      return false
    }
    return statSync(realCwd).isDirectory()
  } catch {
    return false
  }
}

/**
 * Get the terminal launch command for the current platform.
 * Can be overridden via MC_TERMINAL_APP env var (e.g. 'gnome-terminal', 'xterm').
 */
async function openTerminalAt(cwd: string): Promise<void> {
  const platform = os.platform()

  // Env override for custom terminal
  const customTerminal = (process.env.MC_TERMINAL_APP || '').trim()
  if (customTerminal) {
    await runCommand(customTerminal, ['--working-directory', cwd], { timeoutMs: 10_000 })
    return
  }

  if (platform === 'darwin') {
    await runCommand('open', ['-a', 'Terminal', cwd], { timeoutMs: 10_000 })
    return
  }

  if (platform === 'linux') {
    // Try common Linux terminal emulators in order of preference
    const candidates = [
      ['gnome-terminal', ['--working-directory', cwd]],
      ['xterm', ['-e', '/bin/sh', '-c', 'cd "$0" && exec "$SHELL"', '--', cwd]],
      ['xfce4-terminal', ['--working-directory', cwd]],
      ['konsole', ['--workdir', cwd]],
    ] as Array<[string, string[]]>

    for (const [cmd, args] of candidates) {
      try {
        await runCommand(cmd, args, { timeoutMs: 10_000 })
        return
      } catch {
        // try next
      }
    }
    throw new Error('No supported terminal emulator found. Set MC_TERMINAL_APP to your terminal binary.')
  }

  throw new Error(`Terminal launch not supported on platform: ${platform}. Set MC_TERMINAL_APP to override.`)
}

/**
 * POST /api/local/terminal
 * Body: { cwd: string }
 * Opens a new local terminal window at the given working directory.
 */
export async function POST(request: NextRequest) {
  const auth = requireRole(request, 'operator')
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const body = await request.json().catch(() => ({}))
  const cwd = typeof body?.cwd === 'string' ? body.cwd.trim() : ''
  if (!cwd) {
    return NextResponse.json({ error: 'cwd is required' }, { status: 400 })
  }
  if (!isAllowedDirectory(cwd)) {
    return NextResponse.json({ error: 'cwd must be an existing safe local directory' }, { status: 400 })
  }

  try {
    await openTerminalAt(cwd)
    return NextResponse.json({ ok: true, message: `Opened terminal at ${cwd}` })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to open terminal' }, { status: 500 })
  }
}

export const dynamic = 'force-dynamic'
