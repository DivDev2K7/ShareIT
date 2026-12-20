import { describe, expect, it } from 'vitest';
import { formatBytes, formatDate, formatTimeLeft } from './format.ts';

describe('format', () => {
  it('formats 0 bytes and 100 MB', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(100 * 1024 * 1024)).toBe('100 MB');
  });

  it('formats 59 seconds left, 3 days left, and a time already past', () => {
    const now = new Date('2026-06-01T12:00:00Z').getTime();

    const in59s = new Date(now + 59 * 1000).toISOString();
    expect(formatTimeLeft(in59s, now)).toMatch(/59\s*second/i);

    const in3d2h = new Date(now + (3 * 24 + 2) * 3600 * 1000).toISOString();
    const threeDaysText = formatTimeLeft(in3d2h, now);
    expect(threeDaysText).toMatch(/3\s*day/i);
    expect(threeDaysText).toMatch(/2\s*hour/i);

    const past = new Date(now - 5000).toISOString();
    expect(formatTimeLeft(past, now)).toBe('Expired');
  });

  it('formats ISO dates in English', () => {
    const formatted = formatDate('2026-06-01T12:00:00Z');
    expect(formatted).toContain('2026');
  });
});
