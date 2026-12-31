import { describe, expect, it } from 'vitest';
import {
  deriveUiSessionId,
  normalizeShimUrl,
  parseHistoryTime,
  shortModelName,
} from './shim';

describe('shim helpers', () => {
  it('normalizes shim URLs and keeps a base path', () => {
    expect(normalizeShimUrl('127.0.0.1:32124')).toBe('http://127.0.0.1:32124');
    expect(normalizeShimUrl('http://127.0.0.1:32124/')).toBe('http://127.0.0.1:32124');
    expect(normalizeShimUrl('https://shim.example.test/base')).toBe('https://shim.example.test/base');
    expect(normalizeShimUrl('https://shim.example.test/base/')).toBe('https://shim.example.test/base');
    expect(normalizeShimUrl('https://shim.example.test/base?x=1')).toBe('https://shim.example.test/base');
    expect(normalizeShimUrl('')).toBeNull();
    expect(normalizeShimUrl('ftp://example.test')).toBeNull();
  });

  it('derives the web session id from the harness session key', () => {
    expect(deriveUiSessionId('agent:main:web:direct:s-2f32b3ed')).toBe('s-2f32b3ed');
    expect(deriveUiSessionId('web:default:direct:s-1')).toBe('web:default:direct:s-1');
  });

  it('parses momo timestamps and falls back when malformed', () => {
    expect(parseHistoryTime('2026-12-31 04:43:31', 0)).toBe(Date.parse('2026-12-31T04:43:31'));
    expect(parseHistoryTime('2026-12-31T04:43:31Z', 0)).toBe(Date.parse('2026-12-31T04:43:31Z'));
    expect(parseHistoryTime('not-a-date', 1234)).toBe(1234);
    expect(parseHistoryTime(null, 1234)).toBe(1234);
  });

  it('shortens a provider-qualified model name for the title bar', () => {
    expect(shortModelName('custom:http://127.0.0.1:8686/v1/upstage/solar-mini-4-5:free')).toBe(
      'solar-mini-4-5:free',
    );
    expect(shortModelName('gpt-4o')).toBe('gpt-4o');
  });
});
