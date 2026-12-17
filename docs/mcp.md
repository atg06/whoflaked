# whoflaked as an MCP server

`whoflaked mcp` starts a [Model Context Protocol](https://modelcontextprotocol.io) server on
stdio, so an AI assistant (Claude Code, Claude Desktop, Cursor, ...) can find flaky tests and
the test that causes them without you copying output around.

- Transport: stdio, one JSON-RPC 2.0 message per line. Protocol version `2025-06-18`
  (older `2025-03-26` and `2024-11-05` are answered when a client asks for them).
- No dependencies. Needs Node 18.18+ and the test runner of your project.
- stdout carries only protocol messages. Progress lines of long runs go to stderr.

## Configure your client

### Claude Code

```sh
claude mcp add whoflaked -- npx -y whoflaked mcp
```

Or in `.mcp.json` at the project root:

```json
{
  "mcpServers": {
    "whoflaked": { "command": "npx", "args": ["-y", "whoflaked", "mcp"] }
  }
}
```

### Claude Desktop

Edit `claude_desktop_config.json` (Settings, Developer, Edit Config) and restart the app:

```json
{
  "mcpServers": {
    "whoflaked": { "command": "npx", "args": ["-y", "whoflaked", "mcp"] }
  }
}
```

On Windows, if `npx` is not found, use `"command": "npx.cmd"`.

### Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (all projects):

```json
{
  "mcpServers": {
    "whoflaked": { "command": "npx", "args": ["-y", "whoflaked", "mcp"] }
  }
}
```

## Tools

All tools need `cwd`, the **absolute** path of the project. It must exist and be a folder.

| Tool | Arguments | Result |
| --- | --- | --- |
| `detect` | `cwd`, `runner?`, `repeat?` (1-50), `shuffles?` (0-100), `seed?`, `budget?`, `timeoutSeconds?` | Runs the suite in order and shuffled, classifies every unstable test, names the culprit, what it leaks and a fix. Saves `.whoflaked/report.json`. Can take minutes. |
| `bisect` | `cwd`, `test`, `runner?`, `seed?`, `timeoutSeconds?` | Verdict for one test (`victim`, `brittle`, `nondeterministic`, `broken`, `stable`, ...) and the culprit. `test` is a full id or a part that matches exactly one test. |
| `last_report` | `cwd`, `out?` | Summary of the last saved `report.json`. Runs nothing. |

`runner` is one of `vitest`, `jest`, `mocha`, `pytest`, `go`, `rspec`, `phpunit`; leave it out to
detect it. Every result has a text summary and `structuredContent` with the fields `findings[]`
(`test`, `category`, `culprits`, `culpritConfirmed`, `fingerprint`, `suggestion`, `hint`), `totals`
and `seed`.

Errors in a tool (bad path, unknown runner, no such test, the runner failing to start) come back
as a result with `isError: true` and a message. Protocol problems use JSON-RPC error codes
(`-32700` invalid JSON, `-32600` invalid request, `-32601` unknown method, `-32602` bad params).

Runs in the same folder are queued, never overlapped, because they share report files and caches.

Cancelling: when the client sends `notifications/cancelled` for a running `detect` or `bisect`,
whoflaked stops its test processes (the CLI gets SIGTERM, kills the whole test process tree and
exits), the next queued call in that folder starts, and, as MCP requires, no response is sent for
the cancelled request. `timeoutSeconds` (optional, no default) does the same on a timer and then
answers with an `isError: true` timeout result.

## Security

`detect` and `bisect` **run the test code in the folder the agent gives them**, with your
user's permissions: a malicious test or config file can do anything you can. Use them only on
projects you trust, and keep your MCP client's tool approval switched on so you see each `cwd`
before it runs. `last_report` only reads a saved report.

## Try it by hand

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"hand","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | npx -y whoflaked mcp
```
