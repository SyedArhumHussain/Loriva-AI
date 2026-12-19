import { useEffect, useRef, useState } from 'react'
import { CalendarDays, Check, ChevronDown } from 'lucide-react'
import { PRESETS, rangeLabel, todayYmd, type DateRange } from '../lib/range'
import { cx } from './ui'

export function RangePicker({ value, onChange }: { value: DateRange; onChange: (r: DateRange) => void }) {
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState(value.kind === 'custom' ? value.from : todayYmd(new Date(Date.now() - 6 * 864e5)))
  const [to, setTo] = useState(value.kind === 'custom' ? value.to : todayYmd())
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const customInvalid = !from || !to || from > to || to > todayYmd()
  const spanDays = from && to ? (new Date(to).getTime() - new Date(from).getTime()) / 864e5 + 1 : 0

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-10 items-center gap-2 rounded-xl bg-well px-3.5 text-[13px] font-medium text-ink transition-colors hover:bg-[#e2e2e5] focus-visible:outline-2 focus-visible:outline-brand"
      >
        <CalendarDays className="size-4" aria-hidden />
        {rangeLabel(value)}
        <ChevronDown className={cx('size-3.5 text-ink-2 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div role="dialog" aria-label="Date range" className="fade-up absolute right-0 z-30 mt-2 w-72 rounded-2xl border border-line bg-surface p-2 shadow-xl">
          <ul>
            {PRESETS.map((p) => {
              const active = value.kind === 'preset' && value.preset === p.key
              return (
                <li key={p.key}>
                  <button
                    type="button"
                    onClick={() => { onChange({ kind: 'preset', preset: p.key }); setOpen(false) }}
                    className={cx('flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[13px] hover:bg-canvas', active && 'font-medium')}
                  >
                    {p.label}
                    {active && <Check className="size-4 text-brand" aria-hidden />}
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="mt-1 border-t border-line px-3 pt-3 pb-2">
            <p className="mb-2 text-xs font-medium text-ink-2">Custom range</p>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-ink-3">
                From
                <input type="date" value={from} max={to || todayYmd()} onChange={(e) => setFrom(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-line px-2 py-1.5 text-[13px] text-ink" />
              </label>
              <label className="text-[11px] text-ink-3">
                To
                <input type="date" value={to} min={from} max={todayYmd()} onChange={(e) => setTo(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-line px-2 py-1.5 text-[13px] text-ink" />
              </label>
            </div>
            {spanDays > 366 && <p className="mt-2 text-xs text-bad">Pick 366 days or fewer.</p>}
            <button
              type="button"
              disabled={customInvalid || spanDays > 366}
              onClick={() => { onChange({ kind: 'custom', from, to }); setOpen(false) }}
              className="mt-3 h-9 w-full rounded-lg bg-ink text-[13px] font-medium text-white hover:bg-black disabled:cursor-not-allowed disabled:opacity-40"
            >
              Apply range
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
