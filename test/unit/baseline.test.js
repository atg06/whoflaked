import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBaseline, markdownBaseline } from '../../src/report/baseline.js';

const cmp = { new: [{ id: 'tests/a.py::t1' }], fixed: [{ id: 'tests/b.py::t2' }, { id: 't3' }] };

test('[OZ-012] baseline section: terminal text', () => {
  const t = renderBaseline(cmp, { stream: { isTTY: false } });
  assert.match(t, /New since baseline: tests\/a\.py::t1/);
  assert.match(t, /Fixed: tests\/b\.py::t2, t3/);
  assert.match(renderBaseline({ new: [], fixed: [] }, { stream: { isTTY: false } }), /New since baseline: none/);
  assert.equal(renderBaseline(null), '');
});

test('[OZ-012] baseline section: markdown, long lists are cut', () => {
  const m = markdownBaseline(cmp);
  assert.match(m, /\*\*New since baseline:\*\* `tests\/a\.py::t1`/);
  assert.match(m, /\*\*Fixed:\*\* `tests\/b\.py::t2`, `t3`/);
  const many = markdownBaseline({ new: Array.from({ length: 25 }, (_, i) => ({ id: 't' + i })), fixed: [] });
  assert.match(many, /and 5 more/);
});
