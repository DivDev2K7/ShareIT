import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Analytics as AnalyticsData } from '@shareit/shared';
import { api } from '../lib/api.ts';
import { formatBytes } from '../lib/format.ts';
import { BarChart } from '../components/BarChart.tsx';

const intFmt = new Intl.NumberFormat('en');

export function Analytics() {
  const [days, setDays] = useState<7 | 30>(7);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const query = useQuery({
    queryKey: ['analytics', days, tz],
    queryFn: () =>
      api<AnalyticsData>(`/api/analytics?days=${days}&tz=${encodeURIComponent(tz)}`),
  });

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-8">
      <div className="rounded-3xl bg-white p-6 text-slate-900 shadow-2xl sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">Analytics</h1>
            <p className="mt-0.5 text-xs text-slate-500">Time zone: {tz}</p>
          </div>

          <div className="flex gap-2 rounded-full bg-slate-100 p-1">
            {([7, 30] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-sm font-semibold transition ${
                  days === d ? 'bg-accent text-white shadow-sm' : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                {d} days
              </button>
            ))}
          </div>
        </div>

        {query.isLoading && <p className="mt-6 text-sm text-slate-500">Loading analytics…</p>}

        {query.isError && (
          <p role="alert" className="mt-6 text-sm text-red-700">
            Could not load analytics.
          </p>
        )}

        {query.data && (
          <div className="mt-6 space-y-6">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="rounded-2xl bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Uploads</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">
                  {intFmt.format(query.data.totals.uploads)}
                </p>
              </div>
              <div className="rounded-2xl bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Data uploaded</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">
                  {formatBytes(query.data.totals.bytesUploaded)}
                </p>
              </div>
              <div className="rounded-2xl bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Downloads received</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">
                  {intFmt.format(query.data.totals.downloadsReceived)}
                </p>
              </div>
              <div className="rounded-2xl bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Active transfers</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">
                  {intFmt.format(query.data.totals.activeTransfers)}
                </p>
              </div>
            </div>

            <div className="grid gap-6 md:grid-cols-2">
              <BarChart
                title={`Uploads per day (${days} days)`}
                data={query.data.daily.map((d) => ({ label: d.date, value: d.uploads }))}
              />
              <BarChart
                title={`Downloads per day (${days} days)`}
                data={query.data.daily.map((d) => ({ label: d.date, value: d.downloads }))}
              />
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
