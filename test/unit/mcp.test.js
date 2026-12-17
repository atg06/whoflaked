import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, SUPPORTED_VERSIONS } from '../../src/mcp/server.js';
import { TOOLS } from '../../src/mcp/tools.js';
import { detectResult, detectText, bisectResult, bisectText } from '../../src/mcp/summary.js';

function harness() {
  const out = [];
  const logs = [];
  const server = createServer({ send: (m) => out.push(m), log: (l) => logs.push(l) });
  const call = async (obj) => {
    await server.handleLine(typeof obj === 'string' ? obj : JSON.stringify(obj));
    return out.splice(0);
  };
  return { server, call, out, logs };
}

const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });

test('[OZ-014] initialize answers with the requested protocol version and tool capability', async () => {
  const { call } = harness();
  const [r] = await call(rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
  assert.equal(r.id, 1);
  assert.equal(r.result.protocolVersion, '2025-06-18');
  assert.ok(r.result.capabilities.tools);
  assert.equal(r.result.serverInfo.name, 'whoflaked');
});

test('[OZ-014] initialize with an unknown version answers with a version the server supports', async () => {
  const { call } = harness();
  const [r] = await call(rpc(1, 'initialize', { protocolVersion: '2031-01-01' }));
  assert.equal(r.result.protocolVersion, '2025-06-18');
  const [old] = await call(rpc(2, 'initialize', { protocolVersion: '2024-11-05' }));
  assert.ok(SUPPORTED_VERSIONS.includes(old.result.protocolVersion));
  assert.equal(old.result.protocolVersion, '2024-11-05');
});

test('[OZ-014] notifications get no answer', async () => {
  const { call } = harness();
  assert.deepEqual(await call({ jsonrpc: '2.0', method: 'notifications/initialized' }), []);
  assert.deepEqual(await call({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }), []);
});

test('[OZ-014] ping answers with an empty result', async () => {
  const { call } = harness();
  assert.deepEqual(await call(rpc('p', 'ping')), [{ jsonrpc: '2.0', id: 'p', result: {} }]);
});

test('[OZ-014] tools/list has detect, bisect and last_report with object schemas and required cwd', async () => {
  const { call } = harness();
  const [r] = await call(rpc(2, 'tools/list'));
  const tools = r.result.tools;
  assert.deepEqual(tools.map((t) => t.name), ['detect', 'bisect', 'last_report']);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.ok(t.description.length > 20);
    assert.ok(t.inputSchema.required.includes('cwd'));
    assert.ok(t.inputSchema.properties.cwd);
  }
  const detect = tools.find((t) => t.name === 'detect');
  for (const k of ['runner', 'repeat', 'shuffles', 'seed', 'budget']) assert.ok(detect.inputSchema.properties[k], k);
  assert.ok(detect.inputSchema.properties.runner.enum.includes('go'));
  assert.deepEqual(tools.find((t) => t.name === 'bisect').inputSchema.required, ['cwd', 'test']);
  assert.deepEqual(TOOLS.length, 3);
});

test('[OZ-014] unknown method is a -32601 error', async () => {
  const { call } = harness();
  const [r] = await call(rpc(3, 'resources/frobnicate'));
  assert.equal(r.id, 3);
  assert.equal(r.error.code, -32601);
});

test('[OZ-014] invalid JSON is a -32700 error with a null id, and the server keeps working', async () => {
  const { call } = harness();
  const [r] = await call('{not json');
  assert.equal(r.error.code, -32700);
  assert.equal(r.id, null);
  assert.deepEqual((await call(rpc(1, 'ping')))[0].result, {});
});

test('[OZ-014] invalid requests are -32600; batches are refused', async () => {
  const { call } = harness();
  assert.equal((await call('[]'))[0].error.code, -32600);
  assert.equal((await call({ id: 1, method: 'ping' }))[0].error.code, -32600); // no jsonrpc
  assert.equal((await call('42'))[0].error.code, -32600);
  assert.equal((await call({ jsonrpc: '2.0', id: {}, method: 'ping' }))[0].error.code, -32600);
});

test('[OZ-014] tools/call: bad params are -32602, an unknown tool is -32602', async () => {
  const { call } = harness();
  assert.equal((await call(rpc(1, 'tools/call')))[0].error.code, -32602);
  assert.equal((await call(rpc(2, 'tools/call', { name: 5 })))[0].error.code, -32602);
  assert.equal((await call(rpc(3, 'tools/call', { name: 'nope', arguments: {} })))[0].error.code, -32602);
});

