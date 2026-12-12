/**
 * Git-tracked helpers are repo-owned: the startup refresh must not rewrite them.
 * RUFLO_HELPERS_REFRESH=untracked (default) | always | off.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign as edSign } from 'node:crypto';

import { autoRefreshHelpersIfStale, getInstalledCliVersion, HELPERS_STAMP_FILE } from '../src/init/helper-refresh.js';
import { canonicalManifestBytes, sha256Hex } from '../src/init/helper-signing.js';

const OLD = 'intelligence.feedback(true); // OLD\n';
const NEW = 'intelligence.feedback(!toolFailed); // NEW\n';

function signedSource(version: string) {
  const sourceDir = mkdtempSync(join(tmpdir(), 'hr-tracked-src-'));
  writeFileSync(join(sourceDir, 'hook-handler.cjs'), NEW);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const manifest = { version, files: { 'hook-handler.cjs': sha256Hex(NEW) } };
  const signature = edSign(null, canonicalManifestBytes(manifest), privateKey).toString('base64');
  writeFileSync(join(sourceDir, 'helpers.manifest.json'), JSON.stringify({ manifest, signature, algorithm: 'ed25519' }));
  return { sourceDir, pubkeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}

function project(opts: { git: boolean; track: boolean }) {
  const cwd = mkdtempSync(join(tmpdir(), 'hr-tracked-'));
  const helpersDir = join(cwd, '.claude', 'helpers');
  mkdirSync(helpersDir, { recursive: true });
  writeFileSync(join(helpersDir, 'hook-handler.cjs'), OLD);
  writeFileSync(join(helpersDir, HELPERS_STAMP_FILE), '0.0.1-old');
  if (opts.git) {
    const git = (...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { stdio: 'ignore' });
    git('init', '-q');
    if (opts.track) git('add', '-f', '.claude/helpers');
    else writeFileSync(join(cwd, '.gitignore'), '.claude/helpers/\n');
  }
  return { cwd, helpersDir };
}

describe('autoRefreshHelpersIfStale: git-tracked helpers', () => {
  let version: string;
  const savedEnv = { ...process.env };
  beforeEach(() => { version = getInstalledCliVersion(); delete process.env.RUFLO_HELPERS_REFRESH; });
  afterEach(() => { process.env = { ...savedEnv }; });

  const run = (cwd: string) => {
    const s = signedSource(version);
    return autoRefreshHelpersIfStale(cwd, { sourceDirOverride: s.sourceDir, pubkeyPemOverride: s.pubkeyPem });
  };

  it('skips tracked helpers, leaves bytes untouched, reports stale', async () => {
    const { cwd, helpersDir } = project({ git: true, track: true });
    const r = await run(cwd);
    expect(r.refreshed).toBe(false);
    expect(r.blocked).toBeUndefined();
    expect(r.skipped).toMatch(/tracked by git/);
    expect(r.stale).toEqual({ from: '0.0.1-old', to: version });
    expect(readFileSync(join(helpersDir, 'hook-handler.cjs'), 'utf-8')).toBe(OLD);
    expect(readFileSync(join(helpersDir, HELPERS_STAMP_FILE), 'utf-8')).toBe('0.0.1-old');
  });

  it('refreshes untracked (gitignored) helpers in a git repo', async () => {
    const { cwd, helpersDir } = project({ git: true, track: false });
    const r = await run(cwd);
    expect(r.refreshed).toBe(true);
    expect(readFileSync(join(helpersDir, 'hook-handler.cjs'), 'utf-8')).toBe(NEW);
  });

  it('keeps current behaviour outside a git repo', async () => {
    const { cwd, helpersDir } = project({ git: false, track: false });
    const r = await run(cwd);
    expect(r.refreshed).toBe(true);
    expect(readFileSync(join(helpersDir, 'hook-handler.cjs'), 'utf-8')).toBe(NEW);
  });

  it('RUFLO_HELPERS_REFRESH=always refreshes tracked helpers (legacy)', async () => {
    process.env.RUFLO_HELPERS_REFRESH = 'always';
    const { cwd, helpersDir } = project({ git: true, track: true });
    const r = await run(cwd);
    expect(r.refreshed).toBe(true);
    expect(readFileSync(join(helpersDir, 'hook-handler.cjs'), 'utf-8')).toBe(NEW);
  });

  it('RUFLO_HELPERS_REFRESH=off never writes, even untracked', async () => {
    process.env.RUFLO_HELPERS_REFRESH = 'off';
    const { cwd, helpersDir } = project({ git: false, track: false });
    const r = await run(cwd);
    expect(r.refreshed).toBe(false);
    expect(r.skipped).toMatch(/off/);
    expect(readFileSync(join(helpersDir, 'hook-handler.cjs'), 'utf-8')).toBe(OLD);
  });

  it('fails safe when inside a work tree and git is unavailable', async () => {
    const { cwd, helpersDir } = project({ git: true, track: false });
    process.env.PATH = '';
    const r = await run(cwd);
    expect(r.refreshed).toBe(false);
    expect(r.skipped).toMatch(/could not confirm/);
    expect(readFileSync(join(helpersDir, 'hook-handler.cjs'), 'utf-8')).toBe(OLD);
  });

  it('does not heal a tracked helper whose stamp matches but content differs', async () => {
    const { cwd, helpersDir } = project({ git: true, track: true });
    writeFileSync(join(helpersDir, HELPERS_STAMP_FILE), version);
    const r = await run(cwd);
    expect(r.refreshed).toBe(false);
    expect(r.healed).toBeUndefined();
    expect(r.blocked).toBeUndefined();
    expect(readFileSync(join(helpersDir, 'hook-handler.cjs'), 'utf-8')).toBe(OLD);
  });
});
