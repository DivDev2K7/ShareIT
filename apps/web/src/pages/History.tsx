import { useEffect, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { DownloadRecord, Transfer } from '@shareit/shared';
import { api } from '../lib/api.ts';
import { useUser } from '../lib/auth.tsx';
import { formatBytes, formatDate } from '../lib/format.ts';
import { forgetKey, recall } from '../lib/localVault.ts';

type Tab = 'uploads' | 'downloads';

const STATE_STYLES: Record<Transfer['state'], string> = {
  active: 'bg-emerald-100 text-emerald-800',
  pending: 'bg-amber-100 text-amber-800',
  expired: 'bg-slate-100 text-slate-700',
  exhausted: 'bg-slate-100 text-slate-700',
  deleted: 'bg-red-100 text-red-800',
};

export function History() {
  const { user } = useUser();
  const [tab, setTab] = useState<Tab>('uploads');

  const uploadsQuery = useInfiniteQuery({
    queryKey: ['transfers', 'history'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api<{ items: Transfer[]; nextCursor: string | null }>(
        pageParam ? `/api/transfers?cursor=${encodeURIComponent(pageParam)}` : '/api/transfers',
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

  const downloadsQuery = useInfiniteQuery({
    queryKey: ['downloads', 'history'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api<{ items: DownloadRecord[]; nextCursor: string | null }>(
        pageParam ? `/api/downloads?cursor=${encodeURIComponent(pageParam)}` : '/api/downloads',
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

  const uploads = uploadsQuery.data?.pages.flatMap((p) => p.items) ?? [];
  const downloads = downloadsQuery.data?.pages.flatMap((p) => p.items) ?? [];

  useEffect(() => {
    if (!user) return;
    for (const t of uploads) {
      if (t.state !== 'active' && t.state !== 'pending') {
        forgetKey(user.id, t.id);
      }
    }
  }, [uploads, user]);

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-8">
      <div className="rounded-3xl bg-white p-6 text-slate-900 shadow-2xl sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-2xl font-bold">History</h1>

          <div role="tablist" aria-label="History type" className="flex gap-2 rounded-full bg-slate-100 p-1">
            {(['uploads', 'downloads'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-sm font-semibold capitalize transition ${
                  tab === t ? 'bg-accent text-white shadow-sm' : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {tab === 'uploads' && (
          <div className="mt-6">
            {uploadsQuery.isLoading && <p className="text-sm text-slate-500">Loading uploads…</p>}
            {uploadsQuery.isError && (
              <p role="alert" className="text-sm text-red-700">
                Could not load upload history.
              </p>
            )}
            {!uploadsQuery.isLoading && !uploadsQuery.isError && uploads.length === 0 && (
              <p className="text-sm text-slate-500">No uploads yet.</p>
            )}

            {uploads.length > 0 && (
              <ul className="divide-y divide-slate-100">
                {uploads.map((t) => {
                  const name = (user ? recall(user.id, t.id)?.name : null) ?? 'Encrypted file';
                  return (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-slate-900">{name}</p>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {formatBytes(t.sizeBytes)} · {formatDate(t.createdAt)} ·{' '}
                          {t.downloadsLeft}/{t.maxDownloads} downloads left
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${STATE_STYLES[t.state]}`}
                      >
                        {t.state}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}

            {uploadsQuery.hasNextPage && (
              <div className="mt-5 text-center">
                <button
                  type="button"
                  disabled={uploadsQuery.isFetchingNextPage}
                  onClick={() => uploadsQuery.fetchNextPage()}
                  className="cursor-pointer rounded-full border border-slate-200 px-5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {uploadsQuery.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'downloads' && (
          <div className="mt-6">
            {downloadsQuery.isLoading && (
              <p className="text-sm text-slate-500">Loading downloads…</p>
            )}
            {downloadsQuery.isError && (
              <p role="alert" className="text-sm text-red-700">
                Could not load download history.
              </p>
            )}
            {!downloadsQuery.isLoading && !downloadsQuery.isError && downloads.length === 0 && (
              <p className="text-sm text-slate-500">No downloads yet.</p>
            )}

            {downloads.length > 0 && (
              <ul className="divide-y divide-slate-100">
                {downloads.map((d) => {
                  const name =
                    (user ? recall(user.id, d.transferId)?.name : null) ?? 'Encrypted file';
                  return (
                    <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-slate-900">{name}</p>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {formatBytes(d.sizeBytes)} · {formatDate(d.downloadedAt)}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {downloadsQuery.hasNextPage && (
              <div className="mt-5 text-center">
                <button
                  type="button"
                  disabled={downloadsQuery.isFetchingNextPage}
                  onClick={() => downloadsQuery.fetchNextPage()}
                  className="cursor-pointer rounded-full border border-slate-200 px-5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {downloadsQuery.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
