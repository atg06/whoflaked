# whoflaked

**Your test passes on its own and fails in CI. whoflaked tells you which test broke it, and what it left behind.**

whoflaked runs your suite several times, in its normal order and shuffled, sorts every unstable test by *why* it is unstable, and for order-dependent tests it **names the earlier test that causes the failure**, then re-runs the pair to prove it. For a confirmed culprit it also shows **what that test changed**.

Works with **Jest**, **Vitest**, **pytest**, **Go** and **Mocha**. **RSpec** and **PHPUnit** are experimental. Multi-language folders are supported. Zero dependencies. Nothing to change in your code or config.

```sh
npx whoflaked
```

![whoflaked finding two polluted tests, one that needs setup, one non-deterministic test and one plain failure](docs/demo.svg)

---

## Why

"Flaky" hides three very different problems:

| What you see | What is really going on | What fixes it |
|---|---|---|
| Fails in the full run, passes when you run it alone | **Another test pollutes it** (shared module state, an un-restored mock, a leftover file) | Fix the *other* test |
| Passes in the full run, fails alone or after a reorder | **It needs another test to run first** (it silently relies on setup it does not do) | Give it its own setup |
| Passes and fails with nothing changed | **Non-deterministic** (timing, randomness, network, clocks) | Make it deterministic |

Retries (`jest.retryTimes`, `pytest-rerunfailures`, CI "re-run failed jobs") paper over all three, and the first two are a hunt through hundreds of tests by hand. whoflaked does the hunt for you.

## What you get

For every test that is not rock solid, whoflaked reports:

- **the kind**: order-dependent (polluted), order-dependent (needs setup), non-deterministic, or always failing (a plain failure, not flaky);
- **the culprit** for order-dependent tests: the exact earlier test (or the smallest set of tests) that changes the result, **confirmed** by re-running the culprit followed by the victim twice;
- **what leaked**: the state the culprit changed (see below);
- **the evidence**: its first error line and how often it failed, with an honest 95% interval (3 failures in 9 runs is "33%, somewhere between 12% and 65%", not "33%");
- **a hint**: files or databases left behind between runs are called out separately from in-memory pollution.

Reports go to the terminal, to `.whoflaked/report.md` and `.whoflaked/report.json`, to a self-contained HTML page with `--html`, to a JUnit XML file with `--junit`, and to the GitHub Actions job summary automatically.

## What leaked

When a culprit is confirmed, whoflaked runs the culprit and its victim once more and records what changed in between. The report then names the change and the test that made it:

```
changed: app_state.CACHE  [] → ['item']
changed: app_state.SETTINGS['locale']  'en' → 'tr'
created file: .db
env set: WF_REGION
```

Environment values are never written. Every value passes one redactor: secret-looking names (`token`, `key`, `dsn`, `jwt`, `cookie`, …), credentials inside URLs, JWT-like and other long high-entropy strings, and `password=…` pairs inside dict contents become `<hidden>` (or `***`), also in the PR comment, MCP output and the fix suggestion, which then holds a comment instead of the value. The fix suggestion is built from this measurement. For pytest it is a fixture:

```python
@pytest.fixture(autouse=True)
def _undo_test_stores_item():
    yield
    app_state.CACHE.clear()
```

For Jest and Vitest it is an `afterEach` that undoes the change. Pass `--no-fingerprint` to skip the extra run.

What can be seen depends on the runner:

| Runner | Visible changes |
|---|---|
| pytest | module variables, environment, working directory, files |
| Jest | CommonJS module exports, environment, working directory, files (in a project with its own setup file, only working directory and files) |
| Vitest | files only (tests run in worker processes) |
| Go, Mocha, RSpec, PHPUnit | not measured yet; the report says so |

## Quick start

Run it in the project folder, where you would run your tests:

