import { describe, test, expect } from 'vitest';
import { cache, settings } from '../src.js';

describe('cache', () => {
  test('cache starts empty', () => {
    expect(cache).toHaveLength(0);
  });
  test('stores an item', () => {
    cache.push('item');
    expect(cache).toContain('item');
  });
  test('reports size zero on boot', () => {
    expect(cache.length).toBe(0);
  });
});

describe('settings', () => {
  test('switches locale to tr', () => {
    settings.locale = 'tr';
    expect(settings.locale).toBe('tr');
  });
  test('formats with the active locale', () => {
    expect(settings.locale).toBe('tr');
  });
});
