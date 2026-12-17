import fs from 'node:fs';
import path from 'node:path';
import { RUNNER_DIR, keepOptionArgs, assertArgLength } from './common.js';
import { run } from '../util/proc.js';

// Options that decide order, selection or stopping: whoflaked owns them.
const VALUE_OPTS = new Set(['--order', '--seed']);
const DROP_OPTS = new Set(['--bisect', '--only-failures', '--next-failure', '--fail-fast', '--dry-run']);

/** Remove --order/--seed/--fail-fast/... (and the separate value) from user arguments. */
export function stripOwnOptions(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const name = a.split('=')[0];
    if (VALUE_OPTS.has(name)) {
      if (!a.includes('=')) i++;
      continue;
    }
    if (DROP_OPTS.has(name)) continue;
    out.push(a);
  }
  return out;
}

/** "spec/a_spec.rb[1:2]" -> { file: "spec/a_spec.rb", scoped: "1:2" } */
export function parseExampleId(id) {
  const m = /^(.*)\[([\d:]+)\]$/.exec(id);
  return m ? { file: m[1], scoped: m[2] } : null;
}

/** One argument per file, in the order the files first appear: "a_spec.rb[1:2,1:3]". */
export function exampleArgs(ids) {
  const byFile = new Map();
  for (const id of ids) {
    const p = parseExampleId(id);
    if (!p) continue;
    if (!byFile.has(p.file)) byFile.set(p.file, []);
    const list = byFile.get(p.file);
    if (!list.includes(p.scoped)) list.push(p.scoped);
  }
  return [...byFile].map(([file, scoped]) => `${file}[${scoped.join(',')}]`);
}

export function rspecVersion(text) {
  const core = /rspec-core\s+(\d+\.\d+(?:\.\d+)?)/.exec(text) || /RSpec\s+(\d+\.\d+(?:\.\d+)?)/.exec(text);
  return core ? core[1] : null;
}

/** How to start rspec, best first. `ruby -S` finds gem executables on every OS. */
export function rspecCandidates(cwd, explicit) {
  if (explicit) return [Array.isArray(explicit) ? explicit : [explicit]];
  const list = [];
  if (fs.existsSync(path.join(cwd, 'Gemfile'))) list.push(['ruby', '-S', 'bundle', 'exec', 'rspec']);
  list.push(['ruby', '-S', 'rspec'], ['rspec']);
  return list;
}

export const rspec = {
  name: 'rspec',
  label: 'RSpec',
  experimental: true,
  // One Ruby process runs every spec file, so state leaks across files.
  candidateScope: 'all',
  // Files run in the order they are given on the command line and examples in
  // definition order (--order defined): whole-file order is ours, order inside
  // a file is not.
  orderControl: 'files',
  canShuffle: true,

  async setup(ctx) {
    const tried = [];
    for (const cmd of rspecCandidates(ctx.cwd, ctx.rspecCmd)) {
      try {
        const r = await run(cmd[0], [...cmd.slice(1), '--version'], { cwd: ctx.cwd, timeoutMs: 120000 });
        const version = r.code === 0 ? rspecVersion(r.stdout) : null;
        if (version) {
          if (Number(version.split('.')[0]) < 3) throw new Error(`whoflaked needs RSpec 3 or newer; this is ${version}.`);
          ctx.rspecCmd = cmd;
          return { version, command: cmd.join(' ') };
        }
        tried.push(`${cmd.join(' ')}: ${(r.stderr || r.stdout).trim().split('\n').pop() || 'exit ' + r.code}`);
      } catch (err) {
        if (err.message.startsWith('whoflaked')) throw err;
        tried.push(`${cmd.join(' ')}: ${err.code || err.message}`);
      }
    }
    throw new Error(`Could not find RSpec. Tried:\n  ${tried.join('\n  ')}\nInstall it with "gem install rspec" (or add it to the Gemfile and run bundle install).`);
  },

  command(ctx, plan) {
    const [cmd, ...prefix] = ctx.rspecCmd || ['rspec'];
    const args = [
      ...prefix,
      '--require', path.join(RUNNER_DIR, 'whoflaked_rspec.rb'),
      '--format', 'WhoflakedFormatter',
      '--no-color',
      '--order', plan.seed != null ? `rand:${plan.seed}` : 'defined',
    ];
    const user = ctx.extraArgs || [];
    if (plan.ids) {
      args.push(...stripOwnOptions(keepOptionArgs(user)));
      args.push(...exampleArgs(plan.ids));
    } else {
      args.push(...stripOwnOptions(user));
    }
    assertArgLength(args, 'RSpec');
    return { cmd, args, env: {} };
  },

  normalize(ctx, rec) {
    return { id: rec.id, file: path.resolve(ctx.cwd, rec.file), names: [rec.description || rec.id] };
  },
};