test('[OZ-014] tool input problems come back as isError results, not protocol errors', async () => {
  const { call } = harness();
  const missing = path.join(os.tmpdir(), 'wf-mcp-does-not-exist-' + process.pid);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-mcp-')), 'f.txt');
  fs.writeFileSync(file, 'x');
  const cases = [
    [{ }, /"cwd" is required/],
    [{ cwd: 'relative/dir' }, /absolute/],
    [{ cwd: missing }, /No such folder/],
    [{ cwd: file }, /not a folder/],
    [{ cwd: os.tmpdir(), runner: 'karma' }, /Unknown runner/],
    [{ cwd: os.tmpdir(), repeat: 0 }, /"repeat"/],
    [{ cwd: os.tmpdir(), shuffles: 'many' }, /"shuffles"/],
    [{ cwd: os.tmpdir(), seed: 1.5 }, /"seed"/],
    [{ cwd: os.tmpdir(), budget: -1 }, /"budget"/],
    [{ cwd: os.tmpdir(), bogus: 1 }, /Unknown argument "bogus"/],
    [{ cwd: 42 }, /"cwd"/],
  ];
  for (const [args, re] of cases) {
    const [r] = await call(rpc(1, 'tools/call', { name: 'detect', arguments: args }));
    assert.ok(!r.error, JSON.stringify(args));
    assert.equal(r.result.isError, true, JSON.stringify(args));
    assert.match(r.result.content[0].text, re, JSON.stringify(args));
  }
  const [b] = await call(rpc(2, 'tools/call', { name: 'bisect', arguments: { cwd: os.tmpdir() } }));
  assert.equal(b.result.isError, true);
  assert.match(b.result.content[0].text, /"test" is required/);
});

test('[OZ-014] last_report: missing, malformed and valid reports; "out" cannot leave cwd', async () => {
  const { call } = harness();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-mcp-lr-'));
  const text = async (args) => (await call(rpc(1, 'tools/call', { name: 'last_report', arguments: args })))[0].result;
  let r = await text({ cwd: dir });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Run the detect tool first/);
  fs.mkdirSync(path.join(dir, '.whoflaked'));
  fs.writeFileSync(path.join(dir, '.whoflaked', 'report.json'), '{oops');
  assert.equal((await text({ cwd: dir })).isError, true);
  fs.writeFileSync(path.join(dir, '.whoflaked', 'report.json'), JSON.stringify({ hello: 1 }));
  assert.match((await text({ cwd: dir })).content[0].text, /not a whoflaked detect report/);
  assert.match((await text({ cwd: dir, out: '../elsewhere' })).content[0].text, /inside cwd/);
  fs.writeFileSync(path.join(dir, '.whoflaked', 'report.json'), JSON.stringify(sampleReport()));
  r = await text({ cwd: dir });
  assert.ok(!r.isError);
  assert.equal(r.structuredContent.flaky, 1);
  assert.equal(r.structuredContent.findings[0].culprits[0], 'a.test::pollutes');
  assert.match(r.content[0].text, /fails.*a\.test::victim|a\.test::victim/);
});

test('[OZ-014] stdout stays protocol-only: every output is one JSON-RPC message', async () => {
  const { call, logs } = harness();
  const msgs = await call(rpc(1, 'tools/call', { name: 'detect', arguments: { cwd: 'nope' } }));
  for (const m of msgs) assert.equal(m.jsonrpc, '2.0');
  assert.equal(logs.length, 0);
});

function sampleReport() {
  return {
    seed: 7,
    generatedAt: '2026-12-17T00:00:00.000Z',
    runner: { name: 'pytest', label: 'pytest' },
    totals: { tests: 3, stable: 2, victim: 1, brittle: 0, nondeterministic: 0, broken: 0, skipped: 0 },
    tests: [
      { id: 'a.test::victim', category: 'victim', runs: 8, fails: 3, evidence: 'passes on its own', investigation: { status: 'found', mode: 'victim', culprits: ['a.test::pollutes'], confirmed: true, probes: 5 } },
      { id: 'a.test::pollutes', category: 'stable', runs: 8, fails: 0 },
    ],
    warnings: [],
    fileErrors: [],
  };
}

test('[OZ-014] summaries name the category, culprit and a reproduce hint', () => {
  const res = detectResult(sampleReport());
  assert.equal(res.findings.length, 1);
  assert.equal(res.findings[0].category, 'victim');
  assert.deepEqual(res.findings[0].culprits, ['a.test::pollutes']);
  assert.equal(res.findings[0].culpritConfirmed, true);
  const text = detectText(res);
  assert.match(text, /1 flaky/);
  assert.match(text, /a\.test::pollutes/);
  assert.match(text, /whoflaked --seed 7/);

  const b = bisectResult({ target: 'a.test::victim', verdict: 'victim', seed: 3, inSuite: 'failed', alone: 'passed', investigation: sampleReport().tests[0].investigation });
  assert.deepEqual(b.culprits, ['a.test::pollutes']);
  assert.match(bisectText(b), /verdict: victim/);
  assert.match(bisectText(b), /a\.test::pollutes/);
});

test('[OZ-014] a clean report says so', () => {
  const rep = sampleReport();
  rep.tests = [rep.tests[1]];
  rep.totals = { ...rep.totals, victim: 0 };
  assert.match(detectText(detectResult(rep)), /No flaky tests found/);
});

