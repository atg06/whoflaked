import fs from 'node:fs';
import path from 'node:path';
import { RUNNER_DIR, jsTestId, exactNamesPattern, resolvePackageBin, assertArgLength, keepOptionArgs, fitsArgs } from './common.js';

export const mocha = {
  name: 'mocha',
  label: 'Mocha',
  // One process runs every file (whoflaked forces --no-parallel), so state
  // leaks across files and a polluter can live in any file that ran earlier.
  candidateScope: 'all',
  // Files are ordered exactly; Mocha keeps definition order inside a file.
  orderControl: 'files',
  // Mocha has no shuffle. whoflaked's root hook (mocha-shuffle.cjs) shuffles
  // files, then the suites and tests inside them, with the seed.
  canShuffle: true,

  async setup(ctx) {
    const found = resolvePackageBin(ctx.cwd, 'mocha');
    if (!found) throw new Error('Mocha is not installed in this project (could not resolve "mocha" from it). Run your package manager install first.');
    const major = Number(found.version.split('.')[0]);
    if (major < 10) throw new Error(`whoflaked needs Mocha 10 or newer; this project has ${found.version}.`);
    ctx.mochaBin = found.bin;
    return { version: found.version };
  },

  command(ctx, plan, tmp) {
    const args = [
      ctx.mochaBin,
      '--reporter', path.join(RUNNER_DIR, 'mocha-reporter.cjs'),
      '--require', path.join(RUNNER_DIR, 'mocha-shuffle.cjs'),
      // Overrides for settings that would break observation (rc files may set them).
      '--no-parallel', '--no-bail', '--exit',
    ];
    const env = {};
    if (plan.ids) {
      const metas = plan.ids.map((id) => ctx.meta.get(id)).filter(Boolean);
      const files = [...new Set(metas.map((m) => m.file))];
      const orderFile = path.join(tmp, 'file-order.json');
      fs.writeFileSync(orderFile, JSON.stringify(files));
      env.WHOFLAKED_FILE_ORDER = orderFile;
      args.push(...keepOptionArgs(ctx.extraArgs));
      // Mocha matches --grep against the full title, titles joined by a single space.
      const grep = `/${exactNamesPattern(metas.map((m) => m.names), ' ')}/`;
      const specs = files.map((f) => `--spec=${f}`);
      if (fitsArgs([...args, '--grep', grep, ...specs])) args.push('--grep', grep);
      // --spec=<file> (not positionals): "--require a b.js" would read b.js as a module to require.
      args.push(...specs);
    } else {
      // --sort: the same base order on every run, so the seeded shuffle is reproducible.
      args.push('--sort', ...ctx.extraArgs);
    }
    if (plan.seed != null) env.WHOFLAKED_SEED = String(plan.seed);
    assertArgLength(args, 'Mocha');
    return { cmd: process.execPath, args, env };
  },

  normalize(ctx, rec) {
    return { id: jsTestId(ctx.cwd, rec.file, rec.names), file: rec.file, names: rec.names };
  },
};
