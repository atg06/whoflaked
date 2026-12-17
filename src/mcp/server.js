// whoflaked as an MCP server: JSON-RPC 2.0 over stdio, one JSON message per
// line. stdout carries ONLY protocol messages; everything else goes to stderr.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { TOOLS, callTool, ToolError, CancelledError } from './tools.js';

const PKG = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8'));

export const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const LATEST = SUPPORTED_VERSIONS[0];

export const ERR = { PARSE: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603 };

const INSTRUCTIONS = 'whoflaked finds flaky tests and the test that breaks them. Call detect for a whole project (slow: it runs the suite many times), bisect to explain one test, last_report to read the last saved result without running anything.';

class RpcError extends Error {
  constructor(code, message, data) { super(message); this.code = code; this.data = data; }
}

/**
 * Transport-independent server: feed it lines with handleLine(), it hands
 * every outgoing message to `send(obj)`. Returns a promise that settles when
 * the (possibly slow) handling of that line is done.
 */
export function createServer({ send, log = () => {}, bin }) {
  const procs = new Set();
  const queues = new Map(); // cwd -> promise: runs in one folder never overlap
  const pending = new Set();
  const inflight = new Map(); // request id -> AbortController
  let initialized = false;

  const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message, data) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } });

  async function handleRequest(msg) {
    const { id, method, params } = msg;
    switch (method) {
      case 'initialize': {
        const asked = params && params.protocolVersion;
        if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) throw new RpcError(ERR.INVALID_PARAMS, 'params must be an object');
        if (asked !== undefined && typeof asked !== 'string') throw new RpcError(ERR.INVALID_PARAMS, 'protocolVersion must be a string');
        initialized = true;
        return {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : LATEST,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'whoflaked', title: 'whoflaked', version: PKG.version },
          instructions: INSTRUCTIONS,
        };
      }
      case 'ping': return {};
      case 'tools/list': return { tools: TOOLS };
      case 'tools/call': {
        if (!params || typeof params !== 'object' || Array.isArray(params)) throw new RpcError(ERR.INVALID_PARAMS, 'params must be an object with "name"');
        if (typeof params.name !== 'string') throw new RpcError(ERR.INVALID_PARAMS, '"name" must be a string');
        if (!TOOLS.some((t) => t.name === params.name)) throw new RpcError(ERR.INVALID_PARAMS, `Unknown tool: ${params.name}`);
        const args = params.arguments;
        let key = '';
        if (args && typeof args === 'object' && typeof args.cwd === 'string') key = path.resolve(args.cwd);
        const ac = new AbortController();
        inflight.set(id, ac);
        const run = async () => {
          if (ac.signal.aborted) throw new CancelledError('cancelled');
          try {
            return await callTool(params.name, args, { log: (l) => log(`[${params.name}] ${l}`), procs, signal: ac.signal, bin });
          } catch (e) {
            if (e instanceof CancelledError) throw e;
            if (e instanceof ToolError) return { content: [{ type: 'text', text: e.message }], isError: true };
            log(`internal error in ${params.name}: ${e && e.stack}`);
            return { content: [{ type: 'text', text: `Internal error: ${e && e.message}` }], isError: true };
          }
        };
        if (!key) return run().finally(() => inflight.delete(id));
        const prev = queues.get(key) || Promise.resolve();
        const next = prev.then(run, run).finally(() => inflight.delete(id));
        queues.set(key, next.catch(() => {}));
        return next;
      }
      default:
        throw new RpcError(ERR.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') {
      return fail(msg && typeof msg === 'object' && !Array.isArray(msg) ? msg.id : null, ERR.INVALID_REQUEST, 'Invalid Request: expected a JSON-RPC 2.0 object');
    }
    const isRequest = 'id' in msg && typeof msg.method === 'string';
    if (typeof msg.method !== 'string') {
      // A response to something we never sent, or garbage: ignore responses, reject the rest.
      if ('result' in msg || 'error' in msg) return;
      return fail(msg.id, ERR.INVALID_REQUEST, 'Invalid Request: "method" must be a string');
    }
    if (!isRequest) {
      // Notification: never answered. notifications/cancelled stops the matching in-flight request.
      if (msg.method === 'notifications/cancelled') {
        const rid = msg.params && msg.params.requestId;
        const ac = inflight.get(rid);
        if (ac && !ac.signal.aborted) ac.abort('cancelled');
      }
      return;
    }
    if (typeof msg.id !== 'string' && typeof msg.id !== 'number') return fail(null, ERR.INVALID_REQUEST, 'Invalid Request: "id" must be a string or number');
    try {
      const result = await handleRequest(msg);
      reply(msg.id, result);
    } catch (e) {
      if (e instanceof CancelledError) return; // MCP: do not answer a cancelled request
      if (e instanceof RpcError) fail(msg.id, e.code, e.message, e.data);
      else { log(`internal error: ${e && e.stack}`); fail(msg.id, ERR.INTERNAL, 'Internal error'); }
    }
  }

  function handleLine(line) {
    if (!line.trim()) return Promise.resolve();
    let msg;
    try { msg = JSON.parse(line); } catch { fail(null, ERR.PARSE, 'Parse error: not valid JSON'); return Promise.resolve(); }
    let p;
    if (Array.isArray(msg)) { // JSON-RPC batches were removed from MCP in 2025-06-18
      fail(null, ERR.INVALID_REQUEST, 'Invalid Request: batches are not supported');
      return Promise.resolve();
    }
    p = handleMessage(msg);
    pending.add(p);
    p.finally(() => pending.delete(p));
    return p;
  }

  return {
    handleLine,
    idle: () => Promise.allSettled([...pending]),
    close() { for (const p of procs) p.kill(); },
    get initialized() { return initialized; },
  };
}

/** Run on process stdin/stdout until stdin ends. Resolves to an exit code. */
export function serve({ stdin = process.stdin, stdout = process.stdout, stderr = process.stderr } = {}) {
  const log = (l) => { try { stderr.write(`whoflaked-mcp: ${l}\n`); } catch { /* stderr gone */ } };
  const server = createServer({ send: (obj) => stdout.write(JSON.stringify(obj) + '\n'), log });
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });
    rl.on('line', (line) => { server.handleLine(line); });
    const done = async () => { await server.idle(); server.close(); resolve(0); };
    rl.on('close', done);
    const stop = () => { server.close(); resolve(0); };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    log(`ready (whoflaked ${PKG.version}, MCP ${LATEST})`);
  });
}
