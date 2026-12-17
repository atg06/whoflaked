const fs = require('node:fs');
const path = require('node:path');

test('adds numbers', () => { expect(1 + 1).toBe(2); });
test('multiplies numbers', () => { expect(2 * 3).toBe(6); });
test('divides numbers (bug)', () => { expect(7 / 2).toBe(3); });

test('talks to a slow service', () => {
  const f = path.join(__dirname, '..', '.flip');
  const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0;
  fs.writeFileSync(f, String(n + 1));
  expect(n % 2).toBe(0);
});
