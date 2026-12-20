import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadCard } from './UploadCard.tsx';
import { PendingUploadProvider } from '../lib/pendingUpload.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderCard(
  options: {
    loggedIn?: boolean;
    onStart?: (
      files: File[],
      opts: { expirySeconds: number; maxDownloads: number; passkey?: string },
    ) => void;
  } = {},
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(
    ['auth', 'me'],
    options.loggedIn ? { id: 'u-1', email: 'u@example.com' } : null,
  );

  act(() => {
    root.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <PendingUploadProvider>
            <UploadCard onTransferStarted={options.onStart} />
          </PendingUploadProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });

  return { container, root, qc };
}

function setInputFiles(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('UploadCard', () => {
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

  it('validates custom time and download inputs and sends 5400 for 90 minutes', async () => {
    const onStart = vi.fn();
    const { container, root } = renderCard({ loggedIn: true, onStart });
    activeRoot = root;
    activeContainer = container;

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    act(() => {
      setInputFiles(fileInput, [new File(['abc'], 'a.txt')]);
    });

    // Open Options
    const optionsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Options'),
    )!;
    act(() => optionsBtn.click());

    // Select Custom expiry
    const customBtns = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Custom',
    );
    act(() => customBtns[0]!.click());

    const expiryNum = container.querySelector('#custom-expiry-value') as HTMLInputElement;
    const expiryUnit = container.querySelector('#custom-expiry-unit') as HTMLSelectElement;
    const transferBtn = () =>
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Transfer'),
      )!;

    // 8 days -> invalid
    act(() => {
      expiryUnit.value = 'days';
      expiryUnit.dispatchEvent(new Event('change', { bubbles: true }));
      setInputValue(expiryNum, '8');
    });
    expect(transferBtn().disabled).toBe(true);
    expect(container.textContent).toMatch(/1 minute.*7 days/i);

    // 90 minutes -> valid (5400)
    act(() => {
      expiryUnit.value = 'minutes';
      expiryUnit.dispatchEvent(new Event('change', { bubbles: true }));
      setInputValue(expiryNum, '90');
    });
    expect(transferBtn().disabled).toBe(false);

    // Custom downloads: 0, 101, empty, 1.5 -> invalid
    act(() => customBtns[1]!.click());
    const dlNum = container.querySelector('#custom-downloads-value') as HTMLInputElement;
    for (const bad of ['0', '101', '', '1.5']) {
      act(() => setInputValue(dlNum, bad));
      expect(transferBtn().disabled).toBe(true);
      expect(container.textContent).toMatch(/1.*100/);
    }

    // Valid downloads: 3
    act(() => setInputValue(dlNum, '3'));
    expect(transferBtn().disabled).toBe(false);

    act(() => transferBtn().click());
    expect(onStart).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ expirySeconds: 5400, maxDownloads: 3 }),
    );
  });

  it('logged-out visitor adds files, presses Transfer to log in inside the card, and continues upload', async () => {
    const onStart = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ id: 'u-1', email: 'visitor@example.com' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    const { container, root } = renderCard({ loggedIn: false, onStart });
    activeRoot = root;
    activeContainer = container;

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    act(() => {
      setInputFiles(fileInput, [new File(['abc'], 'keep-me.txt')]);
    });

    const transferBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Transfer'),
    )!;
    act(() => transferBtn.click());

    // Card turns into login/signup form
    const emailInput = container.querySelector('input[type="email"]') as HTMLInputElement;
    const pwInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    expect(emailInput).not.toBeNull();

    act(() => {
      setInputValue(emailInput, 'visitor@example.com');
      setInputValue(pwInput, 'correct-horse-battery');
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0]![0][0].name).toBe('keep-me.txt');
  });
});
