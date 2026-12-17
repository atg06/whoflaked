import test from 'node:test';
import assert from 'node:assert/strict';
import { exactNamesPattern, escapeRegex, jsTestId, assertArgLength } from '../../src/runners/common.js';
import { resolveTarget } from '../../src/core/bisect.js';

test('[OZ-004] exactNamesPattern matches only the given names', () => {
  const tests = [['adds (1 + 1)'], ['cache', 'a.b*c'], ['weird [x] $y ^z | w']];
  const re = new RegExp(exactNamesPattern(tests, '(?: > | )'));
  for (const n of ['adds (1 + 1)', 'cache > a.b*c', 'cache a.b*c', 'weird [x] $y ^z | w']) assert.ok(re.test(n), n);
  assert.ok(!re.test('adds (1 + 1) extra'));
  assert.ok(!re.test('cache > aXb*c'));
  assert.ok(!re.test('prefix weird [x] $y ^z | w'));
  assert.ok(!re.test('cache>a.b*c'));
});

test('[OZ-004] escapeRegex escapes slashes for Jest CLI patterns', () => {
  assert.equal(escapeRegex('a/b'), 'a\\/b');
});

test('[OZ-004] jsTestId uses posix paths relative to the project', () => {
  const id = jsTestId('/p', '/p/test/a.test.js', ['suite', 'case']);
  assert.equal(id, 'test/a.test.js > suite > case');
});

test('[OZ-004] assertArgLength rejects command lines Windows cannot start', () => {
  assert.throws(() => assertArgLength(['x'.repeat(40000)], 'Jest'), /characters/);
  assert.doesNotThrow(() => assertArgLength(['short'], 'Jest'));
});

test('[OZ-004] resolveTarget: exact, unique substring, ambiguous, missing', () => {
  const ids = ['a.test.js > cache > starts empty', 'a.test.js > cache > stores', 'b.test.js > other'];
  assert.equal(resolveTarget('b.test.js > other', ids), 'b.test.js > other');
  assert.equal(resolveTarget('STARTS empty', ids), ids[0]);
  assert.throws(() => resolveTarget('cache', ids), /matches 2 tests/);
  assert.throws(() => resolveTarget('nope', ids), /No test matches/);
});
