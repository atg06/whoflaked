import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { copyFixture, hasPytest, BIN } from '../helpers/fixture.js';

const skip = hasPytest() ? false : 'pytest is not installed';

/** A tiny MCP client over the real `whoflaked mcp` process. */
function startClient(cwd) {
  const child = spawn(process.execPath, [BIN, 'mcp'], { cwd, env: { ...process.env, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  const stdoutLines = [];
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    stdoutLines.push(line);
    const msg = JSON.parse(line); // throws (and fails the test) if stdout ever carries non-JSON
    if (msg.id !== undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
  });
  let n = 0;
  return {
    stdoutLines,
    get stderr() { return stderr; },
    request(method, params) {
      const id = ++n;
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout waiting for ${method}\n${stderr}`)), 14 * 60 * 1000);
        waiting.set(id, (m) => { clearTimeout(t); resolve(m); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    notify(method, params) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); },
    async close() {
      const done = new Promise((r) => child.on('close', r));
      child.stdin.end();
      return done;
    },
  };
}

test('[OZ-014] mcp: initialize + tools/call detect on a real pytest project names the culprit', { skip }, async () => {
  const dir = copyFixture('pytest-app');
  const c = startClient(dir);
  try {
    const init = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    c.notify('notifications/initialized');

    const d = await c.request('tools/call', { name: 'detect', arguments: { cwd: dir, seed: 42 } });
    assert.ok(!d.error, JSON.stringify(d.error));
    assert.ok(!d.result.isError, d.result.content[0].text);
    const s = d.result.structuredContent;
    assert.equal(s.runner, 'pytest');
    assert.equal(s.seed, 42);
    const f = s.findings.find((x) => x.test === 'tests/test_other_module.py::test_cache_clean_in_other_module');
    assert.ok(f, 'finding for the cross-module victim');
    assert.equal(f.category, 'victim');
    assert.deepEqual(f.culprits, ['tests/test_state.py::test_stores_item']);
    assert.match(d.result.content[0].text, /tests\/test_state\.py::test_stores_item/);
    assert.ok(fs.existsSync(path.join(dir, '.whoflaked', 'report.json')), 'detect saves the report');

    const lr = await c.request('tools/call', { name: 'last_report', arguments: { cwd: dir } });
    assert.ok(!lr.result.isError, lr.result.content[0].text);
    assert.equal(lr.result.structuredContent.totals.tests, s.totals.tests);

    const b = await c.request('tools/call', { name: 'bisect', arguments: { cwd: dir, test: 'test_cache_starts_empty', seed: 1 } });
    assert.ok(!b.result.isError, b.result.content[0].text);
    assert.deepEqual(b.result.structuredContent.culprits, ['tests/test_state.py::test_stores_item']);
    assert.ok(['victim', 'brittle'].includes(b.result.structuredContent.verdict));

    const bad = await c.request('tools/call', { name: 'bisect', arguments: { cwd: dir, test: 'no_such_test_xyz' } });
    assert.equal(bad.result.isError, true);
    assert.match(bad.result.content[0].text, /No test matches/);
  } finally {
    await c.close();
  }
  assert.match(c.stderr, /run +\d+/, 'progress goes to stderr');
  for (const line of c.stdoutLines) assert.equal(JSON.parse(line).jsonrpc, '2.0');
});
