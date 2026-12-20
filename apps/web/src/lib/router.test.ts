import { describe, expect, it } from 'vitest';
import { sanitizeReturnPath } from './router.ts';

describe('router', () => {
  it('accepts safe single-slash paths and rejects //evil.com and /\\evil.com', () => {
    expect(sanitizeReturnPath('/home')).toBe('/home');
    expect(sanitizeReturnPath('/history')).toBe('/history');
    expect(sanitizeReturnPath('/analytics?days=7')).toBe('/analytics?days=7');

    expect(sanitizeReturnPath('//evil.com')).toBe('/home');
    expect(sanitizeReturnPath('/\\evil.com')).toBe('/home');
    expect(sanitizeReturnPath('https://evil.com')).toBe('/home');
    expect(sanitizeReturnPath(null)).toBe('/home');
    expect(sanitizeReturnPath('')).toBe('/home');
  });
});
