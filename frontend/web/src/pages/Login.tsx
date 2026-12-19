import { useState, type FormEvent } from 'react'
import { Loader2, Lock } from 'lucide-react'
import { LorivaMark } from '../components/TopNav'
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
    <main className="grid min-h-screen place-items-center px-4">
      <form onSubmit={submit} className="fade-up w-full max-w-sm rounded-[var(--radius-card)] border border-line bg-surface p-7 shadow-[var(--shadow-card)]">
        <div className="mb-6 flex items-center gap-2.5">
          <LorivaMark />
          <span className="text-[17px] font-bold tracking-[-0.03em]">Loriva AI</span>
        </div>
        <h1 className="text-2xl font-normal tracking-[-0.03em]">Sign in to the dashboard</h1>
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
            className="h-11 w-full rounded-xl border border-line bg-surface pr-3 pl-9 text-sm outline-none focus:border-ink/30 focus:ring-4 focus:ring-brand/10"
          />
        </div>
        {error && <p id="pw-error" role="alert" className="mt-2 text-xs text-bad">{error}</p>}
        <button
          type="submit"
          disabled={busy || !password}
          className="mt-5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-ink text-sm font-medium text-white transition-colors hover:bg-black disabled:opacity-50"
        >
          {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Sign in
        </button>
      </form>
    </main>
  )
}
