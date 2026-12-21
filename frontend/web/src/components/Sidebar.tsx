import { useEffect, type ComponentType } from 'react'
import { NavLink } from 'react-router-dom'
import {
  CalendarCheck2, ChevronLeft, CreditCard, LayoutDashboard, LogOut, Phone, Stethoscope, X,
} from 'lucide-react'
import type { StreamStatus } from '../hooks/useLiveStream'
import type { LiveSnapshot } from '../lib/api'
import { Wordmark } from './Logo'
import { cx } from './ui'

type Item = { to: string; label: string; icon: ComponentType<{ className?: string }>; end?: boolean; live?: boolean }

const SECTIONS: { title: string; items: Item[] }[] = [
  {
    title: 'Front desk',
    items: [
      { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
      { to: '/live', label: 'Live calls', icon: Phone, live: true },
      { to: '/appointments', label: 'Appointments', icon: CalendarCheck2 },
    ],
  },
  {
    title: 'Clinic',
    items: [
      { to: '/doctors', label: 'Doctors', icon: Stethoscope },
      { to: '/payments', label: 'Payments', icon: CreditCard },
    ],
  },
]

/**
 * Desktop: a sticky sidebar that slides between full width and an icon rail (`collapsed`).
 * Below lg: an off-canvas drawer (`open`), always full width.
 */
export function Sidebar({ snapshot, status, open, collapsed, onClose, onToggleCollapsed, onSignOut }: {
  snapshot: LiveSnapshot | null
  status: StreamStatus
  open: boolean
  collapsed: boolean
  onClose: () => void
  onToggleCollapsed: () => void
  onSignOut: () => void
}) {
  const liveCount = snapshot ? snapshot.calls.length : null
  // Text that fades out (and is clipped) when the rail is collapsed; still read by screen readers.
  const fade = cx('whitespace-nowrap transition-opacity duration-200', collapsed && 'lg:pointer-events-none lg:opacity-0')

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  return (
    <>
      <div
        className={cx('fixed inset-0 z-30 bg-ink/40 backdrop-blur-[2px] transition-opacity lg:hidden', open ? 'opacity-100' : 'pointer-events-none opacity-0')}
        onClick={onClose}
        aria-hidden
      />
      <aside
        className={cx(
          'sidebar-bg fixed inset-y-0 left-0 z-40 w-[260px] text-white transition-[transform,width] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
          'lg:sticky lg:top-0 lg:z-20 lg:h-screen lg:translate-x-0',
          collapsed ? 'lg:w-[76px]' : 'lg:w-[260px]',
          // Closed drawer is invisible too, so its links leave the tab order on small screens.
          open ? 'visible translate-x-0' : 'invisible -translate-x-full lg:visible',
        )}
        aria-label="Sidebar"
      >
        {/* Slide toggle on the sidebar's edge (desktop only) */}
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="absolute top-[34px] -right-3 z-10 hidden size-6 place-items-center rounded-full border border-line bg-surface text-ink-2 shadow-[var(--shadow-pill)] transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-brand lg:grid"
        >
          <ChevronLeft className={cx('size-3.5 transition-transform duration-300', collapsed && 'rotate-180')} />
        </button>

        <div className="flex h-full flex-col overflow-hidden px-4 pt-5 pb-4">
          <div className="flex items-center justify-between px-1.5">
            <Wordmark collapsed={collapsed} />
            <button
              type="button"
              onClick={onClose}
              className="grid size-8 place-items-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white lg:hidden"
              aria-label="Close menu"
            >
              <X className="size-4" />
            </button>
          </div>

          <nav aria-label="Main" className="mt-8 flex flex-col gap-6">
            {SECTIONS.map((s) => (
              <div key={s.title}>
                <p className={cx('relative h-6 px-3 text-[11px] font-medium tracking-[0.08em] text-white/45 uppercase')}>
                  <span className={fade}>{s.title}</span>
                  {/* In the rail, a short rule stands in for the section title */}
                  <span className={cx('absolute top-2 left-3 h-px w-5 bg-white/15 transition-opacity duration-200', collapsed ? 'lg:opacity-100' : 'opacity-0')} aria-hidden />
                </p>
                <ul className="flex flex-col gap-0.5">
                  {s.items.map((t) => (
                    <li key={t.to}>
                      <NavLink
                        to={t.to}
                        end={t.end}
                        onClick={onClose}
                        title={collapsed ? t.label : undefined}
                        className={({ isActive }) =>
                          cx(
                            'relative flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-brand-bright',
                            isActive
                              ? 'bg-white/[0.09] font-medium text-white ring-1 ring-white/10'
                              : 'text-white/70 hover:bg-white/[0.05] hover:text-white',
                          )
                        }
                      >
                        {({ isActive }) => (
                          <>
                            <t.icon className={cx('size-[18px] shrink-0', isActive ? 'text-brand-bright' : 'text-white/60')} />
                            <span className={cx('flex-1', fade)}>{t.label}</span>
                            {t.live && liveCount != null && liveCount > 0 && (
                              <>
                                <span className={cx('inline-flex items-center gap-1 rounded-full bg-brand-bright/15 px-2 text-[11px] leading-5 font-semibold text-brand-bright tabular-nums', fade)}>
                                  <span className="size-1.5 animate-pulse rounded-full bg-brand-bright" aria-hidden />
                                  {liveCount}
                                  <span className="sr-only"> active calls</span>
                                </span>
                                {collapsed && <span className="absolute top-2 left-[26px] hidden size-2 rounded-full bg-brand-bright ring-2 ring-nav lg:block" aria-hidden />}
                              </>
                            )}
                          </>
                        )}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>

          <div className="mt-auto flex flex-col gap-2">
            <LineStatus snapshot={snapshot} status={status} fade={fade} collapsed={collapsed} />
            <div className={cx('flex items-center gap-2.5 rounded-xl px-1.5 py-2', collapsed && 'lg:flex-col lg:gap-2')}>
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white text-xs font-semibold text-nav" aria-hidden title="Admin">AD</span>
              <span className={cx('flex-1 text-[13px] font-medium text-white/90', fade, collapsed && 'lg:hidden')}>Admin</span>
              <button
                type="button"
                onClick={onSignOut}
                className="grid size-8 shrink-0 place-items-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-brand-bright"
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>
    </>
  )
}

/** The "Main line" card: whether the live feed is up and how many calls are in progress. */
function LineStatus({ snapshot, status, fade, collapsed }: {
  snapshot: LiveSnapshot | null; status: StreamStatus; fade: string; collapsed: boolean
}) {
  let dot = 'bg-white/40'
  let text = 'Connecting…'
  let ok = false
  if (status === 'reconnecting') {
    dot = 'bg-amber-400'
    text = 'Reconnecting…'
  } else if (snapshot && !snapshot.configured) {
    text = 'LiveKit not configured'
  } else if (snapshot?.error) {
    dot = 'bg-amber-400'
    text = 'Live feed unavailable'
  } else if (snapshot) {
    const n = snapshot.calls.length
    ok = true
    dot = 'bg-brand-bright'
    text = n === 0 ? 'Answering · no calls live' : `Answering · ${n} call${n === 1 ? '' : 's'} live`
  }
  return (
    <div
      role="status"
      aria-live="polite"
      title={collapsed ? `Main line: ${text}` : undefined}
      className={cx(
        'flex items-center gap-3 rounded-xl px-3.5 py-3 ring-1 transition-colors duration-300',
        collapsed ? 'bg-white/[0.07] ring-white/[0.06] lg:bg-transparent lg:ring-transparent' : 'bg-white/[0.07] ring-white/[0.06]',
      )}
    >
      <span className="relative flex size-2.5 shrink-0" aria-hidden>
        {ok && <span className="absolute inset-0 animate-ping rounded-full bg-brand-bright/60 motion-reduce:hidden" />}
        <span className={cx('relative size-2.5 rounded-full', dot)} />
      </span>
      <span className={cx('min-w-0', fade)}>
        <span className="block text-[13px] font-semibold text-white">Main line</span>
        <span className="block truncate text-xs text-white/60">{text}</span>
      </span>
    </div>
  )
}
