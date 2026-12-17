import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sniffRunners, pickRunner } from '../../src/runners/index.js';

function project(filesMap) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-sniff-'));
  for (const [f, content] of Object.entries(filesMap)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), content);
  }
  return dir;
}

test('[OZ-004] detects vitest, jest and pytest projects', () => {
  assert.deepEqual(sniffRunners(project({ 'package.json': JSON.stringify({ devDependencies: { vitest: '^3' } }) })), ['vitest']);
  assert.deepEqual(sniffRunners(project({ 'package.json': JSON.stringify({ scripts: { test: 'jest --ci' } }) })), ['jest']);
  assert.deepEqual(sniffRunners(project({ 'pyproject.toml': '[tool.pytest.ini_options]\n' })), ['pytest']);
  assert.deepEqual(sniffRunners(project({ 'tests/test_x.py': '' })), ['pytest']);
});

test('[OZ-004] the test script decides when both JS runners are present', () => {
  const dir = project({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { jest: '1', vitest: '1' } }) });
  assert.equal(pickRunner(dir).name, 'vitest');
});

test('[OZ-004] mixed JS + Python needs --runner', () => {
  const dir = project({ 'package.json': JSON.stringify({ devDependencies: { jest: '1' } }), 'conftest.py': '' });
  assert.throws(() => pickRunner(dir), /--runner/);
  assert.equal(pickRunner(dir, 'pytest').name, 'pytest');
});

test('[OZ-004] unknown runner names are rejected', () => {
  assert.throws(() => pickRunner(os.tmpdir(), 'nope'), /Unknown runner/);
});

const pj = (o) => JSON.stringify(o);

test('[OZ-015] detects Go, RSpec and PHPUnit projects', () => {
  assert.deepEqual(sniffRunners(project({ 'go.mod': 'module x\n\ngo 1.22\n' })), ['go']);
  assert.deepEqual(sniffRunners(project({ '.rspec': '--require spec_helper\n' })), ['rspec']);
  assert.deepEqual(sniffRunners(project({ 'spec/models/user_spec.rb': '' })), ['rspec']);
  assert.deepEqual(sniffRunners(project({ Gemfile: "gem 'rspec', '~> 3.13'\n" })), ['rspec']);
  assert.deepEqual(sniffRunners(project({ 'composer.json': pj({ 'require-dev': { 'phpunit/phpunit': '^11' } }) })), ['phpunit']);
  for (const f of ['phpunit.xml', 'phpunit.xml.dist', 'phpunit.dist.xml']) assert.deepEqual(sniffRunners(project({ [f]: '<phpunit/>' })), ['phpunit'], f);
});

test('[OZ-015] a Gemfile or composer.json without the test library is not a match', () => {
  assert.deepEqual(sniffRunners(project({ Gemfile: "gem 'rails'\n" })), []);
  assert.deepEqual(sniffRunners(project({ 'composer.json': pj({ require: { 'phpunit/phpunit': '^11' } }) })), []);
});

test('[OZ-015] detects mocha from dependencies, the test script and .mocharc.* files', () => {
  assert.deepEqual(sniffRunners(project({ 'package.json': pj({ devDependencies: { mocha: '^11' } }) })), ['mocha']);
  assert.deepEqual(sniffRunners(project({ 'package.json': pj({ scripts: { test: 'mocha --recursive' } }) })), ['mocha']);
  for (const e of ['js', 'cjs', 'mjs', 'json', 'jsonc', 'yaml', 'yml']) {
    assert.deepEqual(sniffRunners(project({ 'package.json': pj({}), [`.mocharc.${e}`]: '' })), ['mocha'], e);
  }
  assert.equal(pickRunner(project({ 'package.json': pj({ scripts: { test: 'mocha' } }) })).name, 'mocha');
});

test('[OZ-015] the test script decides between mocha, jest and vitest', () => {
  const deps = { mocha: '1', jest: '1', vitest: '1' };
  assert.equal(pickRunner(project({ 'package.json': pj({ scripts: { test: 'mocha' }, devDependencies: deps }) })).name, 'mocha');
  assert.equal(pickRunner(project({ 'package.json': pj({ scripts: { test: 'jest' }, devDependencies: deps }) })).name, 'jest');
  assert.equal(pickRunner(project({ 'package.json': pj({ scripts: { test: 'vitest run' }, devDependencies: deps }) })).name, 'vitest');
});

test('[OZ-015] different language ecosystems in one folder need --runner and the error lists every runner', () => {
  const dir = project({ 'go.mod': 'module x\n', 'package.json': pj({ devDependencies: { mocha: '1' } }), 'composer.json': pj({ 'require-dev': { 'phpunit/phpunit': '1' } }) });
  assert.throws(() => pickRunner(dir), (e) => /--runner vitest\|jest\|mocha\|pytest\|go\|rspec\|phpunit/.test(e.message) && /Go \(go\)/.test(e.message) && /JavaScript \(mocha\)/.test(e.message) && /PHP \(phpunit\)/.test(e.message));
  assert.equal(pickRunner(dir, 'go').name, 'go');
  const ruby = project({ '.rspec': '', 'conftest.py': '' });
  assert.throws(() => pickRunner(ruby), /Ruby \(rspec\)/);
});

test('[OZ-015] the "no runner found" message lists every runner', () => {
  assert.throws(() => pickRunner(project({ 'README.md': '' })), /vitest\|jest\|mocha\|pytest\|go\|rspec\|phpunit/);
  assert.throws(() => pickRunner(os.tmpdir(), 'nope'), /vitest \| jest \| mocha \| pytest \| go \| rspec \| phpunit/);
});

test('[OZ-015] rspec and phpunit are flagged experimental, the others are not', async () => {
  const { RUNNERS } = await import('../../src/runners/index.js');
  assert.deepEqual(Object.keys(RUNNERS).filter((k) => RUNNERS[k].experimental).sort(), ['phpunit', 'rspec']);
});
