import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { Loader2, Menu } from 'lucide-react'
import { LorivaMark } from './components/Logo'
import { Sidebar } from './components/Sidebar'
import { useLiveStream } from './hooks/useLiveStream'
import { api, AUTH_LOST } from './lib/api'
import type { DateRange } from './lib/range'
import { Login } from './pages/Login'

// Split per page: charts (Home) and the LiveKit client (Live) only load where they're used.
const Home = lazy(() => import('./pages/Home').then((m) => ({ default: m.Home })))
const Live = lazy(() => import('./pages/Live').then((m) => ({ default: m.Live })))
const Appointments = lazy(() => import('./pages/Appointments').then((m) => ({ default: m.Appointments })))
const Doctors = lazy(() => import('./pages/Doctors').then((m) => ({ default: m.Doctors })))
const Payments = lazy(() => import('./pages/Payments').then((m) => ({ default: m.Payments })))

type Auth = 'checking' | 'in' | 'out'

const COLLAPSE_KEY = 'loriva.sidebar.collapsed'

export default function App() {
  const [auth, setAuth] = useState<Auth>('checking')
  // Kept here so the chosen range survives switching tabs.
  const [range, setRange] = useState<DateRange>({ kind: 'preset', preset: '7d' })
  const { snapshot, status } = useLiveStream(auth === 'in')
  const [menuOpen, setMenuOpen] = useState(false)
  const closeMenu = useCallback(() => setMenuOpen(false), [])
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1')
  const toggleCollapsed = useCallback(() => setCollapsed((c) => {
    localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1')
    return !c
  }), [])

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
    <div className="min-h-screen lg:flex">
      <Sidebar
        snapshot={snapshot} status={status} open={menuOpen} collapsed={collapsed}
        onClose={closeMenu} onToggleCollapsed={toggleCollapsed} onSignOut={signOut}
      />
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-surface/90 px-4 py-3 backdrop-blur lg:hidden">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            className="grid size-9 place-items-center rounded-lg text-ink-2 hover:bg-well hover:text-ink focus-visible:outline-2 focus-visible:outline-brand"
            aria-label="Open menu"
          >
            <Menu className="size-5" />
          </button>
          <LorivaMark className="size-7" />
          <span className="text-[15px] font-semibold tracking-[-0.02em]">Loriva AI</span>
        </header>
        <main className="mx-auto max-w-[1440px] px-4 pt-6 pb-12 sm:px-6 lg:px-8 lg:pt-7">
        <Suspense fallback={<div className="grid h-64 place-items-center text-ink-3"><Loader2 className="size-5 animate-spin" aria-label="Loading" /></div>}>
        <Routes>
          <Route path="/" element={<Home live={snapshot} status={status} range={range} onRange={setRange} />} />
          <Route path="/live" element={<Live snapshot={snapshot} status={status} range={range} onRange={setRange} />} />
          <Route path="/appointments" element={<Appointments />} />
          <Route path="/doctors" element={<Doctors />} />
          <Route path="/payments" element={<Payments />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
        </main>
      </div>
    </div>
  )
}
