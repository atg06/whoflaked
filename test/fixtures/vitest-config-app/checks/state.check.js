import { test, expect } from 'vitest';
import { cache } from '../state.js';

test('fills the cache', () => {
  cache.push('x');
  expect(cache).toHaveLength(1);
});
test('cache is empty on boot', () => {
  expect(cache).toHaveLength(0);
});