// --- cancellation / timeout: a fake CLI that sleeps and records its pid ---
function fakeBin(dir, mode = 'sleep') {
  const f = path.join(dir, 'fake-cli.js');
  fs.writeFileSync(f, `
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(path.join(dir, 'pids'))}, process.pid + ' ' + process.argv.slice(2).join('|') + '\\n');
if (process.argv.includes('--quick')) { process.stdout.write(JSON.stringify({target:'t',verdict:'stable',seed:1,inSuite:'passed',alone:'passed'})); process.exit(0); }
process.on('SIGTERM', () => process.exit(130));
setInterval(() => {}, 1000);
`);
  return f;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 5000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('until timed out'); await new Promise((r) => setTimeout(r, 25)); } };

test('[OZ-014] notifications/cancelled kills the child, sends no response, and the next call in the same cwd runs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-cancel-'));
  const bin = fakeBin(dir);
  const out = [];
  const server = createServer({ send: (m) => out.push(m), bin });
  const pids = () => (fs.existsSync(path.join(dir, 'pids')) ? fs.readFileSync(path.join(dir, 'pids'), 'utf8').trim().split('\n').filter(Boolean) : []);
  const p1 = server.handleLine(JSON.stringify(rpc(1, 'tools/call', { name: 'bisect', arguments: { cwd: dir, test: 'a' } })));
  const p2 = server.handleLine(JSON.stringify(rpc(2, 'tools/call', { name: 'bisect', arguments: { cwd: dir, test: 'b' } })));
  await until(() => pids().length === 1);
  const pid = Number(pids()[0].split(' ')[0]);
  assert.ok(alive(pid));
  await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 'user' } }));
  await p1;
  await until(() => !alive(pid));
  // request 2 was queued behind 1: it now starts (a second process), proving the queue was released
  await until(() => pids().length === 2);
  assert.ok(!out.some((m) => m.id === 1), 'no response for the cancelled request');
  // cancel 2 as well and finish
  await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }));
  await p2;
  assert.deepEqual(out, []);
  assert.match(pids()[0], /bisect\|--test=a\|/);
  server.close();
});

test('[OZ-014] cancelling a request that is still queued means it never starts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-cancelq-'));
  const bin = fakeBin(dir);
  const out = [];
  const server = createServer({ send: (m) => out.push(m), bin });
  const pidFile = path.join(dir, 'pids');
  const p1 = server.handleLine(JSON.stringify(rpc(1, 'tools/call', { name: 'bisect', arguments: { cwd: dir, test: 'a' } })));
  const p2 = server.handleLine(JSON.stringify(rpc(2, 'tools/call', { name: 'bisect', arguments: { cwd: dir, test: 'b' } })));
  await until(() => fs.existsSync(pidFile));
  await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }));
  await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }));
  await Promise.all([p1, p2]);
  assert.equal(fs.readFileSync(pidFile, 'utf8').trim().split('\n').length, 1);
  assert.deepEqual(out, []);
  server.close();
});

test('[OZ-014] timeoutSeconds stops the run and answers with an isError timeout result; the queue continues', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-timeout-'));
  const bin = fakeBin(dir);
  const out = [];
  const server = createServer({ send: (m) => out.push(m), bin });
  await server.handleLine(JSON.stringify(rpc(1, 'tools/call', { name: 'detect', arguments: { cwd: dir, timeoutSeconds: 1 } })));
  assert.equal(out.length, 1);
  assert.equal(out[0].result.isError, true);
  assert.match(out[0].result.content[0].text, /Timed out/);
  const pid = Number(fs.readFileSync(path.join(dir, 'pids'), 'utf8').split(' ')[0]);
  await until(() => !alive(pid));
  // bad value is a tool error, not a crash
  out.length = 0;
  await server.handleLine(JSON.stringify(rpc(2, 'tools/call', { name: 'detect', arguments: { cwd: dir, timeoutSeconds: 0 } })));
  assert.equal(out[0].result.isError, true);
  assert.match(out[0].result.content[0].text, /timeoutSeconds/);
  server.close();
});

test('[OZ-014] timeoutSeconds is in the detect and bisect schemas only; bisect passes the name as --test=<name>', () => {
  for (const t of TOOLS) assert.equal('timeoutSeconds' in t.inputSchema.properties, t.name !== 'last_report', t.name);
});

test('[OZ-007] MCP bisect always passes the test as --test=<name>, also for names like -x and --out=/x', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-bis-'));
  const bin = fakeBin(dir);
  const out = [];
  const server = createServer({ send: (m) => out.push(m), bin });
  for (const [i, name] of ['-x', '--out=/x', 'plain name'].entries()) {
    const p = server.handleLine(JSON.stringify(rpc(i + 1, 'tools/call', { name: 'bisect', arguments: { cwd: dir, test: name, timeoutSeconds: 1 } })));
    await p;
  }
  const lines = fs.readFileSync(path.join(dir, 'pids'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], / bisect\|--test=-x\|/);
  assert.match(lines[1], / bisect\|--test=--out=\/x\|/);
  assert.match(lines[2], / bisect\|--test=plain name\|/);
  server.close();
});
