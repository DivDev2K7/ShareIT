import type { ReactNode } from 'react';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`w-full max-w-[340px] rounded-3xl bg-white p-6 text-slate-900 shadow-2xl ${className}`}
    >
      {children}
    </div>
  );
}
