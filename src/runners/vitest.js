import path from 'node:path';
import { RUNNER_DIR, jsTestId, exactNamesPattern, resolvePackageBin, assertArgLength, relFile, keepOptionArgs, fitsArgs } from './common.js';

export const vitest = {
  name: 'vitest',
  label: 'Vitest',
  // Vitest runs every test file in its own isolated module graph (and by
  // default in parallel workers), so order-dependence lives inside a file.
  candidateScope: 'same-file',
  orderControl: 'none',
  canShuffle: true,
  // Vitest workers are separate processes and its config cannot be extended from
  // the command line: the leak fingerprint is the project tree before/after the run.
  fingerprint: 'external',

  async setup(ctx) {
    const found = resolvePackageBin(ctx.cwd, 'vitest');
    if (!found) throw new Error('Vitest is not installed in this project (could not resolve "vitest" from it). Run your package manager install first.');
    const major = Number(found.version.split('.')[0]);
    if (major < 3) throw new Error(`whoflaked needs Vitest 3 or newer; this project has ${found.version}.`);
    ctx.vitestBin = found.bin;
    return { version: found.version };
  },

  command(ctx, plan) {
    const args = [ctx.vitestBin, 'run', `--reporter=${path.join(RUNNER_DIR, 'vitest-reporter.mjs')}`, '--passWithNoTests', '--coverage.enabled=false'];
    if (plan.ids) {
      const metas = plan.ids.map((id) => ctx.meta.get(id)).filter(Boolean);
      // Relative POSIX paths: Vitest filters are matched against normalised paths on every OS.
      const files = [...new Set(metas.map((m) => relFile(ctx.cwd, m.file)))];
      args.push(...keepOptionArgs(ctx.extraArgs));
      // Drop the name filter (coarser, whole files) when it would not fit.
      const filter = ['-t', exactNamesPattern(metas.map((m) => m.names), '(?: > | )')];
      if (fitsArgs([...args, ...filter, ...files, '--retry=0', '--sequence.shuffle', '--sequence.seed=0000000000'])) args.push(...filter);
      args.push(...files);
    } else {
      args.push(...ctx.extraArgs);
    }
    // Retries would hide exactly the flakiness whoflaked looks for.
    args.push('--retry=0');
    if (plan.seed != null) args.push('--sequence.shuffle', `--sequence.seed=${plan.seed}`);
    assertArgLength(args, 'Vitest');
    return { cmd: process.execPath, args, env: {} };
  },

  normalize(ctx, rec) {
    return { id: jsTestId(ctx.cwd, rec.file, rec.names), file: rec.file, names: rec.names };
  },
};
