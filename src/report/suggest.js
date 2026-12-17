// Turn a leak fingerprint into a short, copy-pasteable fix for the runner at
// hand. Pure functions: no I/O. Returns null when there is nothing concrete
// to say (the caller then keeps the generic hint).

import { redactValue, isHidden } from '../core/redact.js';

const ellipsis = (s) => String(s).includes('…');
// Values are scrubbed again here (suggestFix is pure and may be called with raw
// changes). A value that was hidden is never written into code: a comment says so.
const hiddenNote = (name) => `value of ${String(name).replace(/[\r\n]+/g, ' ')} is hidden (sensitive): restore the original here`;
const pyStr = (s) => JSON.stringify(String(s));

// ---- helpers --------------------------------------------------------------

/** "pkg.mod.NAME['k']" -> { module: 'pkg.mod', attr: 'NAME', key: "'k'" } */
function parsePyVar(name) {
  const br = name.indexOf('[');
  const head = br < 0 ? name : name.slice(0, br);
  const dot = head.lastIndexOf('.');
  if (dot < 1) return null;
  return { module: head.slice(0, dot), attr: head.slice(dot + 1), key: br < 0 ? null : name.slice(br + 1, name.lastIndexOf(']')) };
}

/** "lib/store.cache" / "src.settings.locale" -> { module: 'lib/store', attr: 'settings', path: '.locale' } */
function parseJsVar(name) {
  const m = /^((?:.*\/)?[^/.]+)\.([A-Za-z_$][\w$]*)(.*)$/.exec(name);
  return m ? { module: m[1], attr: m[2], path: m[3] } : null;
}

/** One entry per variable: the original value (victim) or the final one (brittle). */
function uniqueVars(vars, keep) {
  const by = new Map();
  for (const v of vars) if (keep === 'last' || !by.has(v.name)) by.set(v.name, v);
  return [...by.values()];
}

const groups = (changes, keep = 'first') => ({
  vars: uniqueVars(changes.filter((c) => c.kind === 'var'), keep),
  envs: changes.filter((c) => c.kind === 'env'),
  cwd: changes.find((c) => c.kind === 'cwd'),
  files: changes.filter((c) => c.kind === 'file'),
});

const rootPath = (name) => name.split('/').map(pyStr).join(' / ');

// ---- pytest ---------------------------------------------------------------

function pyRestoreValue(ref, before, fullName) {
  const b = redactValue(fullName, before);
  if (isHidden(b)) return `# ${hiddenNote(fullName)}`;
  const target = `${ref.module}.${ref.attr}`;
  if (ref.key !== null) {
    if (b === '<missing>') return `${target}.pop(${ref.key}, None)`;
    return `${target}[${ref.key}] = ${b}${ellipsis(b) ? '  # value was cut short in the report: set the original' : ''}`;
  }
  if (b === '[]' || b === '{}' || b === 'set()') return `${target}.clear()`;
  if (ellipsis(b)) return `${target}.clear()  # also restore the original contents`;
  if (b.startsWith('[')) return `${target}[:] = ${b}`;
  if (b.startsWith('{')) return `${target}.clear(); ${target}.update(${b})`;
  return `${ref.module}.${ref.attr} = ${b}`;
}

function pytestVictim(culprit, target, ch) {
  const g = groups(ch);
  const imports = new Set();
  const lines = [];
  let needPath = false;
  for (const v of g.vars) {
    const ref = parsePyVar(v.name);
    if (!ref) continue;
    imports.add(`import ${ref.module}`);
    lines.push(pyRestoreValue(ref, v.before, v.name));
  }
  for (const f of g.files) {
    needPath = true;
    if (f.change === 'created') lines.push(`(ROOT / ${rootPath(f.name)}).unlink(missing_ok=True)  # or let the code write into tmp_path`);
    else if (f.change === 'modified') lines.push(`# ${f.name} was modified: restore it here, or point the code at tmp_path`);
    else lines.push(`# ${f.name} was deleted: recreate it here`);
  }
  const fixtures = [];
  if (lines.length) {
    fixtures.push(`@pytest.fixture(autouse=True)\ndef _undo_${slug(culprit)}():\n    yield\n${lines.map((l) => `    ${l}`).join('\n')}`);
  }
  if (g.envs.length) {
    imports.add('import os');
    fixtures.push(`@pytest.fixture(autouse=True)\ndef _restore_environ():\n    saved = dict(os.environ)\n    yield\n    os.environ.clear()\n    os.environ.update(saved)  # restores ${g.envs.map((e) => e.name).join(', ')}\n# better still: use monkeypatch.setenv(${pyStr(g.envs[0].name)}, ...) inside the test, pytest undoes it`);
  }
  if (g.cwd) {
    imports.add('import os');
    fixtures.push(`@pytest.fixture(autouse=True)\ndef _restore_cwd():\n    here = os.getcwd()\n    yield\n    os.chdir(here)\n# better still: monkeypatch.chdir(tmp_path) inside the test`);
  }
  if (!fixtures.length) return null;
  const std = [...imports].filter((i) => i === 'import os');
  const head = [...std, ...(needPath ? ["import pathlib"] : []), 'import pytest', ...[...imports].filter((i) => i !== 'import os').sort()];
  const root = needPath ? '\nROOT = pathlib.Path(__file__).resolve().parent  # the project folder; adjust if conftest.py lives elsewhere\n' : '';
  return {
    title: `Add to conftest.py: an autouse fixture that undoes what ${shortId(culprit)} leaves behind`,
    lang: 'python',
    code: `${head.join('\n')}\n${root}\n${fixtures.join('\n\n\n')}\n`,
  };
}

