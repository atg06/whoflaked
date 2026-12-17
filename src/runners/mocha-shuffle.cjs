// whoflaked root hook plugin for Mocha (>= 10), loaded with --require. It is
// inert unless one of these environment variables is set:
//   WHOFLAKED_FILE_ORDER  JSON file with the absolute paths to run, in order.
//                         Other files are dropped, even if a .mocharc "spec"
//                         pulled them in (Mocha merges "spec" with the files
//                         it is given). Mocha runs root-level tests before any
//                         describe(), so use describe() blocks for file order.
//   WHOFLAKED_SEED        shuffles the files, then the suites and tests inside
//                         each file, with this seed. Mocha has no shuffle of
//                         its own.
// The tree is rewritten in a root beforeAll hook: by then every file is
// loaded, and Mocha reads suite.suites / suite.tests only after that hook.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rnd) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

const norm = (p) => path.resolve(p).toLowerCase();

function shuffleInside(suite, rnd) {
  shuffle(suite.tests, rnd);
  shuffle(suite.suites, rnd);
  for (const child of suite.suites) shuffleInside(child, rnd);
}

/** Shuffle whole files first (their top-level suites and tests move together), then what is inside. */
function shuffleRoot(root, rnd) {
  const files = [...new Set([...root.suites, ...root.tests].map((x) => x.file))];
  const order = new Map(files.map((f) => [f, 0]));
  const list = [...order.keys()];
  shuffle(list, rnd);
  list.forEach((f, i) => order.set(f, i));
  const byFile = (a, b) => order.get(a.file) - order.get(b.file);
  for (const s of root.suites) shuffleInside(s, rnd);
  shuffle(root.suites, rnd); // top-level suites of one file in a random order...
  root.suites.sort(byFile); // ...but files stay together (stable sort)
  shuffle(root.tests, rnd);
  root.tests.sort(byFile);
}

function applyFileOrder(root, listFile) {
  const rank = new Map(JSON.parse(fs.readFileSync(listFile, 'utf8')).map((p, i) => [norm(p), i]));
  const rankOf = (x) => (x.file ? rank.get(norm(x.file)) : undefined);
  const keep = (x) => !x.file || rank.has(norm(x.file));
  const byRank = (a, b) => (rankOf(a) ?? 1e9) - (rankOf(b) ?? 1e9);
  root.suites = root.suites.filter(keep).sort(byRank);
  root.tests = root.tests.filter(keep).sort(byRank);
}

exports.mochaHooks = {
  beforeAll() {
    const orderFile = process.env.WHOFLAKED_FILE_ORDER;
    const seed = process.env.WHOFLAKED_SEED;
    if (!orderFile && (seed === undefined || seed === '')) return;
    let root = this.test.parent;
    while (root.parent) root = root.parent;
    const rnd = seed !== undefined && seed !== '' ? mulberry32(Number(seed)) : null;
    if (orderFile) {
      applyFileOrder(root, orderFile);
      // Ordered subset with a seed: the file order stays, what is inside moves.
      if (rnd) {
        for (const s of root.suites) shuffleInside(s, rnd);
        const inFile = (list) => {
          const key = new Map(list.map((x) => [x, rnd()]));
          const rank = new Map();
          list.forEach((x) => { if (!rank.has(x.file)) rank.set(x.file, rank.size); });
          return list.slice().sort((a, b) => rank.get(a.file) - rank.get(b.file) || key.get(a) - key.get(b));
        };
        root.suites = inFile(root.suites);
        root.tests = inFile(root.tests);
      }
    } else {
      shuffleRoot(root, rnd);
    }
  },
};
