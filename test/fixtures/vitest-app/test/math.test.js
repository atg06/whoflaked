import { test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

test('adds numbers', () => { expect(1 + 1).toBe(2); });
test('multiplies numbers', () => { expect(2 * 3).toBe(6); });
test('divides numbers (bug)', () => { expect(7 / 2).toBe(3); });

// Non-deterministic: fails on every other invocation, independent of order.
test('talks to a slow service', () => {
  const f = path.join(import.meta.dirname, '..', '.flip');
  const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0;
  fs.writeFileSync(f, String(n + 1));
  expect(n % 2).toBe(0);
});
