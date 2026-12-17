const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('math', () => {
  it('adds numbers', () => { assert.equal(1 + 1, 2); });
  it('multiplies numbers', () => { assert.equal(2 * 3, 6); });
  it('divides numbers (bug)', () => { assert.equal(7 / 2, 3); });

  it('talks to a slow service', () => {
    const f = path.join(__dirname, '..', '.flip');
    const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0;
    fs.writeFileSync(f, String(n + 1));
    assert.equal(n % 2, 0);
  });
});
