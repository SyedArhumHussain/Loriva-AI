import { useState, type FormEvent } from 'react'
import { CalendarCheck2, Loader2, Lock, PhoneCall, ShieldCheck } from 'lucide-react'
import { Wordmark } from '../components/Logo'
import { api } from '../lib/api'

export function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) })
      onSignedIn()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <main className="grid min-h-screen lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <section className="sidebar-bg hidden flex-col justify-between p-10 text-white lg:flex" aria-hidden>
        <Wordmark />
        <div className="max-w-md">
          <p className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">Your clinic's front desk, answered by Ava.</p>
          <ul className="mt-8 flex flex-col gap-4 text-sm text-white/75">
            <li className="flex items-center gap-3"><PhoneCall className="size-4 text-brand-bright" /> Follow calls live as they happen</li>
            <li className="flex items-center gap-3"><CalendarCheck2 className="size-4 text-brand-bright" /> See every appointment Ava books</li>
            <li className="flex items-center gap-3"><ShieldCheck className="size-4 text-brand-bright" /> Caller numbers stay masked</li>
          </ul>
        </div>
        <p className="text-xs text-white/40">Loriva AI · Staff dashboard</p>
      </section>
      <div className="grid place-items-center px-4 py-10">
      <form onSubmit={submit} className="fade-up w-full max-w-sm rounded-[var(--radius-card)] border border-line bg-surface p-7 shadow-[var(--shadow-card)]">
        <div className="mb-6 lg:hidden">
          <Wordmark tone="dark" />
        </div>
        <h1 className="text-[22px] font-semibold tracking-[-0.02em]">Sign in to the dashboard</h1>
        <p className="mt-1 text-[13px] text-ink-2">This dashboard shows patient call data. Authorized staff only.</p>
        <label htmlFor="pw" className="mt-6 block text-xs font-medium text-ink-2">Admin password</label>
        <div className="relative mt-1.5">
          <Lock className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            id="pw"
            type="password"
            autoComplete="current-password"
            autoFocus
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!error}
            aria-describedby={error ? 'pw-error' : undefined}
            className="h-11 w-full rounded-xl border border-line bg-surface pr-3 pl-9 text-sm outline-none focus:border-brand/50 focus:ring-4 focus:ring-brand/10"
          />
        </div>
        {error && <p id="pw-error" role="alert" className="mt-2 text-xs text-bad">{error}</p>}
        <button
          type="submit"
          disabled={busy || !password}
          className="mt-5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand text-sm font-medium text-white transition-colors hover:bg-brand-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50"
        >
          {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Sign in
        </button>
      </form>
      </div>
    </main>
  )
}
