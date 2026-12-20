import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Transfer } from '@shareit/shared';
import { sendFiles, type SendProgress } from './transfer.ts';

export type ExpiryUnit = 'minutes' | 'hours' | 'days';
export type UploadPhase = 'form' | 'uploading' | 'done';

type UploadOptionsState = {
  expiryMode: 'preset' | 'custom';
  expiryPreset: number;
  customExpiryRaw: string;
  customExpiryUnit: ExpiryUnit;
  downloadsMode: 'preset' | 'custom';
  downloadsPreset: number;
  customDownloadsRaw: string;
  passkey: string;
};

const DEFAULT_OPTIONS: UploadOptionsState = {
  expiryMode: 'preset',
  expiryPreset: 86400,
  customExpiryRaw: '60',
  customExpiryUnit: 'minutes',
  downloadsMode: 'preset',
  downloadsPreset: 10,
  customDownloadsRaw: '5',
  passkey: '',
};

type PendingUploadContextValue = {
  files: File[];
  setFiles: (files: File[]) => void;
  options: UploadOptionsState;
  setOptions: (updater: (prev: UploadOptionsState) => UploadOptionsState) => void;
  phase: UploadPhase;
  progress: SendProgress;
  doneResult: { link: string; transfer: Transfer } | null;
  error: string | null;
  setError: (err: string | null) => void;
  startUpload: (
    userId: string,
    opts: { expirySeconds: number; maxDownloads: number; passkey?: string },
  ) => Promise<void>;
  cancelUpload: () => void;
  resetUpload: () => void;
};

const PendingUploadContext = createContext<PendingUploadContextValue | null>(null);

export function PendingUploadProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const abortRef = useRef<AbortController | null>(null);

  const [files, setFiles] = useState<File[]>([]);
  const [options, setOptions] = useState<UploadOptionsState>(DEFAULT_OPTIONS);
  const [phase, setPhase] = useState<UploadPhase>('form');
  const [progress, setProgress] = useState<SendProgress>({ phase: 'packing', percent: 0 });
  const [doneResult, setDoneResult] = useState<{ link: string; transfer: Transfer } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function startUpload(
    userId: string,
    opts: { expirySeconds: number; maxDownloads: number; passkey?: string },
  ) {
    if (files.length === 0) return;

    const totalSize = files.reduce((sum, f) => sum + f.size, 0);
    setError(null);
    setPhase('uploading');
    setProgress({ phase: 'packing', percent: 0, loadedBytes: 0, totalBytes: totalSize });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await sendFiles(
        files,
        opts,
        (p) => {
          if (abortRef.current === controller) {
            setProgress(p);
          }
        },
        controller.signal,
        userId,
      );
      if (abortRef.current !== controller) return;
      setDoneResult(res);
      setPhase('done');
      setFiles([]);
      await queryClient.invalidateQueries({ queryKey: ['transfers'] });
    } catch (err) {
      if (abortRef.current !== controller) return;
      if (err instanceof DOMException && err.name === 'AbortError') {
        setError('Upload cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Upload failed.');
      }
      setPhase('form');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }

  function cancelUpload() {
    abortRef.current?.abort();
  }

  function resetUpload() {
    const prev = abortRef.current;
    abortRef.current = null;
    prev?.abort();
    setFiles([]);
    setOptions(DEFAULT_OPTIONS);
    setDoneResult(null);
    setError(null);
    setProgress({ phase: 'packing', percent: 0 });
    setPhase('form');
  }

  return (
    <PendingUploadContext.Provider
      value={{
        files,
        setFiles,
        options,
        setOptions,
        phase,
        progress,
        doneResult,
        error,
        setError,
        startUpload,
        cancelUpload,
        resetUpload,
      }}
    >
      {children}
    </PendingUploadContext.Provider>
  );
}

export function useOptionalPendingUpload() {
  return useContext(PendingUploadContext);
}

export function usePendingUpload() {
  const ctx = useContext(PendingUploadContext);
  if (!ctx) {
    throw new Error('usePendingUpload must be used within PendingUploadProvider');
  }
  return ctx;
}
