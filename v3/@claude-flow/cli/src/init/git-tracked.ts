/**
 * Git-ownership check for files the CLI refreshes on startup.
 *
 * A repo that commits `.claude/helpers` (or `.claude/proven-config.json`) owns
 * those files. A CLI that merely runs inside the checkout, from an MCP server,
 * a hook spawn or any command, must not rewrite them, or every machine with a
 * different CLI version sees a dirty tree. Updating tracked files is an
 * explicit act (`ruflo init --upgrade`).
 *
 * Lightweight on purpose: imported on every CLI startup, so it needs only
 * `fs`, `path` and `child_process`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';

/**
 * `RUFLO_HELPERS_REFRESH`:
 *  - `untracked` (default): refresh only files git does not track
 *  - `always`: refresh regardless of git (the pre-guard behaviour)
 *  - `off`: never refresh from the startup path
 */
export type RefreshPolicy = 'untracked' | 'always' | 'off';

export function refreshPolicy(): RefreshPolicy {
  const raw = String(process.env.RUFLO_HELPERS_REFRESH || '').trim().toLowerCase();
  return raw === 'always' || raw === 'off' ? raw : 'untracked';
}

/** True when `dir` or an ancestor holds a `.git` entry (directory or worktree/submodule file). */
export function insideGitWorkTree(dir: string): boolean {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/**
 * Which of `names` (files directly in `dir`) does git track?
 *  - `[]`   — none tracked, or `dir` is not in a git work tree
 *  - names  — the tracked subset
 *  - `null` — `dir` is inside a work tree but git could not answer
 *             (not installed, timeout, error). Callers fail safe and treat
 *             this as "tracked".
 */
export function trackedFilesIn(dir: string, names: readonly string[]): string[] | null {
  if (!insideGitWorkTree(dir)) return [];
  const present = names.filter((n) => fs.existsSync(path.join(dir, n)));
  if (present.length === 0) return [];
  try {
    const r = spawnSync('git', ['-C', dir, 'ls-files', '-z', '--', ...present], {
      encoding: 'utf-8',
      timeout: 1500,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    if (r.error || r.status !== 0) return null;
    return r.stdout.split('\0').filter(Boolean).map((p) => path.basename(p));
  } catch {
    return null;
  }
}
