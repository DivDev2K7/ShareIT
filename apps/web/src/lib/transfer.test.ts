import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendFiles } from './transfer.ts';

type MockXhrBehavior = 'ok' | 'fail' | 'abort-on-send';

function installMockNetwork(behavior: MockXhrBehavior) {
  const requests: { method: string; url: string; body?: string }[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : undefined;
    requests.push({ method, url, body });

    if (method === 'POST' && url === '/api/transfers') {
      return new Response(
        JSON.stringify({
          id: 't-123',
          shareToken: 'share-tok',
          uploadUrl: '/api/blobs/blob-1?sig=abc',
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    }

    if (method === 'POST' && url === '/api/transfers/t-123/complete') {
      return new Response(
        JSON.stringify({
          id: 't-123',
          shareToken: 'share-tok',
          encryptedMeta: 'meta',
          sizeBytes: 33,
          state: 'active',
          hasPasskey: false,
          maxDownloads: 3,
          downloadsLeft: 3,
          createdAt: new Date().toISOString(),
          expirySeconds: 3600,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (method === 'DELETE' && url === '/api/transfers/t-123') {
      return new Response(null, { status: 204 });
    }

    return new Response(null, { status: 404 });
  });

  class MockXHR {
    status = 0;
    upload = {
      onprogress: null as ((ev: ProgressEvent) => void) | null,
    };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    private method = '';
    private url = '';
    private aborted = false;

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader() {}

    abort() {
      this.aborted = true;
      this.onabort?.();
    }

    send(_body: unknown) {
      requests.push({ method: this.method, url: this.url });
      if (behavior === 'ok') {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 10, total: 10 } as ProgressEvent);
        this.status = 200;
        this.onload?.();
      } else if (behavior === 'fail') {
        this.status = 500;
        this.onload?.();
      } else if (behavior === 'abort-on-send') {
        // Leave open until abort() is called
        setTimeout(() => {
          if (!this.aborted) {
            this.status = 200;
            this.onload?.();
          }
        }, 500);
      }
    }
  }

  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('XMLHttpRequest', MockXHR);
  return { requests };
}

describe('sendFiles', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('runs phases in order and never sends the encryption key in any request', async () => {
    const { requests } = installMockNetwork('ok');
    const phases: string[] = [];
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
    const controller = new AbortController();

    const result = await sendFiles(
      [file],
      { expirySeconds: 3600, maxDownloads: 3 },
      (p) => {
        if (phases[phases.length - 1] !== p.phase) {
          phases.push(p.phase);
        }
      },
      controller.signal,
    );

    expect(phases).toEqual(['packing', 'encrypting', 'uploading', 'finishing']);
    const hashKey = result.link.split('#')[1]!;
    expect(hashKey).toHaveLength(43);

    for (const req of requests) {
      expect(req.url).not.toContain(hashKey);
      expect(req.body ?? '').not.toContain(hashKey);
    }
  });

  it('deletes the created transfer and does not call complete when PUT fails', async () => {
    const { requests } = installMockNetwork('fail');
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
    const controller = new AbortController();

    await expect(
      sendFiles([file], { expirySeconds: 3600, maxDownloads: 3 }, () => {}, controller.signal),
    ).rejects.toThrow();

    expect(requests.some((r) => r.url.endsWith('/complete'))).toBe(false);
    expect(requests.some((r) => r.method === 'DELETE' && r.url === '/api/transfers/t-123')).toBe(
      true,
    );
  });

  it('aborts the PUT and deletes the created transfer when cancelled', async () => {
    const { requests } = installMockNetwork('abort-on-send');
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
    const controller = new AbortController();

    const promise = sendFiles(
      [file],
      { expirySeconds: 3600, maxDownloads: 3 },
      (p) => {
        if (p.phase === 'uploading') {
          setTimeout(() => controller.abort(), 5);
        }
      },
      controller.signal,
    );

    await expect(promise).rejects.toThrow();

    expect(requests.some((r) => r.url.endsWith('/complete'))).toBe(false);
    expect(requests.some((r) => r.method === 'DELETE' && r.url === '/api/transfers/t-123')).toBe(
      true,
    );
  });
});
