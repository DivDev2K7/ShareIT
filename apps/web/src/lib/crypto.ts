export type FileMeta = {
  name: string;
  size: number;
  type: string;
  fileCount: number;
};

const IV_BYTES = 12;
const KEY_BASE64URL_RE = /^[A-Za-z0-9_-]{43}$/;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function generateKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function exportKey(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', key);
  return toBase64Url(new Uint8Array(raw));
}

export async function importKey(text: string): Promise<CryptoKey> {
  if (!KEY_BASE64URL_RE.test(text)) {
    throw new Error('Invalid encryption key format.');
  }
  const bytes = fromBase64Url(text);
  if (bytes.byteLength !== 32) {
    throw new Error('Invalid encryption key length.');
  }
  return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encrypt(key: CryptoKey, data: ArrayBuffer): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  const out = new Uint8Array(IV_BYTES + encrypted.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(encrypted), IV_BYTES);
  return out.buffer;
}

export async function decrypt(key: CryptoKey, data: ArrayBuffer): Promise<ArrayBuffer> {
  if (data.byteLength < IV_BYTES + 16) {
    throw new Error('Ciphertext is too short.');
  }
  const view = new Uint8Array(data);
  const iv = view.subarray(0, IV_BYTES);
  const ciphertext = view.subarray(IV_BYTES);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
}

export async function encryptMeta(key: CryptoKey, meta: FileMeta): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(meta));
  const cipher = await encrypt(key, encoded.buffer);
  return toBase64Url(new Uint8Array(cipher));
}

export async function decryptMeta(key: CryptoKey, text: string): Promise<FileMeta> {
  const bytes = fromBase64Url(text);
  const plain = await decrypt(key, bytes.buffer as ArrayBuffer);
  return JSON.parse(new TextDecoder().decode(plain)) as FileMeta;
}
