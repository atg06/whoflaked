import fs from 'node:fs';
import path from 'node:path';
import { run } from '../util/proc.js';
import { RUNNER_DIR, jsTestId, exactNamesPattern, resolvePackageBin, assertArgLength, keepOptionArgs, fitsArgs } from './common.js';

export const jest = {
  name: 'jest',
  label: 'Jest',
  // whoflaked runs Jest in band, so earlier files share the process (and the
  // file system, env, databases...) with later ones: polluters can live in
  // any file that ran earlier.
  candidateScope: 'all',
  orderControl: 'files',
  canShuffle: true,
  // Leak fingerprint: measured inside Jest's sandbox (module exports, env, cwd,
  // files) when whoflaked can add a setup file without replacing the project's.
  fingerprint: 'in-process',

  async setup(ctx) {
    const found = resolvePackageBin(ctx.cwd, 'jest') || resolvePackageBin(ctx.cwd, 'jest-cli', 'jest');
    if (!found) throw new Error('Jest is not installed in this project (could not resolve "jest" from it). Run your package manager install first.');
    const [maj, min] = found.version.split('.').map(Number);
    if (maj < 29 || (maj === 29 && min < 2)) {
      throw new Error(`whoflaked needs Jest 29.2 or newer (for --randomize); this project has ${found.version}.`);
    }
    ctx.jestBin = found.bin;
    return { version: found.version };
  },

  /**
   * Work out the project's own setupFilesAfterEnv (from `jest --showConfig`) so
   * that ours can be added next to them: a command-line value would replace the
   * config's. Several projects or an unreadable config: fall back to the
   * reporter, which sees files and the working directory only.
   */
  async prepareFingerprint(ctx) {
    if (ctx.fpSetup !== undefined) return;
    ctx.fpSetup = null;
    // Test hook: behave as if the project's config could not be read.
    if (process.env.WHOFLAKED_FP_NO_SETUP) return;
    try {
      const r = await run(process.execPath, [ctx.jestBin, '--showConfig', ...keepOptionArgs(ctx.extraArgs)], { cwd: ctx.cwd, timeoutMs: 60000 });
      const cfg = JSON.parse(r.stdout);
      if (r.code === 0 && Array.isArray(cfg.configs) && cfg.configs.length === 1) {
        const own = cfg.configs[0].setupFilesAfterEnv || [];
        if (own.every((p) => path.isAbsolute(p))) ctx.fpSetup = own;
      }
    } catch { /* fallback below */ }
  },

  command(ctx, plan, tmp) {
    const args = [
      ctx.jestBin, '--ci', '--runInBand', '--watchAll=false', '--coverage=false', '--passWithNoTests',
      `--reporters=${path.join(RUNNER_DIR, 'jest-reporter.cjs')}`,
      `--testSequencer=${path.join(RUNNER_DIR, 'jest-sequencer.cjs')}`,
    ];
    const env = {};
    if (plan.ids) {
      const metas = plan.ids.map((id) => ctx.meta.get(id)).filter(Boolean);
      const files = [...new Set(metas.map((m) => m.file))];
      const orderFile = path.join(tmp, 'file-order.json');
      fs.writeFileSync(orderFile, JSON.stringify(files));
      env.WHOFLAKED_FILE_ORDER = orderFile;
      args.push(...keepOptionArgs(ctx.extraArgs));
      // Jest matches -t against the full name joined with single spaces. When
      // the pattern would not fit on a command line, run whole files instead.
      const filter = ['-t', exactNamesPattern(metas.map((m) => m.names), ' ')];
      if (fitsArgs([...args, ...filter, '--runTestsByPath', ...files, '--randomize', '--seed=0000000000'])) args.push(...filter);
      args.push('--runTestsByPath', ...files);
    } else {
      args.push(...ctx.extraArgs);
    }
    if (plan.fingerprint) {
      env.WHOFLAKED_FP_ROOT = ctx.cwd;
      if (ctx.fpSetup) {
        for (const f of [...ctx.fpSetup, path.join(RUNNER_DIR, 'jest-fingerprint-setup.cjs')]) args.push(`--setupFilesAfterEnv=${f}`);
        env.WHOFLAKED_FP_MODE = 'setup';
      } else {
        env.WHOFLAKED_FP_MODE = 'reporter';
      }
    }
    if (plan.seed != null) {
      env.WHOFLAKED_SEED = String(plan.seed);
      args.push('--randomize', `--seed=${plan.seed}`);
    }
    assertArgLength(args, 'Jest');
    return { cmd: process.execPath, args, env };
  },

  normalize(ctx, rec) {
    return { id: jsTestId(ctx.cwd, rec.file, rec.names), file: rec.file, names: rec.names };
  },
};
