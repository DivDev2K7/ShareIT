import type { Transfer, VaultInfo } from '@shareit/shared';
import { api } from './api.ts';
import { packFiles } from './archive.ts';
import { decrypt, decryptMeta, encrypt, encryptMeta, exportKey, generateKey } from './crypto.ts';
import { remember } from './localVault.ts';

export type SendProgress = {
  phase: 'packing' | 'encrypting' | 'uploading' | 'finishing';
  percent: number;
  loadedBytes?: number;
  totalBytes?: number;
};

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

function uploadBlobWithProgress(
  url: string,
  body: ArrayBuffer,
  onProgress: (percent: number, loaded: number, total: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;

    const onAbort = () => {
      if (!settled) {
        settled = true;
        xhr.abort();
        reject(new DOMException('Aborted', 'AbortError'));
      }
    };

    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    xhr.open('PUT', url);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.setRequestHeader('If-None-Match', '*');

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.round((ev.loaded / ev.total) * 100), ev.loaded, ev.total);
      }
    };

    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      signal.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      reject(new Error('Network error during upload'));
    };

    xhr.onabort = () => {
      signal.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      reject(new DOMException('Aborted', 'AbortError'));
    };

    xhr.send(body);
  });
}

export async function sendFiles(
  files: File[],
  options: { expirySeconds: number; maxDownloads: number; passkey?: string },
  onProgress: (p: SendProgress) => void,
  signal: AbortSignal,
  userId = 'guest',
): Promise<{ link: string; transfer: Transfer }> {
  throwIfAborted(signal);
  onProgress({ phase: 'packing', percent: 0 });
  const { data, meta } = await packFiles(files);
  onProgress({ phase: 'packing', percent: 100 });

  throwIfAborted(signal);
  onProgress({ phase: 'encrypting', percent: 0 });
  const key = await generateKey();
  const keyStr = await exportKey(key);
  const encryptedData = await encrypt(key, data);
  const encryptedMeta = await encryptMeta(key, meta);
  onProgress({ phase: 'encrypting', percent: 100 });

  throwIfAborted(signal);
  const created = await api<{ id: string; shareToken: string; uploadUrl: string }>(
    '/api/transfers',
    {
      method: 'POST',
      body: JSON.stringify({
        sizeBytes: encryptedData.byteLength,
        encryptedMeta,
        expirySeconds: options.expirySeconds,
        maxDownloads: options.maxDownloads,
        ...(options.passkey ? { passkey: options.passkey } : {}),
      }),
    },
  );

  try {
    onProgress({
      phase: 'uploading',
      percent: 0,
      loadedBytes: 0,
      totalBytes: encryptedData.byteLength,
    });
    await uploadBlobWithProgress(
      created.uploadUrl,
      encryptedData,
      (percent, loadedBytes, totalBytes) => {
        onProgress({ phase: 'uploading', percent, loadedBytes, totalBytes });
      },
      signal,
    );

    throwIfAborted(signal);
    onProgress({ phase: 'finishing', percent: 95 });
    const transfer = await api<Transfer>(`/api/transfers/${created.id}/complete`, {
      method: 'POST',
    });

    throwIfAborted(signal);
    remember(userId, transfer.id, { name: meta.name, key: keyStr });
    onProgress({ phase: 'finishing', percent: 100 });

    const link = `${window.location.origin}/vault/${created.shareToken}#${keyStr}`;
    return { link, transfer };
  } catch (err) {
    try {
      await api(`/api/transfers/${created.id}`, { method: 'DELETE' });
    } catch {
      // Best-effort cleanup so a failed or cancelled upload frees the slot
    }
    throw err;
  }
}

function downloadBlobWithProgress(
  url: string,
  onProgress: (percent: number) => void,
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';

    xhr.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response instanceof ArrayBuffer) {
        onProgress(100);
        resolve(xhr.response);
      } else {
        reject(new Error(`Download failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('Network error during download'));
    xhr.send();
  });
}

export async function receiveFile(
  shareToken: string,
  info: VaultInfo,
  key: CryptoKey,
  onProgress: (percent: number) => void,
): Promise<{ downloadsLeft: number }> {
  const meta = await decryptMeta(key, info.encryptedMeta);

  onProgress(0);
  const { url, downloadsLeft } = await api<{ url: string; downloadsLeft: number }>(
    `/api/vault/${shareToken}/download`,
    {
      method: 'POST',
      headers: { 'x-access-token': info.accessToken },
    },
  );

  const cipherBuffer = await downloadBlobWithProgress(url, onProgress);
  const plainBuffer = await decrypt(key, cipherBuffer);

  const blob = new Blob([plainBuffer], { type: meta.type || 'application/octet-stream' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = meta.name;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);

  return { downloadsLeft };
}
