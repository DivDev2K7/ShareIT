import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Background } from './components/Background.tsx';
import { TopBar } from './components/TopBar.tsx';
import { isLoggingOut, useUser } from './lib/auth.tsx';
import { PendingUploadProvider } from './lib/pendingUpload.tsx';
import { Analytics } from './pages/Analytics.tsx';
import { History } from './pages/History.tsx';
import { Home } from './pages/Home.tsx';
import { Landing } from './pages/Landing.tsx';
import { Login } from './pages/Login.tsx';
import { Signup } from './pages/Signup.tsx';
import { Vault } from './pages/Vault.tsx';

const queryClient = new QueryClient();

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useUser();
  const location = useLocation();

  if (isLoading) {
    return (
      <main className="mx-auto flex min-h-[calc(100vh-5.5rem)] w-full max-w-6xl items-center px-4 py-8 sm:px-8">
        <div className="w-full max-w-[340px] rounded-3xl bg-white p-6 text-slate-900 shadow-2xl">
          <p className="text-base font-semibold">Waking up ShareIt…</p>
          <p className="mt-1 text-xs text-slate-600">
            This can take up to a minute on the first visit.
          </p>
        </div>
      </main>
    );
  }

  if (!user) {
    if (isLoggingOut()) {
      return null;
    }
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  return <>{children}</>;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <PendingUploadProvider>
        <BrowserRouter>
          <Background />
          <TopBar />
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route
              path="/home"
              element={
                <RequireAuth>
                  <Home />
                </RequireAuth>
              }
            />
          <Route
            path="/history"
            element={
              <RequireAuth>
                <History />
              </RequireAuth>
            }
          />
          <Route
            path="/analytics"
            element={
              <RequireAuth>
                <Analytics />
              </RequireAuth>
            }
          />
          <Route path="/vault/:token" element={<Vault />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </BrowserRouter>
      </PendingUploadProvider>
    </QueryClientProvider>
  );
}
