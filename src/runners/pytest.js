import fs from 'node:fs';
import path from 'node:path';
import { RUNNER_DIR, keepOptionArgs, fitsArgs } from './common.js';
import { run } from '../util/proc.js';

function venvPython(dir) {
  const candidates = process.platform === 'win32'
    ? ['Scripts/python.exe']
    : ['bin/python3', 'bin/python'];
  for (const c of candidates) {
    const p = path.join(dir, c);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function findPython(cwd, explicit) {
  if (explicit) return [explicit];
  const list = [];
  if (process.env.VIRTUAL_ENV) {
    const p = venvPython(process.env.VIRTUAL_ENV);
    if (p) list.push(p);
  }
  for (const d of ['.venv', 'venv', 'env']) {
    const p = venvPython(path.join(cwd, d));
    if (p) list.push(p);
  }
  if (process.platform === 'win32') list.push('python', 'py', 'python3');
  else list.push('python3', 'python');
  return [...new Set(list)];
}

export const pytest = {
  name: 'pytest',
  label: 'pytest',
  // One interpreter runs every test, so state leaks across files too.
  candidateScope: 'all',
  orderControl: 'exact',
  canShuffle: true,
  // The pytest plugin records module variables, env, cwd and files around every test.
  fingerprint: 'in-process',

  async setup(ctx) {
    const tried = [];
    for (const py of findPython(ctx.cwd, ctx.python)) {
      try {
        const r = await run(py, ['-c', 'import pytest, sys; print(pytest.__version__); print(sys.version.split()[0]);\ntry:\n import xdist; print("xdist")\nexcept Exception: print("-")'], { cwd: ctx.cwd, timeoutMs: 60000 });
        if (r.code === 0) {
          const [version, pyVersion, xdist] = r.stdout.trim().split(/\r?\n/);
          if (Number(version.split('.')[0]) < 7) throw new Error(`whoflaked needs pytest 7 or newer; ${py} has ${version}.`);
          ctx.pythonExe = py;
          ctx.hasXdist = xdist === 'xdist';
          return { version, python: `${py} (Python ${pyVersion})` };
        }
        tried.push(`${py}: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
      } catch (err) {
        if (err.message.startsWith('whoflaked')) throw err;
        tried.push(`${py}: ${err.code || err.message}`);
      }
    }
    throw new Error(`Could not find a Python with pytest installed. Tried:\n  ${tried.join('\n  ')}\nPoint whoflaked at one with --python <path>.`);
  },

  command(ctx, plan, tmp) {
    const args = ['-m', 'pytest', '-p', 'whoflaked_pytest', '-q', '-p', 'no:randomly', '-p', 'no:cacheprovider', '-p', 'no:rerunfailures', '--continue-on-collection-errors', '--no-header', '-rN'];
    if (ctx.hasXdist) args.push('-n', '0');
    const env = { PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: [RUNNER_DIR, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) };
    if (plan.ids) {
      const orderFile = path.join(tmp, 'order.json');
      fs.writeFileSync(orderFile, JSON.stringify(plan.ids));
      env.WHOFLAKED_ORDER = orderFile;
      // Collect only the files involved, which is much faster on big suites.
      const root = ctx.pyRoot || ctx.cwd;
      const files = [...new Set(plan.ids.map((id) => path.join(root, id.split('::')[0])))];
      args.push(...keepOptionArgs(ctx.extraArgs));
      // Too many/long paths for one command line: the plugin selects by id anyway.
      if (fitsArgs([ctx.pythonExe || '', ...args, ...files])) args.push(...files);
    } else {
      args.push(...ctx.extraArgs);
    }
    if (plan.seed != null && !plan.ids) env.WHOFLAKED_SEED = String(plan.seed);
    return { cmd: ctx.pythonExe, args, env };
  },

  normalize(ctx, rec) {
    const file = path.join(ctx.pyRoot || ctx.cwd, rec.id.split('::')[0]);
    return { id: rec.id, file, names: [rec.id] };
  },
};
