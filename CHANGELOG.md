# Changelog

## 2.0.0 — 2026-12-17

- **What leaked.** For a confirmed culprit, one extra run shows what the
  culprit changed: module variables (pytest, Jest CommonJS exports), environment
  variables, the working directory, and files created, deleted or modified.
  Secret-looking names are hidden and environment values are never written.
  Vitest: files only. `--no-fingerprint` turns it off.
- **Suggested fix.** A fix per runner, built from the measured leak (for example
  an autouse fixture in pytest, an `afterEach` in Jest and Vitest).
- **More runners.** Go (`go test`), Mocha, RSpec and PHPUnit. RSpec and PHPUnit
  are experimental and say so in the output. A folder with several languages
  needs `--runner`.
- **History and baseline.** Every run is appended to `history.jsonl` (last 200
  runs). `whoflaked history [--json] [--limit <n>]` shows the trend;
  `--baseline <report.json>` lists new and fixed flaky tests; `--fail-on new`
  fails only on tests that are newly flaky.
- **JUnit XML.** `--junit <file>`: flaky tests as `<flakyFailure>`, always
  failing tests as `<failure>`, files that could not load as `<error>`.
- **GitHub Action.** `comment: 'true'` posts the report as one sticky pull
  request comment, updated in place on each run (needs
  `pull-requests: write`). `upload-report` controls the artifact upload.
- **MCP server.** `whoflaked mcp` exposes `detect`, `bisect` and `last_report`
  to AI coding agents over stdio. See `docs/mcp.md`.
- Exit codes: `--fail-on` gains `new`.

## 1.0.0 — 2026-12-17

(Not published; kept as history.)


First release.

- `whoflaked` / `whoflaked detect`: repeated and seeded shuffled runs; every
  unstable test classified as order-dependent (polluted), order-dependent
  (needs setup), non-deterministic or always failing.
- Culprit search for order-dependent tests: observation-based binary search,
  delta debugging (ddmin) for multi-test combinations, two-run confirmation.
- `whoflaked bisect <test>` for a single test.
- Runners: Jest 29.2+ (in-file and cross-file culprits), Vitest 3+ (in-file),
  pytest 7+ (anywhere).
- Reports: terminal, Markdown, JSON, self-contained HTML, GitHub Actions job
  summary. Fail rates with 95% Wilson intervals. Reproducible with `--seed`.
- GitHub Action (`uses: atg06/whoflaked@v1`), with an `out-dir` input.
- Hardening: culprit search counts every test that ran before the target,
  including same-name tests; a contradicted or budget-limited search names no
  confirmed culprit; `--budget` is a hard cap, verification included.
- Options after `--` (`--config`, `-p`) reach targeted runs; paths and filters
  do not. `--html` paths resolve against `--cwd`; `--seed` takes 1 to 2147483647.
- Retries are off for every runner. Identical test names are merged, and a
  failing copy makes the test failing.
- Exit codes: 130 on Ctrl-C or SIGTERM (test process tree killed); an unloadable
  test file gives at least 1; no tests run or a pytest collection error gives 2.
  `bisect` follows `--fail-on`.
