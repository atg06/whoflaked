const { cache } = require('../state.js');

test('setup file ran', () => {
  expect(globalThis.__WF_SETUP_DONE).toBe(true);
});
test('fills the cache', () => {
  cache.push('x');
  expect(cache).toHaveLength(1);
});
test('cache is empty on boot', () => {
  expect(globalThis.__WF_SETUP_DONE).toBe(true);
  expect(cache).toHaveLength(0);
});
