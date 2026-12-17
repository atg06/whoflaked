// whoflaked test sequencer for Jest. Orders test files by the list in the
// JSON file named by WHOFLAKED_FILE_ORDER (absolute paths), or shuffles them
// with the seed in WHOFLAKED_SEED. Files not in the list keep Jest's order
// and run after the listed ones.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

let Base;
try {
  Base = require('@jest/test-sequencer').default;
} catch {
  // @jest/test-sequencer lives next to jest; resolve it from the project.
  const { createRequire } = require('node:module');
  const req = createRequire(path.join(process.cwd(), 'package.json'));
  Base = req(req.resolve('@jest/test-sequencer', { paths: [path.dirname(req.resolve('jest/package.json'))] })).default;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const norm = (p) => path.resolve(p).toLowerCase();

class WhoflakedSequencer extends Base {
  sort(tests) {
    const byPath = [...tests].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const orderFile = process.env.WHOFLAKED_FILE_ORDER;
    if (orderFile) {
      const order = JSON.parse(fs.readFileSync(orderFile, 'utf8')).map(norm);
      const rank = new Map(order.map((p, i) => [p, i]));
      return byPath.sort((a, b) => (rank.get(norm(a.path)) ?? 1e9) - (rank.get(norm(b.path)) ?? 1e9));
    }
    const seed = process.env.WHOFLAKED_SEED;
    if (seed !== undefined && seed !== '') {
      const rnd = mulberry32(Number(seed));
      for (let i = byPath.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [byPath[i], byPath[j]] = [byPath[j], byPath[i]];
      }
    }
    return byPath;
  }
}
module.exports = WhoflakedSequencer;
