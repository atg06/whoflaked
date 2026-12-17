import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const action = fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8');
const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

/** The text of every `run: |` block. */
function runBlocks(yml) {
  const lines = yml.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)run: \|\s*$/.exec(lines[i]);
    if (!m) continue;
    const block = [];
    for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].startsWith(m[1] + ' ')); j++) block.push(lines[j]);
    out.push(block.join('\n'));
  }
  return out;
}

test('[OZ-006] action.yml: inputs never appear inside the shell script (no command injection)', () => {
  const blocks = runBlocks(action);
  assert.ok(blocks.length >= 1);
  for (const b of blocks) assert.doesNotMatch(b, /\$\{\{/);
  assert.match(action, /WHOFLAKED_ARGS: \$\{\{ inputs\.args \}\}/);
  assert.match(action, /WHOFLAKED_OUT: \$\{\{ inputs\.out-dir \}\}/);
});

test('[OZ-006] action.yml: globbing is off while WHOFLAKED_ARGS is split', () => {
  const b = runBlocks(action)[0];
  const off = b.indexOf('set -f');
  assert.ok(off >= 0, 'set -f missing');
  assert.ok(off < b.indexOf('$WHOFLAKED_ARGS'), 'set -f must come before the expansion');
  assert.ok(!/"\$WHOFLAKED_ARGS"/.test(b), 'must stay unquoted so that several flags split');
});

test('[OZ-006] action.yml: out-dir is passed as --out and used for the artifact path', () => {
  assert.match(action, /out-dir:\n(?:.*\n)*?\s+default: '\.whoflaked'/);
  assert.match(action, /--out "\$WHOFLAKED_OUT"/);
  assert.match(action, /path: \$\{\{ inputs\.working-directory \}\}\/\$\{\{ inputs\.out-dir \}\}/);
});

test('[OZ-006] ci.yml: integration job installs both JS fixtures on Node 22 and the action job checks out-dir', () => {
  const integ = ci.slice(ci.indexOf('  integration:'), ci.indexOf('  action:'));
  assert.match(integ, /node-version: 22/);
  assert.match(integ, /working-directory: test\/fixtures\/vitest-app/);
  assert.match(integ, /working-directory: test\/fixtures\/jest-app/);
  assert.match(integ, /pip install pytest/);
  assert.match(ci.slice(ci.indexOf('  action:')), /out-dir: wf-out/);
});

test('[OZ-013] action.yml: comment input defaults to false and the comment step only runs on pull_request', () => {
  assert.match(action, /comment:\n(?:.*\n)*?\s+default: 'false'/);
  assert.match(action, /if: always\(\) && inputs\.comment == 'true' && github\.event_name == 'pull_request'/);
});

test('[OZ-013] action.yml: comment step takes inputs/context only through env, finds the sticky marker, uses gh api', () => {
  const blocks = runBlocks(action);
  assert.equal(blocks.length, 2);
  const b = blocks[1];
  assert.doesNotMatch(b, /\$\{\{/);
  assert.match(action, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(action, /WF_PR: \$\{\{ github\.event\.pull_request\.number \}\}/);
  assert.match(b, /<!-- whoflaked -->/);
  assert.match(b, /gh api --method PATCH/);
  assert.match(b, /gh api --method POST/);
  assert.match(b, /contains\("<!-- whoflaked -->"\)/);
});

test('[OZ-013] action.yml: sticky comment is only found among comments written by github-actions[bot]', () => {
  const b = runBlocks(action)[1];
  assert.match(b, /\.user\.login == "github-actions\[bot\]"/);
  const sel = b.split('\n').find((l) => l.includes('--paginate'));
  assert.ok(sel.indexOf('github-actions[bot]') < sel.indexOf('whoflaked -->'), 'author check must be part of the same select as the marker');
  assert.match(b, /\band \(\.body \| contains\("<!-- whoflaked -->"\)\)/);
});

test('[OZ-013] action.yml: description names all 7 runners', () => {
  const d = /^description: (.*)$/m.exec(action)[1];
  for (const r of ['Jest', 'Vitest', 'Mocha', 'pytest', 'Go', 'RSpec', 'PHPUnit']) assert.ok(d.includes(r), r);
});
