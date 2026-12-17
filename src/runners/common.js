import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const RUNNER_DIR = path.dirname(fileURLToPath(import.meta.url));

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function relFile(cwd, file) {
  const abs = path.isAbsolute(file) ? file : path.resolve(cwd, file);
  return toPosix(path.relative(cwd, abs));
}

/** Stable, human-readable id for JS runners: "test/a.test.js > describe > name". */
export function jsTestId(cwd, file, names) {
  // " > " is the separator, so a name that contains it must not be able to
  // forge another test's id.
  return [relFile(cwd, file), ...names.map((n) => String(n).split(' > ').join(' \\> '))].join(' > ');
}

/**
 * Options from the arguments after "--" that are safe to keep when whoflaked
 * runs a hand-picked set of tests: every "-x"/"--x" token, plus the value of
 * an option that is written as a separate token ("--config path"). Other
 * positionals (paths, name filters) would widen or narrow the selection, so
 * they are dropped.
 */
export function keepOptionArgs(extraArgs = []) {
  const kept = [];
  for (let i = 0; i < extraArgs.length; i++) {
    const a = extraArgs[i];
    if (a.startsWith('-')) {
      kept.push(a);
    } else {
      const prev = extraArgs[i - 1];
      if (i > 0 && prev.startsWith('-') && !prev.includes('=')) kept.push(a);
    }
  }
  return kept;
}

export function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/**
 * Anchored alternation that matches exactly the given tests. Each test is a
 * list of names (describe blocks, then the test); `sep` is the regex that
 * joins them in the runner's full name (Vitest 3 uses a space, Vitest 4+
 * " > ", Jest a space).
 */
export function exactNamesPattern(nameLists, sep = ' ') {
  const uniq = [...new Set(nameLists.map((names) => names.map(escapeRegex).join(sep)))];
  return `^(?:${uniq.join('|')})$`;
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Resolve the CLI entry of an npm package installed in the project. */
export function resolvePackageBin(cwd, pkg, binName = pkg) {
  const req = createRequire(path.join(cwd, 'package.json'));
  let pkgJsonPath;
  try {
    pkgJsonPath = req.resolve(`${pkg}/package.json`);
  } catch {
    return null;
  }
  const pj = readJson(pkgJsonPath);
  if (!pj) return null;
  const bin = typeof pj.bin === 'string' ? pj.bin : pj.bin && (pj.bin[binName] || Object.values(pj.bin)[0]);
  if (!bin) return null;
  return { bin: path.resolve(path.dirname(pkgJsonPath), bin), version: pj.version };
}

/** Windows' CreateProcess caps a command line at 32767 characters. */
export const MAX_ARG_CHARS = 30000;

export function argsLength(args) {
  return args.reduce((n, a) => n + a.length + 3, 0);
}

export function fitsArgs(args) {
  return argsLength(args) <= MAX_ARG_CHARS;
}

export function assertArgLength(args, hint) {
  const len = argsLength(args);
  if (len > MAX_ARG_CHARS) {
    const err = new Error(`The ${hint} command line would be ${len} characters, above the ${MAX_ARG_CHARS} that every OS accepts.`);
    err.code = 'ARG_TOO_LONG';
    throw err;
  }
}
