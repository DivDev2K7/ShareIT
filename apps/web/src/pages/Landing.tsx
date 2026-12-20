import { Link, Navigate } from 'react-router-dom';
import { Lock, Plus, ShieldCheck, Timer } from 'lucide-react';
import { useUser } from '../lib/auth.tsx';
import { Card } from '../components/Card.tsx';
import { Button } from '../components/Button.tsx';

export function Landing() {
  const { user } = useUser();

  if (user) {
    return <Navigate to="/home" replace />;
  }

  return (
    <div>
      <section className="mx-auto flex min-h-[calc(100vh-5.5rem)] w-full max-w-6xl flex-col items-center justify-center gap-10 px-4 py-8 sm:px-8 md:flex-row md:justify-between">
        <Card>
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent text-white">
                <Plus className="h-6 w-6" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-900">Add files</h2>
                <p className="text-xs text-slate-600">Up to 100 MB, encrypted in your browser</p>
              </div>
            </div>
            <p className="text-sm text-slate-600">
              Sign up or log in to encrypt files in your browser and create a temporary link.
            </p>
            <Link to="/signup" className="block">
              <Button type="button">Get started</Button>
            </Link>
          </div>
        </Card>

        <div className="max-w-lg rounded-3xl bg-slate-950/60 p-8 text-white shadow-xl backdrop-blur-md">
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Send files that disappear when you say so.
          </h1>
          <p className="mt-4 text-base text-slate-100">
            Encrypted in your browser before upload. Set a time limit, a download cap, and an
            optional passkey.
          </p>
        </div>
      </section>

      <section className="bg-white/95 py-16 text-slate-900 backdrop-blur">
        <div className="mx-auto max-w-5xl space-y-14 px-4 sm:px-8">
          <div>
            <h2 className="text-2xl font-bold">How it works</h2>
            <div className="mt-6 grid gap-6 sm:grid-cols-3">
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <Lock className="h-6 w-6 text-accent" aria-hidden="true" />
                <h3 className="mt-3 font-semibold">1. Encrypt in your browser</h3>
                <p className="mt-1 text-sm text-slate-600">
                  Your browser generates a random AES-256-GCM key and encrypts your files before
                  anything leaves your device.
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <Timer className="h-6 w-6 text-accent" aria-hidden="true" />
                <h3 className="mt-3 font-semibold">2. Set limits</h3>
                <p className="mt-1 text-sm text-slate-600">
                  Choose an expiry from 1 minute to 7 days, a cap from 1 to 100 downloads, and an
                  optional passkey.
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <ShieldCheck className="h-6 w-6 text-accent" aria-hidden="true" />
                <h3 className="mt-3 font-semibold">3. Share the link</h3>
                <p className="mt-1 text-sm text-slate-600">
                  The decryption key stays after the # in the link. Browsers never send that part to
                  the server.
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-2xl bg-slate-100 p-6 sm:p-8">
            <h2 className="text-xl font-bold">Security in plain words</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-700">
              ShareIt servers store only encrypted file bytes and encrypted file names. We never
              receive your encryption key, and passkeys are hashed with Argon2id. Once a transfer
              expires or hits its download limit, access stops immediately and the stored file is
              removed.
            </p>
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-6 text-sm text-slate-600">
            <span>ShareIt — Temporary encrypted file transfer</span>
            <div className="flex gap-4">
              <Link to="/login" className="hover:text-slate-900">
                Log in
              </Link>
              <Link to="/signup" className="hover:text-slate-900">
                Sign up
              </Link>
            </div>
          </footer>
        </div>
      </section>
    </div>
  );
}
