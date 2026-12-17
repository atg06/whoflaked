import test from 'node:test';
import assert from 'node:assert/strict';
import { Session, RunnerError } from '../../src/core/session.js';

// A runner whose "test process" just writes the JSONL lines given in WF_LINES.
function session(lines) {
  const runner = {
    name: 'fake',
    label: 'Fake',
    async setup() { return {}; },
    command(ctx, plan) {
      const script = "require('fs').writeFileSync(process.env.WHOFLAKED_OUT, JSON.parse(process.env.WF_LINES).map((l) => JSON.stringify(l)).join('\\n') + '\\n')";
      return { cmd: process.execPath, args: ['-e', script], env: { WF_LINES: JSON.stringify(lines) } };
    },
    normalize(ctx, rec) { return { id: rec.id, file: rec.file || 'f.test', names: [rec.id] }; },
  };
  return new Session({ cwd: process.cwd(), runner });
}
const t = (id, status, extra = {}) => ({ kind: 'test', id, status, ...extra });

test('[OZ-008] duplicate id in one run: a failed copy wins, duplicates warning stays', async () => {
  const s = session([t('a', 'passed'), t('a', 'failed', { error: 'boom' }), t('b', 'passed'), { kind: 'end' }]);
  const r = await s.execute({ ids: null, seed: null }, 'baseline');
  assert.equal(r.status.get('a'), 'failed');
  assert.equal(r.errors.get('a'), 'boom');
  assert.ok(s.duplicates.has('a'));
  assert.equal(r.counts.failed, 1);
  s.close();
});

test('[OZ-008] duplicate id: failed first, passed second stays failed', async () => {
  const s = session([t('a', 'failed'), t('a', 'passed'), { kind: 'end' }]);
  const r = await s.execute({ ids: null, seed: null }, 'baseline');
  assert.equal(r.status.get('a'), 'failed');
  assert.ok(s.duplicates.has('a'));
  s.close();
});

test('[OZ-008] full run with no tests and a file error throws RunnerError with the first error', async () => {
  const s = session([{ kind: 'file-error', file: 'x.test.js', error: 'SyntaxError: bad\nmore' }, { kind: 'file-error', file: 'y.test.js', error: 'other' }, { kind: 'end' }]);
  await assert.rejects(s.execute({ ids: null, seed: null }, 'baseline'), (e) => e instanceof RunnerError && /x\.test\.js/.test(e.message) && /SyntaxError: bad/.test(e.message) && !/other/.test(e.message));
  s.close();
});

test('[OZ-008] full run with no tests and no errors says "no tests ran"', async () => {
  const s = session([{ kind: 'end' }]);
  await assert.rejects(s.execute({ ids: null, seed: null }, 'baseline'), (e) => e instanceof RunnerError && /no tests ran/.test(e.message));
  s.close();
});

test('[OZ-008] targeted run with no tests does not throw', async () => {
  const s = session([{ kind: 'end' }]);
  const r = await s.execute({ ids: ['a'], seed: null }, 'alone');
  assert.equal(r.status.size, 0);
  s.close();
});
