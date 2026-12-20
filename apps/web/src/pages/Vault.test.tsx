import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encrypt, encryptMeta, exportKey, generateKey } from '../lib/crypto.ts';
import { Vault } from './Vault.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 15));
  });
}

function renderVault(token = 'tok-1') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  act(() => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/vault/${token}`]}>
          <Routes>
            <Route path="/vault/:token" element={<Vault />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });

  return { container, root };
}

describe('Vault page', () => {
  let activeRoot: Root | null = null;
  let activeContainer: HTMLElement | null = null;

  beforeEach(() => {
    window.location.hash = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    if (activeRoot) {
      act(() => activeRoot!.unmount());
      activeRoot = null;
    }
    if (activeContainer) {
      activeContainer.remove();
      activeContainer = null;
    }
    vi.unstubAllGlobals();
  });

  it('shows incomplete link message with no key or broken key and makes no unlock/download request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    for (const hash of ['', '#invalid-key']) {
      window.location.hash = hash;
      const { container, root } = renderVault();
      activeRoot = root;
      activeContainer = container;
      await flush();

      expect(container.textContent).toContain(
        'This link is incomplete. Ask the sender for the full link.',
      );
      expect(fetchSpy).not.toHaveBeenCalled();

      act(() => root.unmount());
      container.remove();
      activeRoot = null;
      activeContainer = null;
    }
  });

  it('shows only the passkey form for a passkey vault without name or size', async () => {
    const key = await generateKey();
    window.location.hash = `#${await exportKey(key)}`;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).endsWith('/api/vault/tok-pk')) {
          return new Response(JSON.stringify({ requiresPasskey: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const { container, root } = renderVault('tok-pk');
    activeRoot = root;
    activeContainer = container;
    await flush();

    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.textContent).not.toContain('MB');
    expect(container.textContent).not.toContain('KB');
  });

  it('shows "This file is no longer available." on 404', async () => {
    const key = await generateKey();
    window.location.hash = `#${await exportKey(key)}`;

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { code: 'not_found', message: 'Transfer not found.' } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    const { container, root } = renderVault('tok-404');
    activeRoot = root;
    activeContainer = container;
    await flush();

    expect(container.textContent).toContain('This file is no longer available.');
  });

  it('disables download button when metadata decryption fails', async () => {
    const key = await generateKey();
    window.location.hash = `#${await exportKey(key)}`;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.endsWith('/api/vault/tok-badmeta')) {
          return new Response(JSON.stringify({ requiresPasskey: false }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (s.endsWith('/api/vault/tok-badmeta/unlock')) {
          return new Response(
            JSON.stringify({
              accessToken: 'acc-1',
              transferId: 't-1',
              encryptedMeta: 'corrupted-meta',
              sizeBytes: 100,
              downloadsLeft: 2,
              expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    const { container, root } = renderVault('tok-badmeta');
    activeRoot = root;
    activeContainer = container;
    await flush();

    const dlBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Download'),
    )!;
    expect(dlBtn.disabled).toBe(true);
  });

  it('formats 3-day custom limit as days and hours, and switches to unavailable when countdown reaches zero', async () => {
    vi.useFakeTimers();
    const base = new Date('2026-06-01T12:00:00Z');
    vi.setSystemTime(base);

    const key = await generateKey();
    window.location.hash = `#${await exportKey(key)}`;
    const encryptedMeta = await encryptMeta(key, {
      name: 'report.pdf',
      size: 1024,
      type: 'application/pdf',
      fileCount: 1,
    });

    const threeDaysTwoHoursMs = (3 * 24 + 2) * 3600 * 1000;
    const expiresAt = new Date(base.getTime() + threeDaysTwoHoursMs).toISOString();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.endsWith('/api/vault/tok-3d')) {
          return new Response(JSON.stringify({ requiresPasskey: false }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (s.endsWith('/api/vault/tok-3d/unlock')) {
          return new Response(
            JSON.stringify({
              accessToken: 'acc-1',
              transferId: 't-1',
              encryptedMeta,
              sizeBytes: 1024,
              downloadsLeft: 5,
              expiresAt,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    const { container, root } = renderVault('tok-3d');
    activeRoot = root;
    activeContainer = container;

    // Web Crypto runs in real time, so fake timers alone cannot wait for it.
    await vi.waitFor(
      async () => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(container.textContent).toContain('report.pdf');
      },
      { timeout: 3000, interval: 5 },
    );
    expect(container.textContent).toMatch(/3\s*days,\s*2\s*hours/i);
    expect(container.textContent).toContain('This uses 1 of 5 remaining downloads.');

    // Advance past expiry
    await act(async () => {
      await vi.advanceTimersByTimeAsync(threeDaysTwoHoursMs + 2000);
    });

    expect(container.textContent).toContain('This file is no longer available.');
  });

  it('recovers when full #key is pasted in the same tab (hashchange)', async () => {
    const key = await generateKey();
    const keyStr = await exportKey(key);
    const encryptedMeta = await encryptMeta(key, {
      name: 'pasted.txt',
      size: 50,
      type: 'text/plain',
      fileCount: 1,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.endsWith('/api/vault/tok-hash')) {
          return new Response(JSON.stringify({ requiresPasskey: false }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (s.endsWith('/api/vault/tok-hash/unlock')) {
          return new Response(
            JSON.stringify({
              accessToken: 'acc-hash',
              transferId: 't-hash',
              encryptedMeta,
              sizeBytes: 50,
              downloadsLeft: 2,
              expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    window.location.hash = '';
    const { container, root } = renderVault('tok-hash');
    activeRoot = root;
    activeContainer = container;
    await flush();

    expect(container.textContent).toContain(
      'This link is incomplete. Ask the sender for the full link.',
    );

    window.location.hash = `#${keyStr}`;
    act(() => {
      window.dispatchEvent(new Event('hashchange'));
    });
    await flush();

    expect(container.textContent).toContain('pasted.txt');
  });

  it('shows server message with Try again for 429 and 500, and connection message when offline', async () => {
    const key = await generateKey();
    window.location.hash = `#${await exportKey(key)}`;

    // 429
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { code: 'rate_limited', message: 'Too many requests.' } }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    let rendered = renderVault('tok-429');
    activeRoot = rendered.root;
    activeContainer = rendered.container;
    await flush();
    expect(rendered.container.textContent).toContain('Too many requests.');
    expect(rendered.container.textContent).toContain('Try again');
    act(() => rendered.root.unmount());
    rendered.container.remove();

    // 500
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { code: 'internal_error', message: 'Something went wrong.' } }),
          { status: 500, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    rendered = renderVault('tok-500');
    activeRoot = rendered.root;
    activeContainer = rendered.container;
    await flush();
    expect(rendered.container.textContent).toContain('Something went wrong.');
    expect(rendered.container.textContent).toContain('Try again');
    act(() => rendered.root.unmount());
    rendered.container.remove();

    // Network failure
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));
    rendered = renderVault('tok-offline');
    activeRoot = rendered.root;
    activeContainer = rendered.container;
    await flush();
    expect(rendered.container.textContent).toContain(
      'Could not reach ShareIt. Check your connection.',
    );
    expect(rendered.container.textContent).toContain('Try again');
  });

  it('shows "No downloads left." after the last download', async () => {
    const key = await generateKey();
    window.location.hash = `#${await exportKey(key)}`;
    const encryptedMeta = await encryptMeta(key, {
      name: 'last.txt',
      size: 4,
      type: 'text/plain',
      fileCount: 1,
    });
    const cipherBytes = await encrypt(key, new TextEncoder().encode('test').buffer);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.endsWith('/api/vault/tok-last')) {
          return new Response(JSON.stringify({ requiresPasskey: false }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (s.endsWith('/api/vault/tok-last/unlock')) {
          return new Response(
            JSON.stringify({
              accessToken: 'acc-last',
              transferId: 't-last',
              encryptedMeta,
              sizeBytes: cipherBytes.byteLength,
              downloadsLeft: 1,
              expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (s.endsWith('/api/vault/tok-last/download')) {
          return new Response(
            JSON.stringify({ url: '/api/blobs/blob-last', downloadsLeft: 0 }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    class MockDownloadXHR {
      status = 200;
      response: ArrayBuffer | null = cipherBytes;
      responseType = '';
      onprogress: ((ev: ProgressEvent) => void) | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      open() {}
      send() {
        this.onload?.();
      }
    }
    vi.stubGlobal('XMLHttpRequest', MockDownloadXHR);
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:mock',
      revokeObjectURL: () => {},
    });

    const { container, root } = renderVault('tok-last');
    activeRoot = root;
    activeContainer = container;
    await flush();

    const dlBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Download'),
    )!;
    await act(async () => {
      dlBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.textContent).toContain('No downloads left.');
    expect(container.textContent).not.toContain('This uses 1 of 0 remaining downloads.');
  });
});
