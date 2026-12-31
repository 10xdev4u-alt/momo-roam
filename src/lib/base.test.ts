import { describe, expect, it } from 'vitest';
import { stripBase, withBase } from './base';

const BASE = '/momo-roam/';

describe('base path helpers', () => {
  it('strips the base from app routes', () => {
    expect(stripBase('/momo-roam/s/s-abc', BASE)).toBe('/s/s-abc');
    expect(stripBase('/momo-roam/', BASE)).toBe('/');
    expect(stripBase('/momo-roam', BASE)).toBe('/');
    expect(stripBase('/s/s-abc', BASE)).toBe('/s/s-abc');
  });

  it('prefixes app routes with the base', () => {
    expect(withBase('/s/s-abc', BASE)).toBe('/momo-roam/s/s-abc');
    expect(withBase('/', BASE)).toBe('/momo-roam/');
  });
});