```sh
npx whoflaked                 # detect: 3 normal runs + 5 shuffled runs, then trace culprits
npx whoflaked --html          # also write .whoflaked/report.html
npx whoflaked -- tests/unit   # anything after -- goes to your test runner
```

Already know the test that misbehaves? Ask about just that one:

```sh
npx whoflaked bisect "test_reports_size_zero_on_boot" --runner pytest
```

```
whoflaked bisect · tests/test_state.py::test_reports_size_zero_on_boot

  in the full suite: failed    on its own: passed
  error: AssertionError: assert 1 == 0

  ORDER-DEPENDENT — another test leaves state behind that breaks it
  fails after: tests/test_state.py::test_stores_item  ✓ confirmed
  changed: app_state.CACHE  [] → ['item']
  fix: Add to conftest.py: an autouse fixture that undoes what test_stores_item leaves behind
  6 targeted runs
```

The runner is detected from `package.json`, config files and the test layout. A folder with tests in more than one language needs `--runner <name>` (`vitest`, `jest`, `mocha`, `pytest`, `go`, `rspec` or `phpunit`). Python projects need Node 18+ to run whoflaked itself; whoflaked uses the Python of your active virtualenv, then `.venv`/`venv` in the project, then `python3` (or `--python <path>`).

## History and baseline

Every run is appended to `.whoflaked/history.jsonl`, the last 200 runs are kept.

```sh
npx whoflaked history              # table of recent runs, and how often each flaky test was seen
npx whoflaked history --json --limit 20
npx whoflaked --baseline last-week-report.json --fail-on new   # an earlier report.json, kept aside
```

`--baseline <report.json>` compares the current run with an earlier report and lists the new and the fixed flaky tests. `--fail-on new` makes the exit code 1 only for tests that are flaky now and were not flaky in the baseline.

## In CI

### GitHub Actions

```yaml
# .github/workflows/flaky.yml
name: flaky tests
on:
  schedule: [{ cron: '0 3 * * 1' }]   # weekly; it runs your suite many times
  workflow_dispatch:

jobs:
  whoflaked:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - uses: atg06/whoflaked@v1
        with:
          args: --repeat 5 --shuffles 10 --html --junit whoflaked.xml
          out-dir: reports/flaky
```

The report lands in the job summary and the `out-dir` folder (default `.whoflaked`) is uploaded as an artifact.

To post the report on pull requests, use `comment: 'true'`. The comment is one sticky comment that is updated on each run, not a new one. It needs `pull-requests: write`:

```yaml
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  whoflaked:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - uses: atg06/whoflaked@v1
        with:
          args: --repeat 3 --shuffles 5
          comment: 'true'
```

Fork pull requests get a read-only token, so the comment is skipped with a warning.

Action inputs: `args` (passed to whoflaked; split on spaces but never glob-expanded, so `*` stays literal), `working-directory`, `out-dir` (where reports are written and uploaded from, default `.whoflaked`), `upload-report` (default `true`), and `comment` (default `false`). Inputs reach the script through environment variables, not inline. To write reports elsewhere, set `out-dir`; do not put `--out` in `args`, because the action already passes `--out` and the later value would win.

Any other CI: `npx whoflaked` and use the exit code.

### Exit codes

| code | meaning |
|---|---|
| 0 | nothing found (per `--fail-on`) |
| 1 | findings: by default any order-dependent or non-deterministic test (`--fail-on flaky`); `order` counts only order-dependent ones, `any` also counts always-failing tests, `new` counts only tests that are not in `--baseline`, `none` never fails. A test file that could not be loaded also gives 1 (unless `--fail-on none`). `bisect` follows `--fail-on` too |
| 2 | usage error, the test runner could not run, or no test ran at all. A pytest collection error also gives 2, so a broken suite is never reported green |
| 130 | interrupted with Ctrl-C or SIGTERM: the test process tree is killed and temporary files are removed |

### JUnit

