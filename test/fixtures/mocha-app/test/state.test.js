const assert = require('node:assert/strict');
const { cache, settings } = require('../src.js');

describe('cache', () => {
  it('cache starts empty', () => {
    assert.equal(cache.length, 0);
  });
  it('stores an item', () => {
    cache.push('item');
    assert.ok(cache.includes('item'));
  });
  it('reports size zero on boot', () => {
    assert.equal(cache.length, 0);
  });
});

describe('settings', () => {
  it('switches locale to tr', () => {
    settings.locale = 'tr';
    assert.equal(settings.locale, 'tr');
  });
  it('formats with the active locale', () => {
    assert.equal(settings.locale, 'tr');
  });
});
