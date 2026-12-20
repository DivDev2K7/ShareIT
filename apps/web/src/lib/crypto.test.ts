import { describe, expect, it } from 'vitest';
import {
  decrypt,
  decryptMeta,
  encrypt,
  encryptMeta,
  exportKey,
  generateKey,
  importKey,
} from './crypto.ts';

describe('crypto', () => {
  it('generates, exports (43-char base64url), and imports keys, throwing on bad input', async () => {
    const key = await generateKey();
    const exported = await exportKey(key);
    expect(exported).toHaveLength(43);
    expect(exported).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const imported = await importKey(exported);
    expect(imported.type).toBe('secret');

    await expect(importKey('')).rejects.toThrow();
    await expect(importKey('too-short')).rejects.toThrow();
    await expect(importKey('!'.repeat(43))).rejects.toThrow();
  });

  it('encrypts and decrypts bytes including empty input, adding 28 bytes of overhead', async () => {
    const key = await generateKey();

    for (const input of [new Uint8Array(0), new TextEncoder().encode('hello shareit')]) {
      const cipher = await encrypt(key, input.buffer);
      expect(cipher.byteLength).toBe(input.byteLength + 28);

      const plain = await decrypt(key, cipher);
      expect(Array.from(new Uint8Array(plain))).toEqual(Array.from(input));
    }
  });

  it('throws when a single byte of ciphertext is flipped', async () => {
    const key = await generateKey();
    const input = new TextEncoder().encode('tamper check');
    const cipher = new Uint8Array(await encrypt(key, input.buffer));
    cipher[cipher.length - 1] = cipher[cipher.length - 1]! ^ 0xff;

    await expect(decrypt(key, cipher.buffer)).rejects.toThrow();
  });

  it('produces different ciphertexts for two encryptions of the same data', async () => {
    const key = await generateKey();
    const input = new TextEncoder().encode('same data');
    const c1 = new Uint8Array(await encrypt(key, input.buffer));
    const c2 = new Uint8Array(await encrypt(key, input.buffer));
    expect(c1).not.toEqual(c2);
  });

  it('preserves emoji in encrypted metadata', async () => {
    const key = await generateKey();
    const meta = { name: 'vacation-🎉🚀.png', size: 1234, type: 'image/png', fileCount: 1 };
    const encrypted = await encryptMeta(key, meta);
    const decrypted = await decryptMeta(key, encrypted);
    expect(decrypted).toEqual(meta);
  });
});