`--junit <file>` writes JUnit XML for your CI's test report view. Flaky tests are `<flakyFailure>` (counted as passed, but flagged), always failing tests are `<failure>`, and files that could not run are `<error>`.

## Use it from your AI coding agent (MCP)

whoflaked includes an MCP server, so an AI agent such as Claude Code can run detection, ask about one test and read the last report:

```sh
claude mcp add whoflaked -- npx -y whoflaked mcp
```

The tools are `detect`, `bisect` and `last_report`. Configuration for other clients and the full tool reference are in [docs/mcp.md](docs/mcp.md).

## Options

```
whoflaked [detect] [options] [-- <args for your test runner>]
whoflaked bisect <test> [options]
whoflaked history [--json] [--limit <n>] [--out <dir>]
whoflaked mcp

--runner <name>          vitest | jest | mocha | pytest | go | rspec | phpunit (default: detected)
                         (rspec and phpunit are experimental)
--cwd <dir>              project folder (default: current folder)
--repeat <n>             runs in the normal order (default 3)
--shuffles <n>           runs in shuffled orders (default 5; bisect: tries up to 10)
--seed <n>               seed for the shuffles, to reproduce a report
--budget <n>             max targeted runs per investigated test (default 40)
--max-investigations <n> order-dependent tests to trace to a culprit (default 10)
--no-investigate         only classify, do not search for culprits
--no-fingerprint         do not run the extra leak-fingerprint run for confirmed culprits
--timeout <seconds>      give up on a single run after this long (default 600)
--python <path>          Python interpreter for pytest (default: venv or PATH)
--fail-on <what>         flaky (default) | order | any | new | none — what makes the exit code 1
                         (new: only tests that are flaky now and were not in --baseline)
--baseline <report.json> compare with an earlier report: lists new and fixed flaky tests
--junit <file>           also write JUnit XML (flaky tests as <flakyFailure>)
--limit <n>              history: how many runs to list (default 10)
--json                   print the full report as JSON on stdout
--html [file]            also write a self-contained HTML report
--out <dir>              where reports are saved (default .whoflaked)
--no-save                do not write report files
-q, --quiet              no progress output
-v, --verbose            include fix hints in the terminal report
-h, --help               show this help
--version                show the version
```

`--seed` takes 1 to 2147483647. `--html` with a file name must end in `.html`, and a relative path is resolved against `--cwd`. Anything after `--` goes to your test runner. Full runs get all of it. Targeted runs (`bisect`, and the probes that search for a culprit) get only its options, such as `--config x` or `-p plugin`; paths and name filters are dropped, because they would select different tests.

Every report ends with `Reproduce these runs: whoflaked --seed <n>`; the same seed gives the same shuffles.

## How it works

