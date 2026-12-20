import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, ChevronDown, Copy, Plus, SlidersHorizontal, X } from 'lucide-react';
import {
  DOWNLOADS_MAX,
  DOWNLOADS_MIN,
  EXPIRY_MAX,
  EXPIRY_MIN,
  MAX_FILE_BYTES,
  type Transfer,
  type User,
} from '@shareit/shared';
import { api, ApiError } from '../lib/api.ts';
import { useUser } from '../lib/auth.tsx';
import { formatBytes } from '../lib/format.ts';
import { usePendingUpload } from '../lib/pendingUpload.tsx';
import { sendFiles, type SendProgress } from '../lib/transfer.ts';
import { Button } from './Button.tsx';
import { Card } from './Card.tsx';
import { Input } from './Input.tsx';
import { ProgressRing } from './ProgressRing.tsx';

type ExpiryUnit = 'minutes' | 'hours' | 'days';
type CardStep = 'form' | 'auth' | 'uploading' | 'done';

const EXPIRY_LABELS: Record<number, string> = {
  600: '10 minutes',
  3600: '1 hour',
  86400: '24 hours',
};

const UNIT_MULTIPLIER: Record<ExpiryUnit, number> = {
  minutes: 60,
  hours: 3600,
  days: 86400,
};

function describeExpiry(seconds: number): string {
  if (EXPIRY_LABELS[seconds]) return EXPIRY_LABELS[seconds]!;
  if (seconds % 86400 === 0) {
    const d = seconds / 86400;
    return `${d} day${d === 1 ? '' : 's'}`;
  }
  if (seconds % 3600 === 0) {
    const h = seconds / 3600;
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  const m = Math.round(seconds / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

export function UploadCard({
  onTransferStarted,
  onComplete,
}: {
  onTransferStarted?: (
    files: File[],
    options: { expirySeconds: number; maxDownloads: number; passkey?: string },
  ) => void;
  onComplete?: () => void;
}) {
  const { user, setUser } = useUser();
  const { files, setFiles, clearFiles } = usePendingUpload();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [step, setStep] = useState<CardStep>('form');
  const [showOptions, setShowOptions] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const [expiryMode, setExpiryMode] = useState<'preset' | 'custom'>('preset');
  const [expiryPreset, setExpiryPreset] = useState(86400);
  const [customExpiryRaw, setCustomExpiryRaw] = useState('60');
  const [customExpiryUnit, setCustomExpiryUnit] = useState<ExpiryUnit>('minutes');

  const [downloadsMode, setDownloadsMode] = useState<'preset' | 'custom'>('preset');
  const [downloadsPreset, setDownloadsPreset] = useState(10);
  const [customDownloadsRaw, setCustomDownloadsRaw] = useState('5');

  const [passkey, setPasskey] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [progress, setProgress] = useState<SendProgress>({ phase: 'packing', percent: 0 });
  const [doneResult, setDoneResult] = useState<{ link: string; transfer: Transfer } | null>(null);
  const [copied, setCopied] = useState(false);

  // Inline auth state when logged out
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Page-wide drag and drop
  useEffect(() => {
    let depth = 0;
    const onDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        depth++;
        setIsDragging(true);
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
      }
    };
    const onDragLeave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setIsDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setIsDragging(false);
      const dropped = Array.from(e.dataTransfer?.files ?? []);
      if (dropped.length > 0 && step === 'form') {
        setFiles([...files, ...dropped]);
        setError(null);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [files, setFiles, step]);

  // Compute & validate options
  let expirySeconds: number | null = expiryPreset;
  let expiryError: string | null = null;
  if (expiryMode === 'custom') {
    const val = Number(customExpiryRaw);
    const computed = val * UNIT_MULTIPLIER[customExpiryUnit];
    if (
      customExpiryRaw.trim() === '' ||
      !Number.isFinite(val) ||
      !Number.isInteger(computed) ||
      computed < EXPIRY_MIN ||
      computed > EXPIRY_MAX
    ) {
      expirySeconds = null;
      expiryError = 'Choose between 1 minute and 7 days.';
    } else {
      expirySeconds = computed;
    }
  }

  let maxDownloads: number | null = downloadsPreset;
  let downloadsError: string | null = null;
  if (downloadsMode === 'custom') {
    const val = Number(customDownloadsRaw);
    if (
      customDownloadsRaw.trim() === '' ||
      !Number.isFinite(val) ||
      !Number.isInteger(val) ||
      val < DOWNLOADS_MIN ||
      val > DOWNLOADS_MAX
    ) {
      maxDownloads = null;
      downloadsError = 'Choose a whole number from 1 to 100.';
    } else {
      maxDownloads = val;
    }
  }

  const totalSize = files.reduce((sum, f) => sum + f.size, 0);
  const sizeError = totalSize > MAX_FILE_BYTES ? 'Total size must be 100 MB or less.' : null;
  const passkeyError = passkey.length > 128 ? 'Passkey must be 128 characters or less.' : null;

  const canTransfer =
    files.length > 0 &&
    expirySeconds !== null &&
    maxDownloads !== null &&
    !sizeError &&
    !passkeyError;

  const summaryText = `${expirySeconds ? describeExpiry(expirySeconds) : 'Custom time'} · ${
    maxDownloads ? `${maxDownloads} download${maxDownloads === 1 ? '' : 's'}` : 'Custom limit'
  }${passkey ? ' · Passkey' : ''}`;

  async function startUpload(activeUserId: string) {
    if (expirySeconds === null || maxDownloads === null || files.length === 0) return;

    const opts = {
      expirySeconds,
      maxDownloads,
      ...(passkey ? { passkey } : {}),
    };
    onTransferStarted?.(files, opts);

    setError(null);
    setStep('uploading');
    setProgress({ phase: 'packing', percent: 0, loadedBytes: 0, totalBytes: totalSize });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await sendFiles(
        files,
        opts,
        (p) => setProgress(p),
        controller.signal,
        activeUserId,
      );
      setDoneResult(res);
      setStep('done');
      clearFiles();
      onComplete?.();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setError('Upload cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Upload failed.');
      }
      setStep('form');
    } finally {
      abortRef.current = null;
    }
  }

  function handleTransferClick() {
    if (!canTransfer) return;
    if (!user) {
      setStep('auth');
      return;
    }
    void startUpload(user.id);
  }

  async function handleInlineAuth(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    if (authMode === 'signup' && (authPassword.length < 10 || authPassword.length > 128)) {
      setAuthError('Password must be between 10 and 128 characters.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
      const loggedIn = await api<User>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ email: authEmail, password: authPassword }),
      });
      await setUser(loggedIn);
      await startUpload(loggedIn.id);
    } catch (err) {
      setAuthError(err instanceof ApiError ? err.message : 'Authentication failed.');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleCopy() {
    if (!doneResult) return;
    try {
      await navigator.clipboard.writeText(doneResult.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard errors in headless environments
    }
  }

  function handleReset() {
    setDoneResult(null);
    setPasskey('');
    setError(null);
    clearFiles();
    setStep('form');
  }

  const phaseLabel: Record<SendProgress['phase'], string> = {
    packing: 'Preparing files…',
    encrypting: 'Encrypting in your browser…',
    uploading: 'Uploading…',
    finishing: 'Finishing…',
  };

  return (
    <>
      {isDragging && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 text-white backdrop-blur-sm">
          <div className="rounded-3xl border-2 border-dashed border-white/70 px-10 py-8 text-center">
            <p className="text-2xl font-bold">Drop files here</p>
            <p className="mt-1 text-sm text-slate-200">Up to 100 MB</p>
          </div>
        </div>
      )}

      <Card>
        {step === 'form' && (
          <div className="space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="sr-only"
              aria-label="Choose files"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                if (picked.length > 0) {
                  setFiles([...files, ...picked]);
                  setError(null);
                }
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full cursor-pointer items-center gap-3 rounded-2xl p-2 text-left transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-sm">
                <Plus className="h-6 w-6" aria-hidden="true" />
              </span>
              <span>
                <span className="block text-base font-bold text-slate-900">Add files</span>
                <span className="block text-xs text-slate-500">
                  {files.length === 0
                    ? 'Or drop files anywhere'
                    : `${files.length} file${files.length === 1 ? '' : 's'} · ${formatBytes(totalSize)}`}
                </span>
              </span>
            </button>

            {files.length > 0 && (
              <ul className="max-h-36 space-y-1.5 overflow-y-auto border-t border-slate-100 pt-3">
                {files.map((file, idx) => (
                  <li
                    key={`${file.name}-${idx}`}
                    className="flex items-center justify-between gap-2 text-xs text-slate-700"
                  >
                    <span className="truncate font-medium">{file.name}</span>
                    <span className="flex shrink-0 items-center gap-1.5 text-slate-500">
                      <span>{formatBytes(file.size)}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${file.name}`}
                        onClick={() => setFiles(files.filter((_, i) => i !== idx))}
                        className="cursor-pointer rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <div className="border-t border-slate-100 pt-3">
              <button
                type="button"
                aria-expanded={showOptions}
                onClick={() => setShowOptions((v) => !v)}
                className="flex w-full cursor-pointer items-center justify-between rounded-xl px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span className="flex items-center gap-2">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span>Options</span>
                </span>
                <span className="flex items-center gap-1 text-slate-500">
                  <span className="truncate max-w-[165px]">{summaryText}</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition ${showOptions ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </span>
              </button>

              {showOptions && (
                <div className="mt-3 space-y-3 rounded-2xl bg-slate-50 p-3 text-xs">
                  <div>
                    <p className="font-semibold text-slate-700">Expires after</p>
                    <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                      {[
                        { label: '10 minutes', value: 600 },
                        { label: '1 hour', value: 3600 },
                        { label: '24 hours', value: 86400 },
                      ].map((preset) => (
                        <button
                          key={preset.value}
                          type="button"
                          onClick={() => {
                            setExpiryMode('preset');
                            setExpiryPreset(preset.value);
                          }}
                          className={`cursor-pointer rounded-lg px-2 py-1.5 font-medium transition ${
                            expiryMode === 'preset' && expiryPreset === preset.value
                              ? 'bg-accent text-white'
                              : 'bg-white text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setExpiryMode('custom')}
                        className={`cursor-pointer rounded-lg px-2 py-1.5 font-medium transition ${
                          expiryMode === 'custom'
                            ? 'bg-accent text-white'
                            : 'bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        Custom
                      </button>
                    </div>
                    {expiryMode === 'custom' && (
                      <div className="mt-2 flex gap-1.5">
                        <input
                          id="custom-expiry-value"
                          type="number"
                          aria-label="Custom expiry value"
                          value={customExpiryRaw}
                          onChange={(e) => setCustomExpiryRaw(e.target.value)}
                          className="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                        />
                        <select
                          id="custom-expiry-unit"
                          aria-label="Custom expiry unit"
                          value={customExpiryUnit}
                          onChange={(e) => setCustomExpiryUnit(e.target.value as ExpiryUnit)}
                          className="flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                        >
                          <option value="minutes">minutes</option>
                          <option value="hours">hours</option>
                          <option value="days">days</option>
                        </select>
                      </div>
                    )}
                    {expiryError && (
                      <p role="alert" className="mt-1 font-medium text-red-700">
                        {expiryError}
                      </p>
                    )}
                  </div>

                  <div>
                    <p className="font-semibold text-slate-700">Download limit</p>
                    <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                      {[1, 3, 10].map((cap) => (
                        <button
                          key={cap}
                          type="button"
                          onClick={() => {
                            setDownloadsMode('preset');
                            setDownloadsPreset(cap);
                          }}
                          className={`cursor-pointer rounded-lg px-2 py-1.5 font-medium transition ${
                            downloadsMode === 'preset' && downloadsPreset === cap
                              ? 'bg-accent text-white'
                              : 'bg-white text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {cap}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setDownloadsMode('custom')}
                        className={`cursor-pointer rounded-lg px-2 py-1.5 font-medium transition ${
                          downloadsMode === 'custom'
                            ? 'bg-accent text-white'
                            : 'bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        Custom
                      </button>
                    </div>
                    {downloadsMode === 'custom' && (
                      <input
                        id="custom-downloads-value"
                        type="number"
                        aria-label="Custom download limit"
                        value={customDownloadsRaw}
                        onChange={(e) => setCustomDownloadsRaw(e.target.value)}
                        className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                      />
                    )}
                    {downloadsError && (
                      <p role="alert" className="mt-1 font-medium text-red-700">
                        {downloadsError}
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="upload-passkey" className="block font-semibold text-slate-700">
                      Passkey (optional)
                    </label>
                    <input
                      id="upload-passkey"
                      type="password"
                      value={passkey}
                      onChange={(e) => setPasskey(e.target.value)}
                      placeholder="Leave empty for none"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                    />
                    {passkeyError && (
                      <p role="alert" className="mt-1 font-medium text-red-700">
                        {passkeyError}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {(sizeError || error) && (
              <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {sizeError ?? error}
              </p>
            )}

            <Button type="button" disabled={!canTransfer} onClick={handleTransferClick}>
              Transfer
            </Button>
          </div>
        )}

        {step === 'auth' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                {authMode === 'login' ? 'Log in to send' : 'Sign up to send'}
              </h2>
              <button
                type="button"
                onClick={() => setStep('form')}
                className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-800"
              >
                Back
              </button>
            </div>

            <form onSubmit={handleInlineAuth} className="space-y-3">
              <Input
                id="inline-auth-email"
                label="Email"
                type="email"
                autoComplete="email"
                required
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
              />
              <Input
                id="inline-auth-password"
                label="Password"
                type="password"
                autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                required
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
              />
              {authMode === 'signup' && (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  There is no password reset. Save your password somewhere safe.
                </p>
              )}
              {authError && (
                <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {authError}
                </p>
              )}
              <Button type="submit" disabled={authSubmitting}>
                {authSubmitting
                  ? 'Please wait…'
                  : authMode === 'login'
                    ? 'Log in & Transfer'
                    : 'Sign up & Transfer'}
              </Button>
            </form>

            <button
              type="button"
              onClick={() => {
                setAuthError(null);
                setAuthMode((m) => (m === 'login' ? 'signup' : 'login'));
              }}
              className="w-full cursor-pointer text-center text-xs font-medium text-accent hover:underline"
            >
              {authMode === 'login' ? 'Need an account? Sign up' : 'Already have an account? Log in'}
            </button>
          </div>
        )}

        {step === 'uploading' && (
          <div className="space-y-4 py-2 text-center">
            <ProgressRing percent={progress.percent} />
            <div>
              <p className="text-sm font-semibold text-slate-900">{phaseLabel[progress.phase]}</p>
              <p className="mt-1 text-xs text-slate-600">
                {formatBytes(progress.loadedBytes ?? 0)} of{' '}
                {formatBytes(progress.totalBytes ?? totalSize)}
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => abortRef.current?.abort()}
            >
              Cancel
            </Button>
          </div>
        )}

        {step === 'done' && doneResult && (
          <div className="space-y-4 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
              <Check className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">Your link is ready</h2>
              <p className="mt-1 text-xs text-slate-600">
                {describeExpiry(doneResult.transfer.expirySeconds)} ·{' '}
                {doneResult.transfer.maxDownloads} download
                {doneResult.transfer.maxDownloads === 1 ? '' : 's'}
              </p>
            </div>

            <input
              type="text"
              readOnly
              aria-label="Share link"
              value={doneResult.link}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
            />

            <Button type="button" onClick={handleCopy}>
              <Copy className="h-4 w-4" aria-hidden="true" />
              <span>{copied ? 'Copied!' : 'Copy link'}</span>
            </Button>

            <p className="text-xs text-slate-600">
              Anyone with this full link can open the file. Send the passkey separately.
            </p>

            <Button type="button" variant="ghost" onClick={handleReset}>
              Send another
            </Button>
          </div>
        )}
      </Card>
    </>
  );
}
