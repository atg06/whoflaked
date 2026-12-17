import fs from 'node:fs';
import path from 'node:path';
import { vitest } from './vitest.js';
import { jest } from './jest.js';
import { pytest } from './pytest.js';
import { go } from './go.js';
import { rspec } from './rspec.js';
import { mocha } from './mocha.js';
import { phpunit } from './phpunit.js';
import { readJson } from './common.js';

export const RUNNERS = { vitest, jest, mocha, pytest, go, rspec, phpunit };
/** "vitest | jest | mocha | pytest | go | rspec | phpunit" — for help and error messages. */
export const RUNNER_LIST = Object.keys(RUNNERS).join(' | ');

// Runners of one language ecosystem do not clash; different ecosystems in one
// folder need an explicit --runner.
const ECOSYSTEM = { vitest: 'JavaScript', jest: 'JavaScript', mocha: 'JavaScript', pytest: 'Python', go: 'Go', rspec: 'Ruby', phpunit: 'PHP' };

function has(cwd, f) {
  return fs.existsSync(path.join(cwd, f));
}

function fileMentions(cwd, f, needle) {
  try {
    return fs.readFileSync(path.join(cwd, f), 'utf8').includes(needle);
  } catch {
    return false;
  }
}

/** Which test runners this project looks like it uses, best guess first. */
export function sniffRunners(cwd) {
  const found = [];
  const pj = readJson(path.join(cwd, 'package.json'));
  if (pj) {
    const deps = { ...pj.dependencies, ...pj.devDependencies };
    const testScript = (pj.scripts && pj.scripts.test) || '';
    const js = [];
    if (deps.vitest || /\bvitest\b/.test(testScript) || ['vitest.config.ts', 'vitest.config.js', 'vitest.config.mjs', 'vitest.config.mts'].some((f) => has(cwd, f))) js.push('vitest');
    if (deps.jest || deps['jest-cli'] || /\bjest\b/.test(testScript) || pj.jest || ['jest.config.js', 'jest.config.ts', 'jest.config.cjs', 'jest.config.mjs', 'jest.config.json'].some((f) => has(cwd, f))) js.push('jest');
    if (deps.mocha || /\bmocha\b/.test(testScript) || ['js', 'cjs', 'mjs', 'json', 'jsonc', 'yaml', 'yml'].some((e) => has(cwd, `.mocharc.${e}`))) js.push('mocha');
    // The test script is the strongest signal when several are present.
    js.sort((a, b) => Number(new RegExp(`\\b${b}\\b`).test(testScript)) - Number(new RegExp(`\\b${a}\\b`).test(testScript)));
    found.push(...js);
  }
  const py =
    has(cwd, 'pytest.ini') ||
    has(cwd, 'conftest.py') ||
    fileMentions(cwd, 'pyproject.toml', '[tool.pytest') ||
    fileMentions(cwd, 'setup.cfg', '[tool:pytest]') ||
    fileMentions(cwd, 'tox.ini', '[pytest]') ||
    (has(cwd, 'tests') && fs.readdirSync(path.join(cwd, 'tests')).some((f) => /^test_.*\.py$|_test\.py$/.test(f)));
  if (py) found.push('pytest');
  if (has(cwd, 'go.mod')) found.push('go');
  if (has(cwd, '.rspec') || hasSpecFiles(cwd) || fileMentions(cwd, 'Gemfile', 'rspec')) found.push('rspec');
  if (phpunitProject(cwd)) found.push('phpunit');
  return found;
}

/** spec/**\/*_spec.rb, looked for a few levels down. */
function hasSpecFiles(cwd) {
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('_spec.rb')) return true;
      if (e.isDirectory() && depth < 4 && !e.name.startsWith('.') && e.name !== 'node_modules') {
        if (walk(path.join(dir, e.name), depth + 1)) return true;
      }
    }
    return false;
  };
  return walk(path.join(cwd, 'spec'), 0);
}

function phpunitProject(cwd) {
  if (['phpunit.xml', 'phpunit.xml.dist', 'phpunit.dist.xml'].some((f) => has(cwd, f))) return true;
  const cj = readJson(path.join(cwd, 'composer.json'));
  return !!(cj && cj['require-dev'] && cj['require-dev']['phpunit/phpunit']);
}

export function pickRunner(cwd, requested) {
  if (requested && requested !== 'auto') {
    const r = RUNNERS[requested];
    if (!r) throw new Error(`Unknown runner "${requested}". Choose one of: ${RUNNER_LIST}.`);
    return r;
  }
  const found = sniffRunners(cwd);
  if (found.length === 0) {
    throw new Error(`Could not tell which test runner ${cwd} uses. Pass --runner ${RUNNER_LIST.replace(/ \| /g, '|')}.`);
  }
  const ecosystems = [...new Set(found.map((f) => ECOSYSTEM[f]))];
  if (ecosystems.length > 1) {
    const parts = ecosystems.map((e) => `${e} (${found.filter((f) => ECOSYSTEM[f] === e).join(', ')})`);
    throw new Error(`This folder has tests for more than one language: ${parts.join(', ')}. Pass --runner ${RUNNER_LIST.replace(/ \| /g, '|')} to choose one.`);
  }
  return RUNNERS[found[0]];
}
