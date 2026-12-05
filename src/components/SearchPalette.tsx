import { useEffect, useMemo, useRef, useState } from 'react'
import { SearchIcon } from '../App'
import type { MarsScene } from '../mars/createMarsScene'
import {
  CATEGORIES,
  CATEGORY_ORDER,
  distanceKm,
  fmtKm,
  fmtLatLon,
  summary,
  type Category,
  type MarsPlace,
  type SearchIndex,
} from '../places/data'
import { Thumb } from './PlaceCard'

export function SearchPalette({
  index,
  scene,
  onPick,
  onClose,
}: {
  index: SearchIndex
  scene: MarsScene | null
  onPick: (p: MarsPlace) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [cats, setCats] = useState<Set<Category>>(new Set())
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)

  // where the camera looks from; an empty query lists what's around it
  const here = useMemo(() => {
    const c = scene?.readCamera()
    return c ? { lat: c.lat, lon: c.lon } : undefined
  }, [scene])

  const results = useMemo(() => {
    if (q.trim() || !here) return index.search(q, cats, 50)
    return index
      .search('', cats, 100000)
      .map((p) => ({ p, d: distanceKm(here, p) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 30)
      .map((x) => x.p)
  }, [index, q, cats, here])

  useEffect(() => {
    list.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const pick = (p: MarsPlace | undefined) => {
    if (!p) return
    onPick(p)
    onClose()
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(a + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') {
      pick(results[active])
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
    }
  }

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="panel palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <SearchIcon />
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setActive(0)
            }}
            onKeyDown={onKey}
            placeholder="Search craters, volcanoes, valleys, rovers, people they're named after…"
            spellCheck={false}
          />
          <kbd>esc</kbd>
        </div>
        <div className="chips palette-chips">
          {CATEGORY_ORDER.map((c) => (
            <button
              key={c}
              className={`chip ${cats.has(c) ? 'on' : ''}`}
              style={{ '--c': CATEGORIES[c].colour } as React.CSSProperties}
              onClick={() => {
                setActive(0)
                setCats((s) => {
                  const n = new Set(s)
                  if (n.has(c)) n.delete(c)
                  else n.add(c)
                  return n
                })
              }}
            >
              <i />
              {CATEGORIES[c].plural}
            </button>
          ))}
        </div>
        <div className="palette-caption">
          {q.trim() ? `${results.length === 50 ? '50+' : results.length} matches` : here ? 'Closest to the view' : 'Best known'}
        </div>
        <ul className="results" ref={list}>
          {results.map((p, i) => (
            <li key={p.id}>
              <button
                className={i === active ? 'active' : ''}
                onMouseMove={() => i !== active && setActive(i)}
                onClick={() => pick(p)}
                style={{ '--c': CATEGORIES[p.cat].colour } as React.CSSProperties}
              >
                <Thumb place={p} size={44} />
                <span className="r-main">
                  <span className="r-name">
                    <span>
                      <Highlight text={p.name} q={q} />
                    </span>
                    {p.track && <span className="badge">traverse</span>}
                  </span>
                  <small>{summary(p)}</small>
                </span>
                <span className="r-side mono">
                  {here && !q.trim() ? fmtKm(distanceKm(here, p)) : fmtLatLon(p.lat, p.lon, 1)}
                  {p.km != null && <small>{fmtKm(p.km)}</small>}
                </span>
              </button>
            </li>
          ))}
          {results.length === 0 && <li className="empty">Nothing on Mars by that name.</li>}
        </ul>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> choose
          </span>
          <span>
            <kbd>↵</kbd> fly there
          </span>
          <span className="dim">Data: Wikidata · Wikipedia · Wikimedia Commons</span>
        </div>
      </div>
    </div>
  )
}

function Highlight({ text, q }: { text: string; q: string }) {
  const t = q.trim()
  if (!t) return <>{text}</>
  const i = text.toLowerCase().indexOf(t.toLowerCase())
  if (i < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + t.length)}</mark>
      {text.slice(i + t.length)}
    </>
  )
}
