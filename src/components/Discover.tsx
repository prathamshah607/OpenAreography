import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CATEGORIES, imageUrl, type MarsPlace } from '../places/data'
import { ControlsHint } from './ControlsHint'
import { useStored } from './hooks'
import { IconChevron, IconPause, IconPlay, IconRover } from './Icons'

const BATCH = 20

function shuffled<T>(a: T[]): T[] {
  const r = a.slice()
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[r[i], r[j]] = [r[j], r[i]]
  }
  return r
}

/**
 * A strip of the best-documented places along the bottom, with an autoplay tour.
 * After the fixed list it keeps going: each time the end comes near, 20 more
 * places are drawn at random from `pool`, without repeats until it runs dry.
 */
export function Discover({
  places,
  pool,
  selected,
  touring,
  onTour,
  onSelect,
  driving,
  onDrive,
}: {
  places: MarsPlace[]
  pool: MarsPlace[]
  selected: MarsPlace | null
  touring: boolean
  onTour: (on: boolean) => void
  onSelect: (p: MarsPlace) => void
  driving: boolean
  onDrive: (on: boolean) => void
}) {
  const [open, setOpen] = useStored('mx.discover', true)
  const strip = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const [wideLeft, setWideLeft] = useState(false)

  // ── endless strip: the fixed list, then random batches ──
  const [extra, setExtra] = useState<MarsPlace[]>([])
  const deck = useRef<MarsPlace[]>([])
  useEffect(() => {
    setExtra([])
    deck.current = []
  }, [places, pool])
  const more = useCallback(() => {
    if (pool.length === 0) return
    const out: MarsPlace[] = []
    while (out.length < BATCH) {
      if (deck.current.length === 0) {
        const fixed = new Set(places.map((p) => p.id))
        const fresh = pool.filter((p) => !fixed.has(p.id))
        deck.current = shuffled(fresh.length ? fresh : pool)
      }
      out.push(deck.current.pop()!)
    }
    setExtra((e) => [...e, ...out])
  }, [places, pool])
  const onScroll = () => {
    const el = strip.current
    if (el && el.scrollLeft + el.clientWidth > el.scrollWidth - 600) more()
  }
  const shown = [...places, ...extra]

  // ── layout: take the full width when the sidebar doesn't reach the strip ──
  useLayoutEffect(() => {
    const me = root.current
    const app = me?.parentElement
    if (!me || !app) return
    let side: Element | null = null
    const ro = new ResizeObserver(() => check())
    const check = () => {
      const s = app.querySelector('aside.sidebar, .sidebar-tab')
      if (s !== side) {
        if (side) ro.unobserve(side)
        side = s
        if (s) ro.observe(s)
      }
      const sr = s?.getBoundingClientRect()
      const bar = me.querySelector('.discover-bar')?.getBoundingClientRect()
      // the cards (not the button bar) decide whether the row can use the full width
      const cardsTop = (me.querySelector('.discover-strip') ?? me.querySelector('.controls-hint'))?.getBoundingClientRect().top ?? me.getBoundingClientRect().bottom
      const clear = !sr || sr.bottom + 8 <= cardsTop
      setWideLeft(clear)
      // the bar slides right of the sidebar only if the sidebar actually reaches it
      const indent = clear && sr && bar && sr.bottom + 8 > bar.top ? sr.right + 12 - 12 : 0
      me.style.setProperty('--bar-indent', `${indent}px`)
    }
    ro.observe(me)
    const mo = new MutationObserver(check)
    mo.observe(app, { childList: true })
    addEventListener('resize', check)
    check()
    return () => {
      ro.disconnect()
      mo.disconnect()
      removeEventListener('resize', check)
    }
  }, [])

  useEffect(() => {
    if (!selected) return
    strip.current
      ?.querySelector<HTMLElement>(`[data-id="${selected.id}"]`)
      ?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
  }, [selected])

  // the strip makes way for the drive HUD
  const showStrip = open && !driving && places.length > 0

  return (
    <div ref={root} className={`discover ${showStrip ? 'open' : ''} ${wideLeft ? 'wide-left' : ''}`}>
      <div className="discover-bar">
        <button className="discover-toggle" onClick={() => setOpen(!open)}>
          <IconChevron size={12} dir={open ? 'down' : 'up'} /> Discover
        </button>
        <button
          className={`tour-btn ${touring ? 'on' : ''}`}
          onClick={() => onTour(!touring)}
          title="Tour (T)"
          disabled={places.length === 0}
        >
          {touring ? <IconPause size={12} /> : <IconPlay size={12} />} {touring ? 'Pause tour' : 'Tour'}
        </button>
        <button
          className={`drive-btn ${driving ? 'on' : ''}`}
          onClick={() => onDrive(!driving)}
          title="Drive the Curiosity rover from the centre of the view"
        >
          <IconRover size={13} /> {driving ? 'Park' : 'Drive'}
        </button>
        {showStrip && (
          <span className="discover-nav">
            <button onClick={() => strip.current?.scrollBy({ left: -600, behavior: 'smooth' })} title="Scroll left">
              <IconChevron dir="left" size={14} />
            </button>
            <button
              onClick={() => {
                onScroll()
                strip.current?.scrollBy({ left: 600, behavior: 'smooth' })
              }}
              title="Scroll right"
            >
              <IconChevron size={14} />
            </button>
          </span>
        )}
      </div>
      {showStrip && (
        <div className="discover-strip" ref={strip} onScroll={onScroll}>
          {shown.map((p, i) => (
            <button
              key={i < places.length ? p.id : `${p.id}~${i}`}
              data-id={p.id}
              className={`d-card ${p.id === selected?.id ? 'active' : ''} ${touring && p.id === selected?.id ? 'touring' : ''}`}
              style={{ '--c': CATEGORIES[p.cat].colour } as React.CSSProperties}
              onClick={() => onSelect(p)}
            >
              <img src={imageUrl(p)} alt="" loading="lazy" />
              <span className="d-shade" />
              <span className="d-text">
                <span className="d-cat">
                  <i />
                  {CATEGORIES[p.cat].label}
                </span>
                <span className="d-name">{p.name}</span>
              </span>
              {touring && p.id === selected?.id && <span className="d-progress" />}
            </button>
          ))}
        </div>
      )}
      {!driving && <ControlsHint />}
    </div>
  )
}
