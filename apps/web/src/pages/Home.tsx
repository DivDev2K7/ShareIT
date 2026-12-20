import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Trash2 } from 'lucide-react';
import type { Transfer } from '@shareit/shared';
import { api } from '../lib/api.ts';
import { useUser } from '../lib/auth.tsx';
import { formatBytes, formatTimeLeft } from '../lib/format.ts';
import { forgetKey, recall } from '../lib/localVault.ts';
import { UploadCard } from '../components/UploadCard.tsx';

export function Home() {
  const { user } = useUser();
  const queryClient = useQueryClient();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const transfersQuery = useQuery({
    queryKey: ['transfers', 'active'],
    queryFn: () => api<{ items: Transfer[]; nextCursor: string | null }>('/api/transfers'),
  });

  const activeTransfers = (transfersQuery.data?.items ?? []).filter((t) => t.state === 'active');

  async function handleDelete(id: string) {
    await api(`/api/transfers/${id}`, { method: 'DELETE' });
    if (user) {
      forgetKey(user.id, id);
    }
    setConfirmDeleteId(null);
    await queryClient.invalidateQueries({ queryKey: ['transfers'] });
  }

  async function handleCopyLink(t: Transfer) {
    if (!user) return;
    const entry = recall(user.id, t.id);
    if (!entry?.key) return;
    const link = `${window.location.origin}/vault/${t.shareToken}#${entry.key}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedId(t.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Ignore clipboard error
    }
  }

  return (
    <main className="mx-auto flex min-h-[calc(100vh-5.5rem)] w-full max-w-6xl flex-col items-start gap-8 px-4 py-6 sm:px-8 lg:flex-row lg:items-center lg:justify-between">
      <div className="w-full lg:w-auto">
        <UploadCard
          onComplete={() => {
            void queryClient.invalidateQueries({ queryKey: ['transfers'] });
          }}
        />
      </div>

      <section
        aria-label="Active transfers"
        className="w-full flex-1 rounded-3xl bg-white p-6 text-slate-900 shadow-2xl"
      >
        <h1 className="text-xl font-bold">Active transfers</h1>

        {transfersQuery.isLoading && (
          <p className="mt-4 text-sm text-slate-500">Loading your transfers…</p>
        )}

        {transfersQuery.isError && (
          <p role="alert" className="mt-4 text-sm text-red-700">
            Could not load transfers.
          </p>
        )}

        {!transfersQuery.isLoading && !transfersQuery.isError && activeTransfers.length === 0 && (
          <p className="mt-4 text-sm text-slate-500">
            No active transfers yet. Add files on the left to create one.
          </p>
        )}

        {activeTransfers.length > 0 && (
          <ul className="mt-4 divide-y divide-slate-100">
            {activeTransfers.map((t) => {
              const saved = user ? recall(user.id, t.id) : null;
              const name = saved?.name ?? 'Encrypted file';
              const hasKey = Boolean(saved?.key);

              return (
                <li
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-slate-900">{name}</p>
                    <p className="mt-0.5 text-xs text-slate-600">
                      {formatBytes(t.sizeBytes)} ·{' '}
                      {t.expiresAt ? `${formatTimeLeft(t.expiresAt)} left` : 'Pending'} ·{' '}
                      {t.downloadsLeft} of {t.maxDownloads} downloads left
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {hasKey && (
                      <button
                        type="button"
                        onClick={() => handleCopyLink(t)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{copiedId === t.id ? 'Copied!' : 'Copy link'}</span>
                      </button>
                    )}

                    {confirmDeleteId === t.id ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDelete(t.id)}
                          className="cursor-pointer rounded-full bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="cursor-pointer rounded-full border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Delete ${name}`}
                        onClick={() => setConfirmDeleteId(t.id)}
                        className="cursor-pointer rounded-full p-2 text-slate-400 hover:bg-red-50 hover:text-red-700"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
}