1. **Observe.** Run the suite `--repeat` times in the normal order and `--shuffles` times in seeded shuffled orders. whoflaked's own reporter or plugin for each runner records every result *in execution order*.
2. **Classify.** A test that changes result with the order unchanged is **non-deterministic**. A test that is consistent in the normal order but changes in a shuffle is a candidate; the shuffle is re-run with the same seed, and only if the result repeats is it **order-dependent**. Tests that fail every time, and every order-dependent test, are run alone: failing alone means *always failing* or *needs setup*, passing alone means *polluted*.
3. **Trace.** For each order-dependent test whoflaked takes the observed run with the fewest tests before it and searches those tests. Each probe runs half of the remaining candidates plus the target, and the runner's report says which candidates really ran before the target. If the target misbehaves, the culprit is among them; if not, they are cleared. With one culprit (the usual case) that is a binary search: finding one culprit among 50 candidates takes 8–9 runs in total, among 1,000 it takes 13 (reproduction and the two confirmation runs included; `node scripts/probe-cost.mjs` measures it). When no single test is enough, whoflaked falls back to delta debugging (ddmin) and reports the minimal set.
4. **Confirm.** The culprit followed by the target must reproduce the behaviour twice in a row before the report says *confirmed*.
5. **Measure.** For a confirmed culprit, one extra run records what it changed (see [What leaked](#what-leaked)).

More detail, including why fail rates come with Wilson intervals: [docs/how-it-works.md](docs/how-it-works.md).

## Supported runners

| Runner | Checked | Where a culprit can be |
|---|---|---|
| Vitest | 3.2, 4.1, 5.1 | earlier tests in the same file (Vitest isolates each file) |
| Jest | 29.7, 30.5 | earlier tests in the same file **and** in earlier files (whoflaked runs Jest `--runInBand`) |
| pytest | 7.4, 9.1 | any earlier test (one interpreter runs them all) |
| Mocha | CI fixture (Mocha 11) | any earlier test in any file (one process, `--no-parallel`) |
| Go | CI (`go test`, stable) | earlier tests in the same package (each package runs in its own process) |
| RSpec (experimental) | CI only | any earlier spec (one Ruby process runs every file) |
| PHPUnit (experimental) | CI only | any earlier test (databases and files can leak across files) |

RSpec and PHPUnit are experimental: CI runs them on a real install, but they have not been checked on a local machine yet. The terminal says so when they run.

Requires Node 18.18+ (Vitest 5 itself needs Node 22.12+), Jest 29.2+ for `--randomize`, Vitest 3+, pytest 7+.

## Limits, honestly

- **It costs runs.** The default is 8 full runs plus a few targeted ones. On a 10-minute suite, run it on a schedule or with `-- <subset>`, not on every push.
- **Jest and Vitest cannot reorder tests inside a file.** When a culprit is defined *after* its victim in the same file, whoflaked uses seeded shuffles to get it to run first, so it may need a few more probes there.
- **Vitest isolates files** (`isolate: true`, the default), so whoflaked looks for Vitest culprits inside the victim's file. Interference across files through files on disk or a database shows up as non-deterministic, with the "something outlives the test process" hint when the pattern fits.
- **What leaked is measured only for confirmed culprits**, with one extra run, and only for the runners in the table above. Go, Mocha, RSpec and PHPUnit do not measure it yet.
- **Parallelism is turned off** while whoflaked runs (Jest `--runInBand`, pytest-xdist `-n 0`) so that order means something. Races that only happen in parallel are outside its reach.
- **Shuffles are a sample.** Five shuffles will not reveal every order dependency in a big suite; raise `--shuffles` for a deeper sweep. What whoflaked does report, it has observed and re-checked.
- **Identical full names** in one file are merged into one test. If any copy fails, the test counts as failing.
- **Retries are switched off** while whoflaked runs (`pytest-rerunfailures`, Vitest `--retry=0`). Its Jest reporter counts a test that passes only after `jest.retryTimes()` as failed.
- **Name collisions:** if a selected name also matches other tests, those extra tests run too and count as observations, so the culprit stays correct.
- **Long selections:** when a `-t` name pattern would be too long for the command line, whoflaked selects by file instead. That is coarser; the culprit search still relies only on what it observed.

## Compared with

- [`detect-test-pollution`](https://github.com/asottile/detect-test-pollution) and [`pytest-bisect-tests`](https://pypi.org/project/pytest-bisect-tests/): excellent bisectors for pytest when you already know the failing test. whoflaked also finds the tests, tells the four kinds apart, handles state-setters and multi-test combinations, shows what the culprit changed, and covers Jest, Vitest, Mocha and Go.
- `jest --randomize`, `vitest --sequence.shuffle`, `pytest-randomly`: reveal order problems; whoflaked uses them and then explains what they revealed.
- Retries: keep CI green, keep the bug.

## Contributing

Bug reports with a small reproducing suite are gold. See [CONTRIBUTING.md](CONTRIBUTING.md); `npm test` runs the unit tests, `npm run test:integration` drives the real runner fixtures.

## License

[Apache-2.0](LICENSE)
