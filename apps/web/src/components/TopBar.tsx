import { Link, useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { useUser } from '../lib/auth.tsx';

export function TopBar() {
  const { user, logout } = useUser();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout(() => navigate('/', { replace: true }));
  }

  return (
    <header className="relative z-10 mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-8 sm:py-6">
      <Link
        to={user ? '/home' : '/'}
        className="inline-flex items-center gap-2 rounded-full bg-white/95 px-4 py-2 text-base font-semibold text-slate-900 shadow-sm backdrop-blur transition hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
      >
        <Lock className="h-4 w-4 text-accent" aria-hidden="true" />
        <span>ShareIt</span>
      </Link>

      <nav aria-label="Primary" className="flex flex-wrap items-center gap-2">
        {user ? (
          <>
            <Link
              to="/home"
              className="rounded-full bg-white/90 px-3.5 py-1.5 text-sm font-medium text-slate-900 shadow-sm transition hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              Send
            </Link>
            <Link
              to="/history"
              className="rounded-full bg-white/90 px-3.5 py-1.5 text-sm font-medium text-slate-900 shadow-sm transition hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              History
            </Link>
            <Link
              to="/analytics"
              className="rounded-full bg-white/90 px-3.5 py-1.5 text-sm font-medium text-slate-900 shadow-sm transition hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              Analytics
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="cursor-pointer rounded-full bg-slate-900/85 px-3.5 py-1.5 text-sm font-medium text-white shadow-sm transition hover:bg-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              Log out
            </button>
          </>
        ) : (
          <>
            <Link
              to="/login"
              className="rounded-full bg-white/90 px-4 py-1.5 text-sm font-medium text-slate-900 shadow-sm transition hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              Log in
            </Link>
            <Link
              to="/signup"
              className="rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-white shadow-sm transition hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              Sign up
            </Link>
          </>
        )}
      </nav>
    </header>
  );
}