function pytestBrittle(culprit, target, ch) {
  const g = groups(ch, 'last');
  const imports = new Set();
  const lines = [];
  for (const v of g.vars) {
    const ref = parsePyVar(v.name);
    if (!ref || ellipsis(v.after)) continue;
    const after = redactValue(v.name, v.after);
    if (isHidden(after)) { lines.push(`# ${hiddenNote(v.name)}`); continue; }
    imports.add(`import ${ref.module}`);
    if (ref.key !== null) lines.push(`monkeypatch.setitem(${ref.module}.${ref.attr}, ${ref.key}, ${after})`);
    else lines.push(`monkeypatch.setattr(${ref.module}, ${pyStr(ref.attr)}, ${after})`);
  }
  for (const e of g.envs) if (e.change !== 'unset') lines.push(`monkeypatch.setenv(${pyStr(e.name)}, "...")  # the value ${shortId(culprit)} sets`);
  if (g.cwd) lines.push('monkeypatch.chdir(tmp_path)  # or the folder the test expects');
  for (const f of g.files) if (f.change === 'created' || f.change === 'modified') lines.push(`(tmp_path / ${rootPath(f.name)}).parent.mkdir(parents=True, exist_ok=True)  # then create ${f.name} the test relies on`);
  if (!lines.length) return null;
  const fx = `prepared_by_${slug(culprit)}`;
  return {
    title: `Give ${shortId(target)} its own setup instead of relying on ${shortId(culprit)}`,
    lang: 'python',
    code: `import pytest\n${[...imports].sort().join('\n')}${imports.size ? '\n' : ''}\n\n@pytest.fixture\ndef ${fx}(${lines.some((l) => l.includes('tmp_path')) ? 'monkeypatch, tmp_path' : 'monkeypatch'}):\n${lines.map((l) => `    ${l}`).join('\n')}\n\n\ndef ${shortId(target)}(${fx}):  # request the fixture here\n    ...\n`,
  };
}

// ---- Jest / Vitest ---------------------------------------------------------

function jsRestore(ref, before, esm, fullName) {
  const base = `${ref.module.split('/').pop().replace(/\W/g, '_')}`;
  const path = ref.path || '';
  const target = `${base}.${ref.attr}${path}`;
  const b = redactValue(fullName, before);
  if (isHidden(b)) return `// ${hiddenNote(fullName)}`;
  if (path) {
    if (b === '<missing>') return `delete ${target};`;
    return `${target} = ${b};${ellipsis(b) ? '  // value was cut short in the report: set the original' : ''}`;
  }
  if (b === '[]') return `${target}.length = 0;`;
  if (b === '{}') return `for (const k of Object.keys(${target})) delete ${target}[k];`;
  if (/^(Set|Map)\(0\)/.test(b)) return `${target}.clear();`;
  if (b.startsWith('[') && !ellipsis(b)) return `${target}.splice(0, ${target}.length, ...${b});`;
  if (esm) return `// ${ref.attr} is reassigned: reset it through a function exported by ${ref.module}`;
  return `${target} = ${b};`;
}

