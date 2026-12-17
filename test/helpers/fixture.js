import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const BIN = path.join(ROOT, 'bin', 'whoflaked.js');

const FIXTURES = path.join(ROOT, 'test', 'fixtures');

/**
 * Where a fixture's node_modules lives. jest-config-app / vitest-config-app
 * have none of their own (the symlink is not committed): they use the one of
 * jest-app / vitest-app.
 */
function nodeModulesDir(name) {
  const own = path.join(FIXTURES, name, 'node_modules');
  if (fs.existsSync(own)) return own;
  const m = /^(jest|vitest)-/.exec(name);
  if (m && name !== `${m[1]}-app`) {
    const shared = path.join(FIXTURES, `${m[1]}-app`, 'node_modules');
    if (fs.existsSync(shared)) return shared;
  }
  return null;
}

/** Copy a fixture to a temp folder (node_modules linked, not copied). */
export function copyFixture(name) {
  const src = path.join(FIXTURES, name);
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), `wf-${name}-`));
  for (const entry of fs.readdirSync(src)) {
    if (['.flip', '.db', '.whoflaked', '.pytest_cache', '__pycache__'].includes(entry)) continue;
    const from = path.join(src, entry);
    const to = path.join(dst, entry);
    if (entry === 'node_modules') continue; // linked below
    fs.cpSync(from, to, { recursive: true, filter: (p) => !p.includes('__pycache__') });
  }
  const nm = nodeModulesDir(name);
  if (nm) fs.symlinkSync(fs.realpathSync(nm), path.join(dst, 'node_modules'), 'junction');
  return dst;
}
export function hasNodeModules(name, pkg) {
  const nm = nodeModulesDir(name);
  return !!nm && fs.existsSync(path.join(nm, pkg, 'package.json'));
}

export function hasPytest() {
  for (const py of process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) {
    const r = spawnSync(py, ['-c', 'import pytest'], { encoding: 'utf8' });
    if (r.status === 0) return true;
  }
  return false;
}

export function whoflaked(cwd, args) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 15 * 60 * 1000 });
  let json = null;
  if (args.includes('--json')) {
    try { json = JSON.parse(r.stdout); } catch { /* left null; the test will show stdout */ }
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

export function byId(report) {
  return new Map(report.tests.map((t) => [t.id, t]));
}
