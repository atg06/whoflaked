# Contributing

Thanks for helping! whoflaked has no runtime dependencies and should stay that way.

## Set up

```sh
git clone https://github.com/atg06/whoflaked && cd whoflaked
npm test                                   # unit tests, no runners needed
(cd test/fixtures/vitest-app && npm install)
(cd test/fixtures/jest-app && npm install)
(cd test/fixtures/mocha-app && npm install)
python -m pip install pytest
# Go: go-app is a plain module, nothing to install (needs the `go` tool).
# RSpec (experimental): gem install rspec, then run from test/fixtures/rspec-app.
# PHPUnit (experimental): (cd test/fixtures/phpunit-app && composer install)
npm run test:integration                   # drives the real runners
```

Go, RSpec and PHPUnit need their toolchains on the PATH. Without them the
integration tests for those runners cannot run; CI installs them on every push.

The fixtures are small suites with every kind of problem planted on purpose:
a polluter, a state-setter, a cross-file polluter (Jest), a two-test
combination (pytest), a non-deterministic test and a plain failure.
`go-app`, `mocha-app`, `rspec-app` and `phpunit-app` carry the same kinds of
problem for their runners.

The config fixtures (`jest-config-app`, `vitest-config-app`) take their
`node_modules` from `jest-app` and `vitest-app` through a symlink, so they need
no install of their own. `pytest-plugin-app` holds a small pytest plugin
(`myplug.py`) that checks `-p <plugin>` survives targeted runs; it needs only
pytest.

`scripts/render-demo.mjs` regenerates `docs/demo.svg` from a real run on the
pytest fixture.

## Layout

```
bin/whoflaked.js          entry point
src/cli.js                arguments, exit codes, report files
src/core/session.js       turns a plan ({ ids, seed }) into a real run
src/core/detect.js        repeated + shuffled runs, classification
src/core/narrow.js        culprit search (binary search, ddmin, confirmation)
src/core/bisect.js        the `bisect` command
src/core/fingerprint.js   "what leaked" measurement for confirmed culprits
src/core/history.js       history.jsonl and baseline comparison
src/runners/*.js          one adapter per runner (+ reporter / plugin / sequencer)
src/runners/index.js      runner registry and detection
src/report/*.js           terminal, Markdown, HTML, JUnit, history, baseline
src/mcp/*.js              MCP server (`whoflaked mcp`)
test/helpers/fake.js      a simulated runner for fast, exact unit tests
```

## Adding a runner

An adapter needs to: run all tests (optionally shuffled with a seed), run an
ordered subset, and report each result in execution order as JSON lines to
`WHOFLAKED_OUT`. Declare how much order it can control (`orderControl`: `exact`,
`files` or `none`) and where culprits can live (`candidateScope`: `all` or
`same-file`); `narrow.js` adapts to both. Optionally declare `fingerprint`
(`in-process` or `external`) to get the "what leaked" section; without it the
report says leak fingerprints are not available for that runner. Set
`experimental: true` if the adapter has not been run on a real install. Add a
fixture under `test/fixtures/` and an integration test.

## Bug reports

The best report is a tiny suite that reproduces the problem, plus the output
of `whoflaked --json --seed <n>`.