function jsVictim(runner, culprit, target, ch) {
  const g = groups(ch);
  const esm = runner === 'vitest';
  const body = [];
  const imports = [];
  const mods = new Map();
  for (const v of g.vars) {
    const ref = parseJsVar(v.name);
    if (!ref) continue;
    const local = ref.module.split('/').pop().replace(/\W/g, '_');
    if (!mods.has(ref.module)) {
      mods.set(ref.module, local);
      imports.push(esm ? `import * as ${local} from './${ref.module}.js';  // path relative to this file` : `const ${local} = require('./${ref.module}');  // path relative to this file`);
    }
    body.push(jsRestore(ref, v.before, esm, v.name));
  }
  let needFs = false;
  for (const f of g.files) {
    if (f.change === 'created') { needFs = true; body.push(`fs.rmSync(${JSON.stringify(f.name)}, { force: true });  // relative to the project folder; or write into fs.mkdtempSync(...) instead`); }
    else body.push(`// ${f.name} was ${f.change}: restore it here, or point the code at a temp folder`);
  }
  const pre = [];
  if (g.envs.length) {
    pre.push('const savedEnv = { ...process.env };');
    body.push(`process.env = { ...savedEnv };  // restores ${g.envs.map((e) => e.name).join(', ')}${esm ? '  (or vi.stubEnv() + vi.unstubAllEnvs())' : ''}`);
  }
  if (g.cwd) {
    pre.push('const startDir = process.cwd();');
    body.push('process.chdir(startDir);');
  }
  if (!body.length) return null;
  const head = [];
  if (esm) head.push("import { afterEach } from 'vitest';");
  if (needFs) head.push(esm ? "import fs from 'node:fs';" : "const fs = require('node:fs');");
  const file = culprit.includes(' > ') ? culprit.split(' > ')[0] : 'the culprit test file';
  return {
    title: `Add to ${file} (or a shared setup file): reset what ${shortId(culprit)} changes`,
    lang: 'javascript',
    code: `${[...head, ...imports, ...pre].join('\n')}\n\nafterEach(() => {\n${body.map((l) => `  ${l}`).join('\n')}\n});\n`,
  };
}

function jsBrittle(runner, culprit, target, ch) {
  const g = groups(ch, 'last');
  const esm = runner === 'vitest';
  const imports = [];
  const mods = new Map();
  const body = [];
  for (const v of g.vars) {
    const ref = parseJsVar(v.name);
    if (!ref || ellipsis(v.after)) continue;
    const local = ref.module.split('/').pop().replace(/\W/g, '_');
    if (!mods.has(ref.module)) {
      mods.set(ref.module, local);
      imports.push(esm ? `import * as ${local} from './${ref.module}.js';  // path relative to this file` : `const ${local} = require('./${ref.module}');  // path relative to this file`);
    }
    const after = redactValue(v.name, v.after);
    body.push(isHidden(after) ? `// ${hiddenNote(v.name)}` : `${local}.${ref.attr}${ref.path || ''} = ${after};`);
  }
  for (const e of g.envs) if (e.change !== 'unset') body.push(`process.env.${e.name} = '...';  // the value ${shortId(culprit)} sets`);
  for (const f of g.files) if (f.change === 'created' || f.change === 'modified') body.push(`// create ${f.name} here: ${shortId(target)} relies on it`);
  if (!body.length) return null;
  return {
    title: `Do the setup ${shortId(target)} needs in its own beforeEach, not in ${shortId(culprit)}`,
    lang: 'javascript',
    code: `${esm ? "import { beforeEach } from 'vitest';\n" : ''}${imports.join('\n')}${imports.length ? '\n\n' : ''}beforeEach(() => {\n${body.map((l) => `  ${l}`).join('\n')}\n});\n`,
  };
}

// ---- public ---------------------------------------------------------------

function shortId(id) {
  return String(id).split(/ > |::/).pop();
}

function slug(id) {
  return shortId(id).toLowerCase().replace(/\W+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'test';
}

/**
 * @param {{ runner: string, mode: 'victim'|'brittle', target: string, culprit: string, changes: object[] }} a
 * @returns {{ title: string, lang: string, code: string } | null}
 */
export function suggestFix({ runner, mode, target, culprit, changes }) {
  if (!changes || !changes.length) return null;
  if (runner === 'pytest') return mode === 'brittle' ? pytestBrittle(culprit, target, changes) : pytestVictim(culprit, target, changes);
  if (runner === 'jest' || runner === 'vitest') return mode === 'brittle' ? jsBrittle(runner, culprit, target, changes) : jsVictim(runner, culprit, target, changes);
  return null;
}
