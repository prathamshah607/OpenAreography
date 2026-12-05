import { CATEGORIES, fmtKm, imageUrl, summary, type MarsPlace } from '../places/data'

/** Small preview next to a hovered label. */
export function HoverCard({ place: p, x, y }: { place: MarsPlace; x: number; y: number }) {
  const img = imageUrl(p)
  const W = 260
  const left = Math.min(x, innerWidth - W - 12)
  const below = y < 200
  return (
    <div
      className={`panel hover-card ${below ? 'below' : ''}`}
      style={{ left, top: below ? y + 26 : y - 8, '--c': CATEGORIES[p.cat].colour } as React.CSSProperties}
    >
      {img && <img src={img} alt="" />}
      <div className="hc-body">
        <div className="hc-name">{p.name}</div>
        <div className="hc-sum">{summary(p)}</div>
        <div className="hc-meta">
          <span className="cat-chip">
            <i />
            {CATEGORIES[p.cat].label}
          </span>
          {p.km != null && <span className="mono">{fmtKm(p.km)}</span>}
          <span className="dim">click to open</span>
        </div>
      </div>
    </div>
  )
}
