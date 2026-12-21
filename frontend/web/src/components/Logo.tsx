import { useId } from 'react'

// Pixel heart [column, row, opacity] on a 5×6 grid, fading in from the top. Keep public/favicon.svg in step.
const PIXELS: [number, number, number][] = [
  [0, 0, 0.35], [4, 0, 0.35], [0, 1, 0.5], [1, 1, 0.3], [3, 1, 0.4], [4, 1, 0.5],
  [0, 2, 0.62], [1, 2, 0.55], [2, 2, 0.5], [3, 2, 0.55], [4, 2, 0.62], [0, 3, 0.88],
  [1, 3, 0.85], [2, 3, 0.82], [3, 3, 0.85], [4, 3, 0.88], [1, 4, 0.96], [2, 4, 0.96],
  [3, 4, 0.96], [2, 5, 1],
]
const CELL = 3.4
const X0 = 7.5
const Y0 = 5.8

/** The Loriva AI mark: a white pixel heart on a green tile lit from the top-right. */
export function LorivaMark({ className = 'size-9' }: { className?: string }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <defs>
        <linearGradient id={`${id}a`} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor="#0A765D" />
          <stop offset="1" stopColor="#22B38A" />
        </linearGradient>
        <radialGradient id={`${id}b`} cx="0.92" cy="0.2" r="0.78">
          <stop offset="0" stopColor="#B6F8A2" />
          <stop offset="1" stopColor="#B6F8A2" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}c`} cx="1" cy="1" r="0.5">
          <stop offset="0" stopColor="#fff" stopOpacity="0.95" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="32" height="32" rx="7.5" fill={`url(#${id}a)`} />
      <rect width="32" height="32" rx="7.5" fill={`url(#${id}b)`} />
      <rect width="32" height="32" rx="7.5" fill={`url(#${id}c)`} />
      <g shapeRendering="crispEdges">
        {PIXELS.map(([c, r, o]) => (
          <rect key={`${c}-${r}`} x={X0 + c * CELL} y={Y0 + r * CELL} width={CELL} height={CELL} fill="#fff" fillOpacity={o} />
        ))}
      </g>
    </svg>
  )
}

export function Wordmark({ tone = 'light', collapsed = false }: { tone?: 'light' | 'dark'; collapsed?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <LorivaMark className="size-9 shrink-0" />
      <span
        className={[
          'text-[17px] font-semibold tracking-[-0.02em] whitespace-nowrap transition-opacity duration-200',
          tone === 'light' ? 'text-white' : 'text-ink',
          collapsed ? 'opacity-0' : 'opacity-100',
        ].join(' ')}
      >
        Loriva AI
      </span>
    </span>
  )
}
