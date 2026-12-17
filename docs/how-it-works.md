# How whoflaked works

## Vocabulary

The research literature on flaky tests (iDFlakies, iPFlakies, PolDet) splits
order-dependent tests into two kinds, and whoflaked uses the same split:

| whoflaked says | literature | meaning |
|---|---|---|
| order-dependent (polluted) | *victim* | passes alone, fails after a **polluter** ran |
| order-dependent (needs setup) | *brittle* | fails alone, passes only after a **state-setter** ran |
| non-deterministic | *NOD* | changes result with the order unchanged |
| always failing | — | fails every time, also alone; a normal failure |

## 1. Observing runs

Every run goes through whoflaked's own reporter (Jest, Vitest) or plugin
(pytest), which appends one JSON line per test **in the order the tests
finished**. That order is what everything else trusts: whoflaked never assumes
the runner did what it was asked.

| | normal order | shuffled order | ordered subset |
|---|---|---|---|
| pytest | collection order | whoflaked's plugin shuffles items with the seed | plugin runs exactly the given node ids in the given order |
| Jest | files sorted by path, in band | whoflaked's sequencer shuffles files; `--randomize --seed` shuffles tests | sequencer orders files, `-t` selects tests; inside a file Jest keeps definition order |
| Vitest | Vitest's own | `--sequence.shuffle --sequence.seed` | file filter + `-t`; definition order inside a file |

## 2. Classifying

With `R` runs in the normal order and `S` shuffled runs:

1. Never failed → **stable**.
2. Different results among the `R` normal runs → **non-deterministic**. If it
   passed the first time and failed every time after, whoflaked adds that
   something survives between runs (a file, a database row), because in-memory
   state cannot outlive the process.
3. Consistent in the normal order, different in a shuffle → candidate. The
   shuffle is re-run with the same seed. Same result again → **order-dependent**;
   otherwise non-deterministic.
4. Every order-dependent test and every test that failed in all runs is run
   **alone**. Order-dependent and fails alone → needs setup; passes alone →
   polluted. Failed everywhere and alone → always failing; passes alone →
   polluted (a polluter ran before it in every order tried).

## 3. Tracing the culprit

Start from the observed full run with the fewest tests before the target in
which the target misbehaved (failed, for a polluted test; passed, for one that
needs setup). The tests that ran before it are the candidates `C`.

Observations use every test that ran before the target in a probe, not only
the tests whoflaked asked for. Unrequested tests that share the target's name
are included, and in Vitest that means every test in the same file. So `B`
below is the full set that really ran first.

Repeat while more than one candidate is left:

- Run the first half `H` of `C`, then the target.
- Read back which members of `H` actually ran before the target: `B`.
- Target misbehaved → the culprit is in `B`: `C = B`.
- Target behaved → `B` is cleared: `C = C − B`.

Until the target has misbehaved once, every probe uses all of `C` (this is the
reproduction step), so a failure that does not reproduce is reported as such
instead of being pinned on an innocent test.

**Why "read back" matters.** Jest and Vitest keep definition order inside a
file, so a candidate defined after the target cannot be placed before it. For
those, whoflaked shuffles the probe with a fresh seed and lets the observation
decide what was learned. pytest probes are exact.

**Several culprits.** If the set empties, no single test is enough. Where the
order can be controlled exactly (pytest, and Jest across files), whoflaked runs
delta debugging (Zeller's ddmin) on the last set that reproduced the behaviour
and reports a minimal set.

**Confirmation.** The culprit(s) then the target must misbehave twice in a row
with the culprits observed before the target. Only then does the report say
*confirmed*.

**Outcomes that name no culprit.**
- If the confirmation runs contradict the search, the result is `inconclusive`
  and no culprit is named.
- If `--budget` runs out first, the result is `budget`: the report lists the
  remaining candidates and does not call them confirmed.
- A target whose misbehaviour does not reproduce (`not-reproduced`), or that
  misbehaves with no earlier test before it, is classified **non-deterministic**,
  and the reason is kept as evidence.

**Cost.** `node scripts/probe-cost.mjs` measures the search on a simulated
runner: one culprit among 50 candidates takes 8–9 runs, among 1,000 it takes
13, reproduction and confirmation included. `--budget` caps it per test
(default 40); when the cap is hit the report lists the remaining candidates.

## 4. The numbers

A fail rate from a handful of runs is weak evidence, so whoflaked prints it
with a 95% Wilson score interval. Wilson rather than the textbook
`p ± 1.96·√(p(1−p)/n)` because the textbook interval collapses to `[0, 0]`
for zero failures and spills outside `[0, 1]` at small `n`. Only runs in which
the test actually ran count; targeted runs (alone, probes) do not.

## 5. Reproducibility

Every shuffle seed comes from one base seed (`--seed`, random by default and
printed at the end), through a seeded generator. The same seed on the same code
gives the same shuffles, the same probes and the same report, as long as the
tests themselves behave the same.

## 6. What leaked

Once a culprit is confirmed (and only then, once per culprit set), whoflaked
runs the culprit and its victim one more time with a fingerprint switched on.
Each test's window runs from its start to the start of the next test, or to
the end of its file, so cleanup in `afterEach` is part of the test that made
it. The run records what changed in that window. How this is done depends on
the runner:

| Runner | Mechanism | Sees |
|---|---|---|
| pytest | whoflaked's plugin takes a snapshot before and after each test | module variables, environment, working directory, files |
| Jest | a setup file is added to `setupFilesAfterEnv` for that run only, next to the project's own entries; it snapshots `require.cache` exports, environment, working directory and files | CommonJS module exports, environment, working directory, files |
| Vitest | the project tree is compared before and after the run of the culprits | files only (tests run in worker processes) |
| Go, Mocha, RSpec, PHPUnit | no fingerprint yet | nothing; the report says so |

If a Jest project already has its own setup file that whoflaked cannot extend,
the run falls back to measuring from outside Jest: files and working directory
only.

The changes are cleaned before they reach the report. Names that look like
secrets (`secret`, `token`, `password`, `api_key`, `auth`, ...) have their
values replaced with `<hidden>`. Environment values are never stored, only
the name and whether it was set, changed or unset. Values are cut to 80
characters, at most 30 changes are shown, and identical changes are merged.
When a change can only be placed in a test file, the report says it is per file.

The fix suggestion is generated from these changes: a pytest autouse fixture
that undoes them, or an `afterEach` (Jest, Vitest) that does. `--no-fingerprint`
skips this step.
