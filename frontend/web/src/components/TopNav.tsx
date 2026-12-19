import { NavLink } from 'react-router-dom'
import { LogOut } from 'lucide-react'
import { cx } from './ui'

export function LorivaMark({ className = 'size-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="8" fill="#17171A" />
      <path d="M10 8v16h12" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="22" cy="10" r="2.6" fill="#FF4D1F" />
    </svg>
  )
}

const TABS = [
  { to: '/', label: 'Home', end: true },
  { to: '/live', label: 'Live', end: false },
  { to: '/appointments', label: 'Appointments', end: false },
  { to: '/payments', label: 'Payments', end: false },
]

export function TopNav({ liveCount, onSignOut }: { liveCount: number | null; onSignOut: () => void }) {
  return (
    <header className="sticky top-0 z-20 border-b border-line/60 bg-canvas/85 backdrop-blur">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6 lg:flex-nowrap">
        <div className="flex items-center gap-2.5 rounded-2xl bg-surface p-1.5 pr-3.5 shadow-[var(--shadow-card)] ring-1 ring-line">
          <LorivaMark />
          <span className="text-[17px] font-bold tracking-[-0.03em]">Loriva AI</span>
        </div>

        <nav aria-label="Main" className="order-3 w-full lg:order-none lg:mx-auto lg:w-auto">
          <ul className="flex gap-1 rounded-2xl bg-well p-1">
            {TABS.map((t) => (
              <li key={t.to} className="flex-1 lg:flex-none">
                <NavLink
                  to={t.to}
                  end={t.end}
                  className={({ isActive }) =>
                    cx(
                      'flex items-center justify-center gap-2 rounded-xl px-2.5 py-2 text-[13px] whitespace-nowrap sm:px-4 font-medium transition-all focus-visible:outline-2 focus-visible:outline-brand',
                      isActive ? 'bg-surface text-ink shadow-[var(--shadow-pill)]' : 'text-ink-2 hover:text-ink',
                    )
                  }
                >
                  {t.label}
                  {t.label === 'Live' && liveCount != null && liveCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-brand px-1.5 text-[11px] leading-4 font-semibold text-white tabular-nums">
                      <span className="size-1.5 animate-pulse rounded-full bg-white" aria-hidden />
                      {liveCount}
                      <span className="sr-only"> active calls</span>
                    </span>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>

        <div className="ml-auto flex items-center gap-1 rounded-2xl bg-surface p-1.5 shadow-[var(--shadow-card)] ring-1 ring-line lg:ml-0">
          <span className="grid size-8 place-items-center rounded-full bg-brand-soft text-xs font-semibold text-brand" aria-hidden>
            AD
          </span>
          <span className="hidden px-1.5 text-[13px] font-medium sm:inline">Admin</span>
          <button
            type="button"
            onClick={onSignOut}
            className="grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-well hover:text-ink focus-visible:outline-2 focus-visible:outline-brand"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </header>
  )
}
