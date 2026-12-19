import { lazy, Suspense, useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { TopNav } from './components/TopNav'
import { useLiveStream } from './hooks/useLiveStream'
import { api, AUTH_LOST } from './lib/api'
import type { DateRange } from './lib/range'
import { Login } from './pages/Login'

// Split per page: charts (Home) and the LiveKit client (Live) only load where they're used.
const Home = lazy(() => import('./pages/Home').then((m) => ({ default: m.Home })))
const Live = lazy(() => import('./pages/Live').then((m) => ({ default: m.Live })))
const Appointments = lazy(() => import('./pages/Appointments').then((m) => ({ default: m.Appointments })))
const Payments = lazy(() => import('./pages/Payments').then((m) => ({ default: m.Payments })))

type Auth = 'checking' | 'in' | 'out'

export default function App() {
  const [auth, setAuth] = useState<Auth>('checking')
  // Kept here so the chosen range survives switching tabs.
  const [range, setRange] = useState<DateRange>({ kind: 'preset', preset: '7d' })
  const { snapshot, status } = useLiveStream(auth === 'in')

  useEffect(() => {
    api('/api/auth/me').then(() => setAuth('in')).catch(() => setAuth('out'))
    const lost = () => setAuth('out')
    window.addEventListener(AUTH_LOST, lost)
    return () => window.removeEventListener(AUTH_LOST, lost)
  }, [])

  if (auth === 'checking') {
    return <div className="grid min-h-screen place-items-center text-ink-3"><Loader2 className="size-5 animate-spin" aria-label="Loading" /></div>
  }
  if (auth === 'out') return <Login onSignedIn={() => setAuth('in')} />

  const signOut = () => api('/api/auth/logout', { method: 'POST' }).finally(() => setAuth('out'))

  return (
    <>
      <TopNav liveCount={snapshot ? snapshot.calls.length : null} onSignOut={signOut} />
      <main className="mx-auto max-w-[1440px] px-4 pt-6 pb-12 sm:px-6">
        <Suspense fallback={<div className="grid h-64 place-items-center text-ink-3"><Loader2 className="size-5 animate-spin" aria-label="Loading" /></div>}>
        <Routes>
          <Route path="/" element={<Home range={range} onRange={setRange} live={snapshot} />} />
          <Route path="/live" element={<Live snapshot={snapshot} status={status} />} />
          <Route path="/appointments" element={<Appointments />} />
          <Route path="/payments" element={<Payments />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </main>
    </>
  )
}
