import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { AlertCircle, Check, Download, FileIcon, Lock } from 'lucide-react';
import type { VaultInfo } from '@shareit/shared';
import { api, ApiError } from '../lib/api.ts';
import { decryptMeta, importKey, type FileMeta } from '../lib/crypto.ts';
import { formatBytes, formatTimeLeft } from '../lib/format.ts';
import { receiveFile } from '../lib/transfer.ts';
import { Button } from '../components/Button.tsx';
import { Card } from '../components/Card.tsx';
import { Input } from '../components/Input.tsx';
import { ProgressRing } from '../components/ProgressRing.tsx';

type VaultView =
  | { kind: 'loading' }
  | { kind: 'incomplete' }
  | { kind: 'unavailable' }
  | { kind: 'error'; message: string }
  | { kind: 'passkey' }
  | { kind: 'ready'; info: VaultInfo; meta: FileMeta | null; metaError: boolean };

export function Vault() {
  const { token = '' } = useParams();
  const attemptRef = useRef(0);

  const [view, setView] = useState<VaultView>({ kind: 'loading' });
  const [cryptoKey, setCryptoKey] = useState<CryptoKey | null>(null);
  const [passkey, setPasskey] = useState('');
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);

  const [downloading, setDownloading] = useState(false);
  const [dlPercent, setDlPercent] = useState(0);
  const [dlError, setDlError] = useState<string | null>(null);
  const [dlDone, setDlDone] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const unlockVault = useCallback(
    async (attemptId: number, key: CryptoKey, pk?: string) => {
      const info = await api<VaultInfo>(`/api/vault/${token}/unlock`, {
        method: 'POST',
        body: JSON.stringify(pk ? { passkey: pk } : {}),
      });
      if (attemptRef.current !== attemptId) return;

      let meta: FileMeta | null = null;
      let metaError = false;
      try {
        meta = await decryptMeta(key, info.encryptedMeta);
      } catch {
        metaError = true;
      }
      if (attemptRef.current !== attemptId) return;

      setView({ kind: 'ready', info, meta, metaError });
    },
    [token],
  );

  const startLoad = useCallback(async () => {
    const attemptId = ++attemptRef.current;
    setView({ kind: 'loading' });
    setCryptoKey(null);
    setPasskey('');
    setPasskeyError(null);
    setUnlocking(false);
    setDownloading(false);
    setDlPercent(0);
    setDlError(null);
    setDlDone(false);

    const hashText = window.location.hash.startsWith('#')
      ? window.location.hash.slice(1)
      : window.location.hash;

    let key: CryptoKey;
    try {
      key = await importKey(hashText);
    } catch {
      if (attemptRef.current === attemptId) {
        setView({ kind: 'incomplete' });
      }
      return;
    }
    if (attemptRef.current !== attemptId) return;
    setCryptoKey(key);

    try {
      const status = await api<{ requiresPasskey: boolean }>(`/api/vault/${token}`);
      if (attemptRef.current !== attemptId) return;

      if (status.requiresPasskey) {
        setView({ kind: 'passkey' });
      } else {
        await unlockVault(attemptId, key);
      }
    } catch (err) {
      if (attemptRef.current !== attemptId) return;
      if (err instanceof ApiError) {
        if (err.status === 404) {
          setView({ kind: 'unavailable' });
        } else {
          setView({ kind: 'error', message: err.message });
        }
      } else {
        setView({
          kind: 'error',
          message: 'Could not reach ShareIt. Check your connection.',
        });
      }
    }
  }, [token, unlockVault]);

  useEffect(() => {
    void startLoad();
    const onHashChange = () => {
      void startLoad();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => {
      attemptRef.current++;
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [startLoad]);

  useEffect(() => {
    if (view.kind !== 'ready') return;
    const expiresMs = new Date(view.info.expiresAt).getTime();
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (expiresMs <= current) {
        setView({ kind: 'unavailable' });
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [view]);

  async function handlePasskeySubmit(e: FormEvent) {
    e.preventDefault();
    if (!cryptoKey) return;
    const attemptId = attemptRef.current;
    setPasskeyError(null);
    setUnlocking(true);
    try {
      await unlockVault(attemptId, cryptoKey, passkey);
    } catch (err) {
      if (attemptRef.current !== attemptId) return;
      if (err instanceof ApiError) {
        if (err.status === 404) {
          setView({ kind: 'unavailable' });
        } else {
          setPasskeyError(err.message);
        }
      } else {
        setPasskeyError('Could not reach ShareIt. Check your connection.');
      }
    } finally {
      if (attemptRef.current === attemptId) {
        setUnlocking(false);
      }
    }
  }

  async function handleDownload() {
    if (view.kind !== 'ready' || !cryptoKey || downloading || view.metaError) return;
    const attemptId = attemptRef.current;
    setDlError(null);
    setDlDone(false);
    setDownloading(true);
    setDlPercent(0);
    try {
      const { downloadsLeft } = await receiveFile(token, view.info, cryptoKey, (pct) => {
        if (attemptRef.current === attemptId) {
          setDlPercent(pct);
        }
      });
      if (attemptRef.current !== attemptId) return;
      setDlDone(true);
      setView((prev) =>
        prev.kind === 'ready'
          ? { ...prev, info: { ...prev.info, downloadsLeft } }
          : prev,
      );
    } catch (err) {
      if (attemptRef.current !== attemptId) return;
      if (err instanceof ApiError) {
        if (err.status === 404) {
          setView({ kind: 'unavailable' });
        } else {
          setDlError(err.message);
        }
      } else {
        setDlError('Could not reach ShareIt. Check your connection.');
      }
    } finally {
      if (attemptRef.current === attemptId) {
        setDownloading(false);
      }
    }
  }

  return (
    <main className="mx-auto flex min-h-[calc(100vh-5.5rem)] w-full max-w-6xl items-center px-4 py-8 sm:px-8">
      <Card>
        {view.kind === 'loading' && (
          <p className="py-6 text-center text-sm text-slate-600">Checking transfer…</p>
        )}

        {view.kind === 'incomplete' && (
          <div className="space-y-3 py-4 text-center">
            <AlertCircle className="mx-auto h-10 w-10 text-amber-600" aria-hidden="true" />
            <h1 className="text-lg font-bold text-slate-900">Incomplete link</h1>
            <p className="text-sm text-slate-600">
              This link is incomplete. Ask the sender for the full link.
            </p>
          </div>
        )}

        {view.kind === 'unavailable' && (
          <div className="space-y-3 py-4 text-center">
            <AlertCircle className="mx-auto h-10 w-10 text-slate-500" aria-hidden="true" />
            <h1 className="text-lg font-bold text-slate-900">Unavailable</h1>
            <p className="text-sm text-slate-600">This file is no longer available.</p>
          </div>
        )}

        {view.kind === 'error' && (
          <div className="space-y-4 py-4 text-center">
            <AlertCircle className="mx-auto h-10 w-10 text-red-600" aria-hidden="true" />
            <h1 className="text-lg font-bold text-slate-900">Something went wrong</h1>
            <p role="alert" className="text-sm text-slate-600">
              {view.message}
            </p>
            <Button type="button" onClick={() => void startLoad()}>
              Try again
            </Button>
          </div>
        )}

        {view.kind === 'passkey' && (
          <form onSubmit={handlePasskeySubmit} className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-slate-100 text-accent">
                <Lock className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-slate-900">Passkey required</h1>
                <p className="text-xs text-slate-600">Enter the passkey to unlock this transfer.</p>
              </div>
            </div>

            <Input
              id="vault-passkey"
              label="Passkey"
              type="password"
              required
              value={passkey}
              onChange={(e) => setPasskey(e.target.value)}
            />

            {passkeyError && (
              <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {passkeyError}
              </p>
            )}

            <Button type="submit" disabled={unlocking}>
              {unlocking ? 'Unlocking…' : 'Unlock'}
            </Button>
          </form>
        )}

        {view.kind === 'ready' && (
          <div className="space-y-5">
            {downloading ? (
              <div className="space-y-3 py-2 text-center">
                <ProgressRing percent={dlPercent} />
                <p className="text-sm font-semibold text-slate-900">Downloading & decrypting…</p>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-accent">
                    <FileIcon className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h1 className="truncate text-base font-bold text-slate-900">
                      {view.meta ? view.meta.name : 'Encrypted file'}
                    </h1>
                    <p className="text-xs text-slate-600">
                      {formatBytes(view.meta ? view.meta.size : view.info.sizeBytes)} ·{' '}
                      {formatTimeLeft(view.info.expiresAt, nowMs)} left
                    </p>
                  </div>
                </div>

                {view.metaError && (
                  <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    Could not decrypt file details. Check that your link is complete.
                  </p>
                )}

                {dlError && (
                  <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    {dlError}
                  </p>
                )}

                {dlDone && (
                  <p className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                    <Check className="h-4 w-4" aria-hidden="true" />
                    <span>Download started.</span>
                  </p>
                )}

                <p className="text-center text-xs text-slate-600">
                  {view.info.downloadsLeft > 0
                    ? `This uses 1 of ${view.info.downloadsLeft} remaining downloads.`
                    : 'No downloads left.'}
                </p>

                <Button
                  type="button"
                  disabled={downloading || view.metaError || view.info.downloadsLeft <= 0}
                  onClick={handleDownload}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Download</span>
                </Button>
              </>
            )}
          </div>
        )}
      </Card>
    </main>
  );
}
