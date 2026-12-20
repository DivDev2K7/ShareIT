import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetKey, recall, remember } from './localVault.ts';

describe('localVault', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('remembers, recalls, and forgets keys per userId', () => {
    remember('user-1', 't-1', { name: 'doc.pdf', key: 'secret-key' });
    expect(recall('user-1', 't-1')).toEqual({ name: 'doc.pdf', key: 'secret-key' });
    expect(recall('user-2', 't-1')).toBeNull();

    forgetKey('user-1', 't-1');
    expect(recall('user-1', 't-1')).toEqual({ name: 'doc.pdf' });
  });

  it('returns null and does not throw when localStorage contains broken JSON', () => {
    localStorage.setItem('shareit_vault:user-1', '{broken-json');
    expect(() => recall('user-1', 't-1')).not.toThrow();
    expect(recall('user-1', 't-1')).toBeNull();
  });

  it('does not throw when localStorage is full or blocked', () => {
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });

    try {
      expect(() => remember('guest', 't-1', { name: 'a.txt', key: 'k' })).not.toThrow();
      expect(() => recall('guest', 't-1')).not.toThrow();
      expect(recall('guest', 't-1')).toBeNull();
      expect(() => forgetKey('guest', 't-1')).not.toThrow();
    } finally {
      setSpy.mockRestore();
      getSpy.mockRestore();
    }
  });
});
