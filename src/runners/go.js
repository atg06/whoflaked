import path from 'node:path';
import { RUNNER_DIR, escapeRegex, fitsArgs, assertArgLength } from './common.js';
import { run } from '../util/proc.js';

const VALUE_FLAGS = new Set(['run', 'shuffle', 'count', 'skip', 'parallel']);

/**
 * Drop the given go-test flags (and the separate value of those that take
 * one) from user arguments. whoflaked owns -json, -count and -shuffle always,
 * and -run / -skip when it selects tests itself.
 */
export function stripFlags(args, names) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^-{1,2}(?:test\.)?([A-Za-z]+)(=|$)/.exec(args[i]);
    if (m && names.includes(m[1])) {
      if (!m[2] && VALUE_FLAGS.has(m[1])) i++;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}

// go test / go build flags that take a value ("-tags x" or "-tags=x"). Anything
// else is a boolean flag: it never swallows the next token, so an unknown flag
// followed by a package path ("-fullpath ./store") keeps the path a package.
const VALUE_TAKING_FLAGS = new Set([
  'tags', 'timeout', 'coverprofile', 'covermode', 'coverpkg', 'run', 'skip', 'bench', 'benchtime', 'count', 'cpu', 'parallel', 'p',
  'ldflags', 'gcflags', 'asmflags', 'mod', 'modfile', 'o', 'exec', 'outputdir', 'cpuprofile', 'memprofile', 'blockprofile',
  'mutexprofile', 'trace', 'vet', 'shuffle', 'pkgdir', 'toolexec', 'overlay', 'pgo', 'C',
  'blockprofilerate', 'memprofilerate', 'mutexprofilefraction', 'fuzz', 'fuzztime', 'fuzzminimizetime', 'list', 'gccgoflags', 'buildvcs', 'compiler', 'installsuffix', 'workfile',
]);

/** Split user arguments into options (with their separate values) and package patterns. */
export function splitArgs(args) {
  const options = [];
  const packages = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) { packages.push(a); continue; }
    options.push(a);
    const name = a.replace(/^-{1,2}(?:test\.)?/, '').split('=')[0];
    // "-tags integration": the next token is the value, unless the flag is a boolean one.
    if (!a.includes('=') && VALUE_TAKING_FLAGS.has(name) && i + 1 < args.length && !args[i + 1].startsWith('-')) options.push(args[++i]);
  }
  return { options, packages };
}

export function goVersionNumbers(text) {
  const m = /go version go(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  return m ? { major: Number(m[1]), minor: Number(m[2]), version: `${m[1]}.${m[2]}${m[3] ? '.' + m[3] : ''}` } : null;
}

export const go = {
  name: 'go',
  label: 'Go',
  // `go test` runs every package in its own process: state can only leak
  // between tests of the same package. The "file" of a Go test is its package
  // (import path), so 'same-file' means 'same package'.
  candidateScope: 'same-file',
  // Go runs a package's tests in source order, or shuffled with -shuffle.
  // -run selects tests but never reorders them.
  orderControl: 'none',
  canShuffle: true,

  async setup(ctx) {
    const goBin = ctx.goBin || 'go';
    let r;
    try {
      r = await run(goBin, ['version'], { cwd: ctx.cwd, timeoutMs: 60000 });
    } catch (err) {
      throw new Error(`Could not run "${goBin}" (${err.code || err.message}). Install Go 1.17 or newer and make sure it is on PATH.`);
    }
    const v = goVersionNumbers(r.stdout);
    if (r.code !== 0 || !v) throw new Error(`"${goBin} version" did not print a version: ${(r.stderr || r.stdout).trim()}`);
    if (v.major < 1 || (v.major === 1 && v.minor < 17)) {
      throw new Error(`whoflaked needs Go 1.17 or newer (for -shuffle); this is Go ${v.version}.`);
    }
    ctx.goBin = goBin;
    return { version: v.version };
  },

  command(ctx, plan) {
    const base = ['test', '-json', '-count=1', '-vet=off'];
    const { options, packages } = splitArgs(ctx.extraArgs || []);
    let args;
    if (plan.ids) {
      // Targeted run: only the packages and top-level tests that were asked
      // for. User flags (-tags, -race...) stay, user selections do not.
      const metas = plan.ids.map((id) => ctx.meta.get(id)).filter(Boolean);
      const pkgs = [...new Set(metas.map((m) => m.file))];
      const names = [...new Set(metas.map((m) => m.names[0]))];
      args = [...base, ...stripFlags(options, ['json', 'count', 'shuffle', 'run', 'skip'])];
      const filter = ['-run', `^(?:${names.map(escapeRegex).join('|')})$`];
      // Too long for one command line: run the whole packages instead.
      if (fitsArgs([...args, ...filter, '-shuffle=0000000000', ...pkgs])) args.push(...filter);
      if (plan.seed != null) args.push(`-shuffle=${plan.seed}`);
      args.push(...pkgs);
    } else {
      args = [...base, ...stripFlags(options, ['json', 'count', 'shuffle'])];
      if (plan.seed != null) args.push(`-shuffle=${plan.seed}`);
      // No package given after "--": the whole module.
      args.push(...(packages.length ? packages : ['./...']));
    }
    const goBin = ctx.goBin || 'go';
    const full = [path.join(RUNNER_DIR, 'go-json.mjs'), goBin, ...args];
    assertArgLength(full, 'go test');
    return { cmd: process.execPath, args: full, env: {} };
  },

  normalize(ctx, rec) {
    // The package is the "file": same package = same process = same state.
    return { id: `${rec.file}::${rec.names[0]}`, file: rec.file, names: [rec.names[0]] };
  },
};
