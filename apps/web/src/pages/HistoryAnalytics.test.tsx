import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { History } from './History.tsx';
import { Analytics } from './Analytics.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

describe('History and Analytics pages', () => {
  let activeRoot: Root | null = null;
  let activeContainer: HTMLElement | null = null;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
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

  it('shows "Encrypted file" for an unknown transfer id on History', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).startsWith('/api/transfers')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'unknown-transfer-id',
                  shareToken: 'tok',
                  encryptedMeta: 'meta',
                  sizeBytes: 2048,
                  state: 'expired',
                  hasPasskey: false,
                  maxDownloads: 3,
                  downloadsLeft: 2,
                  createdAt: '2026-06-01T12:00:00Z',
                  expirySeconds: 3600,
                  expiresAt: '2026-06-01T13:00:00Z',
                },
              ],
              nextCursor: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeRoot = root;
    activeContainer = container;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['auth', 'me'], { id: 'u-1', email: 'u@example.com' });

    act(() => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <History />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(container.textContent).toContain('Encrypted file');
  });

  it('renders an all-zero week on Analytics without NaN', async () => {
    const emptyWeek = Array.from({ length: 7 }, (_, i) => ({
      date: `2026-06-0${i + 1}`,
      uploads: 0,
      downloads: 0,
    }));

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            totals: {
              uploads: 0,
              bytesUploaded: 0,
              downloadsReceived: 0,
              activeTransfers: 0,
            },
            daily: emptyWeek,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeRoot = root;
    activeContainer = container;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['auth', 'me'], { id: 'u-1', email: 'u@example.com' });

    act(() => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <Analytics />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(container.innerHTML).not.toContain('NaN');
    expect(container.querySelectorAll('svg rect').length).toBeGreaterThanOrEqual(14);
  });
});
