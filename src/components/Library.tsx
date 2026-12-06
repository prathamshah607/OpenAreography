import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  libraryFromHash,
  loadManifest,
  loadSearchIndex,
  loadShelf,
  rowIndex,
  search,
  thumbUrl,
  type Manifest,
  type Row,
  type SearchIndex,
  type ShelfData,
  type ShelfInfo,
} from '../library/data'
import { loadArticle, wikiUrl, type Article } from '../places/wiki'
import { ArticleView } from './ArticleView'
import { useLoad, useStored } from './hooks'
import { IconBook, IconCheck, IconChevron, IconClose, IconCollapse, IconExpand, IconExternal, IconGlobe, IconLink, IconSearch } from './Icons'
import { Lightbox } from './Lightbox'

const ROW_H = 62
const HEAD_H = 38
/** articles worth opening the library on, shown when they are in the index */
const STARTS = ['Mars', 'Olympus Mons', 'Valles Marineris', 'Phobos (moon)', 'Curiosity (rover)', 'Water on Mars', 'Life on Mars', 'Mars Reconnaissance Orbiter']

type View = { k: 'home' } | { k: 'shelf'; id: string }

type Item = { k: 'head'; title: string; count: number } | { k: 'row'; row: Row; note?: string }

const hashFor = (title: string) => `#lib=${encodeURIComponent(title.replace(/ /g, '_'))}`

export function Library({
  start,
  wide,
  onWide,
  resolve,
  onShowPlace,
  onClose,
  paused,
}: {
  /** an article to open straight into (deep link) */
  start: string
  wide: boolean
  onWide: (w: boolean) => void
  /** Wikipedia title → gazetteer id, so places on the globe keep their link */
  resolve: (title: string) => string | undefined
  onShowPlace: (id: string) => void
  onClose: () => void
  /** another overlay owns Escape */
  paused: boolean
}) {
  const manifest = useLoad<Manifest>('lib:manifest', loadManifest)
  const index = useLoad<SearchIndex>('lib:search', loadSearchIndex)
  const [view, setView] = useState<View>({ k: 'home' })
  const [stack, setStack] = useState<string[]>(start ? [start] : [])
  const [q, setQ] = useState('')
  const [recent, setRecent] = useStored<string[]>('mx.lib.recent', [])
  const reading = stack.length ? stack[stack.length - 1] : null

  const shelfOf = useMemo(() => new Map(index.data?.map(([t, s]) => [t, s])), [index.data])
  const known = useCallback((t: string) => shelfOf.has(t), [shelfOf])

  const open = useCallback((title: string) => setStack((s) => (s[s.length - 1] === title ? s : [...s, title])), [])
  const back = useCallback(() => {
    if (stack.length) setStack((s) => s.slice(0, -1))
    else if (view.k === 'shelf') setView({ k: 'home' })
    else onClose()
  }, [stack.length, view.k, onClose])

  useEffect(() => {
    if (!reading) return
    setRecent((r) => [reading, ...r.filter((x) => x !== reading)].slice(0, 8))
  }, [reading, setRecent])

  // the address bar follows the article being read
  useEffect(() => {
    history.replaceState(null, '', reading ? hashFor(reading) : '#lib')
  }, [reading])
  useEffect(
    () => () => {
      if (libraryFromHash(location.hash) !== null) history.replaceState(null, '', location.pathname + location.search)
    },
    [],
  )

  useEffect(() => {
    if (paused) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const el = document.activeElement
      if (el instanceof HTMLInputElement && el.value) {
        el.value = ''
        el.dispatchEvent(new Event('input', { bubbles: true }))
        setQ('')
        return
      }
      back()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [back, paused])

  const shelves = manifest.data?.shelves
  const shelf = view.k === 'shelf' ? shelves?.find((s) => s.id === view.id) : undefined

  const randomArticle = () => {
    const all = index.data
    if (all?.length) open(all[Math.floor(Math.random() * all.length)][0])
  }

  const title = reading ? 'Article' : shelf ? shelf.title : 'Library'
  const sub = reading
    ? null
    : shelf
      ? `${shelf.count.toLocaleString()} articles`
      : manifest.data
        ? `${manifest.data.total.toLocaleString()} Wikipedia articles on Mars`
        : 'Loading the index…'

  return (
    <article className={`panel lib ${wide ? 'wide' : ''}`}>
      <header className="lib-top">
        {(reading || shelf) && (
          <button className="icon-btn" onClick={back} title="Back (Esc)">
            <IconChevron dir="left" />
          </button>
        )}
        {!reading && (
          <div className="lib-title">
            <h2>
              {!shelf && <IconBook size={17} />}
              {title}
            </h2>
            {sub && <small>{sub}</small>}
          </div>
        )}
        {reading && <div className="lib-title crumb">{<Crumb title={reading} shelves={shelves} shelfOf={shelfOf} />}</div>}
        <div className="lib-tools">
          <button className="icon-btn" onClick={() => onWide(!wide)} title={wide ? 'Narrow panel' : 'Widen panel for reading'}>
            {wide ? <IconCollapse /> : <IconExpand />}
          </button>
          <button className="icon-btn" onClick={onClose} title="Close library">
            <IconClose />
          </button>
        </div>
      </header>

      {reading ? (
        <Reader
          key={reading}
          title={reading}
          shelves={shelves}
          shelfOf={shelfOf}
          known={known}
          resolve={resolve}
          onOpen={open}
          onShowPlace={onShowPlace}
        />
      ) : shelf ? (
        <ShelfView key={shelf.id} shelf={shelf} onOpen={open} onShowPlace={onShowPlace} />
      ) : (
        <Home
          shelves={shelves}
          index={index.data}
          error={manifest.error}
          q={q}
          onQ={setQ}
          recent={recent}
          known={known}
          onShelf={(id) => setView({ k: 'shelf', id })}
          onOpen={open}
          onRandom={randomArticle}
          onShowPlace={onShowPlace}
        />
      )}
    </article>
  )
}

// ───────── home ─────────

function Home({
  shelves,
  index,
  error,
  q,
  onQ,
  recent,
  known,
  onShelf,
  onOpen,
  onRandom,
  onShowPlace,
}: {
  shelves: ShelfInfo[] | undefined
  index: SearchIndex | undefined
  error: string | undefined
  q: string
  onQ: (q: string) => void
  recent: string[]
  known: (t: string) => boolean
  onShelf: (id: string) => void
  onOpen: (title: string) => void
  onRandom: () => void
  onShowPlace: (id: string) => void
}) {
  const dq = useDeferredValue(q)
  const searching = q.trim().length > 0
  return (
    <>
      <div className="lib-bar">
        <label className="lib-search">
          <IconSearch size={14} />
          <input value={q} onChange={(e) => onQ(e.target.value)} placeholder="Search every article…" spellCheck={false} autoFocus />
          {q && (
            <button onClick={() => onQ('')} title="Clear" aria-label="Clear">
              <IconClose size={12} />
            </button>
          )}
        </label>
      </div>
      {searching ? (
        <Results q={dq} index={index} shelves={shelves} onOpen={onOpen} onShowPlace={onShowPlace} />
      ) : (
        <div className="lib-home">
          {error && <div className="notice">Could not load the library: {error}</div>}

          {STARTS.some(known) && (
            <section>
              <h3 className="lib-label">Start with</h3>
              <div className="lib-chips">
                {STARTS.filter(known).map((t) => (
                  <button key={t} onClick={() => onOpen(t)}>
                    {t.replace(/ \((moon|rover)\)$/, '')}
                  </button>
                ))}
                <button className="rand" onClick={onRandom} disabled={!index}>
                  Surprise me
                </button>
              </div>
            </section>
          )}

          {recent.length > 0 && (
            <section>
              <h3 className="lib-label">Recently read</h3>
              <div className="lib-chips">
                {recent.map((t) => (
                  <button key={t} onClick={() => onOpen(t)}>
                    {t}
                  </button>
                ))}
              </div>
            </section>
          )}

          <section>
            <h3 className="lib-label">Shelves</h3>
            <ol className="lib-shelves">
              {shelves
                ? shelves.map((s, i) => (
                    <li key={s.id}>
                      <button onClick={() => onShelf(s.id)}>
                        <span className="no num">{String(i + 1).padStart(2, '0')}</span>
                        <span className="body">
                          <b>{s.title}</b>
                          <small>{s.blurb}</small>
                        </span>
                        <span className="n num">{s.count.toLocaleString()}</span>
                        <IconChevron size={13} />
                      </button>
                    </li>
                  ))
                : Array.from({ length: 8 }, (_, i) => <li key={i} className="skel" />)}
            </ol>
          </section>

          <p className="lib-note">
            Titles, descriptions and pictures come from English Wikipedia; each article is fetched in full when you open it. Text is CC BY-SA 4.0.
          </p>
        </div>
      )}
    </>
  )
}

// ───────── search results ─────────

function Results({
  q,
  index,
  shelves,
  onOpen,
  onShowPlace,
}: {
  q: string
  index: SearchIndex | undefined
  shelves: ShelfInfo[] | undefined
  onOpen: (title: string) => void
  onShowPlace: (id: string) => void
}) {
  const hits = useMemo(() => (index ? search(index, q) : []), [index, q])
  // search.json holds titles only: pull in the shelves the hits live on for descriptions and pictures
  const [loaded, setLoaded] = useState<Record<string, ShelfData>>({})
  useEffect(() => {
    if (!shelves) return
    for (const id of new Set(hits.map((h) => shelves[h.shelf]?.id))) {
      if (id && !loaded[id]) loadShelf(id).then((d) => setLoaded((l) => ({ ...l, [id]: d })), () => {})
    }
  }, [hits, shelves, loaded])

  const items = useMemo<Item[]>(
    () =>
      hits.map((h) => {
        const sh = shelves?.[h.shelf]
        const d = sh && loaded[sh.id]
        const hit = d ? rowIndex(d).get(h.title) : undefined
        return { k: 'row', row: hit?.row ?? [h.title, '', '', ''], note: [sh?.title, hit?.sub && hit.sub !== 'Overview' ? hit.sub : ''].filter(Boolean).join(' · ') }
      }),
    [hits, shelves, loaded],
  )

  if (!index) return <div className="lib-empty">Loading the index…</div>
  if (!items.length) return <div className="lib-empty">No article title contains “{q.trim()}”.</div>
  return (
    <>
      <div className="lib-count num">{items.length >= 120 ? 'First 120 matches' : `${items.length} match${items.length === 1 ? '' : 'es'}`}</div>
      <VList items={items} onOpen={onOpen} onShowPlace={onShowPlace} />
    </>
  )
}

// ───────── a shelf ─────────

function ShelfView({ shelf, onOpen, onShowPlace }: { shelf: ShelfInfo; onOpen: (t: string) => void; onShowPlace: (id: string) => void }) {
  const data = useLoad<ShelfData>(`lib:shelf:${shelf.id}`, () => loadShelf(shelf.id))
  const [filter, setFilter] = useState('')
  const df = useDeferredValue(filter).trim().toLowerCase()
  const [jump, setJump] = useState<{ index: number; n: number }>()

  const { items, heads } = useMemo(() => {
    const out: Item[] = []
    const heads = new Map<string, number>()
    const subs = data.data?.subs ?? []
    for (const s of subs) {
      const rows = df ? s.rows.filter((r) => r[0].toLowerCase().includes(df) || r[1].toLowerCase().includes(df)) : s.rows
      if (!rows.length) continue
      if (subs.length > 1) {
        heads.set(s.title, out.length)
        out.push({ k: 'head', title: s.title, count: rows.length })
      }
      for (const row of rows) out.push({ k: 'row', row })
    }
    return { items: out, heads }
  }, [data.data, df])

  const subs = data.data?.subs ?? []
  return (
    <>
      <div className="lib-bar">
        <label className="lib-search">
          <IconSearch size={14} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`Filter ${shelf.title.toLowerCase()}…`} spellCheck={false} />
          {filter && (
            <button onClick={() => setFilter('')} title="Clear" aria-label="Clear">
              <IconClose size={12} />
            </button>
          )}
        </label>
        {!df && subs.length > 1 && (
          <div className="lib-subs">
            {subs.map((s) => (
              <button key={s.title} onClick={() => setJump({ index: heads.get(s.title) ?? 0, n: (jump?.n ?? 0) + 1 })}>
                {s.title}
                <span className="num">{s.count.toLocaleString()}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {data.loading && <div className="lib-empty">Loading {shelf.title.toLowerCase()}…</div>}
      {data.error && <div className="lib-empty">Could not load this shelf: {data.error}</div>}
      {data.data && !items.length && <div className="lib-empty">Nothing here matches “{filter.trim()}”.</div>}
      {items.length > 0 && <VList items={items} jump={jump} onOpen={onOpen} onShowPlace={onShowPlace} />}
    </>
  )
}

// ───────── windowed list ─────────

function VList({
  items,
  jump,
  onOpen,
  onShowPlace,
}: {
  items: Item[]
  jump?: { index: number; n: number }
  onOpen: (t: string) => void
  onShowPlace: (id: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, h: 640 })
  const frame = useRef(0)

  const offs = useMemo(() => {
    const o = new Float64Array(items.length + 1)
    for (let i = 0; i < items.length; i++) o[i + 1] = o[i] + (items[i].k === 'head' ? HEAD_H : ROW_H)
    return o
  }, [items])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setView((v) => ({ ...v, h: el.clientHeight })))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // a new list starts at the top
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.scrollTop = 0
    setView((v) => ({ ...v, top: 0 }))
  }, [items])

  useEffect(() => {
    if (jump) ref.current?.scrollTo({ top: offs[jump.index], behavior: 'smooth' })
    // only a new jump request scrolls
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump])

  const onScroll = () => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => setView((v) => ({ ...v, top: ref.current?.scrollTop ?? 0 })))
  }

  // first item whose bottom edge is below the viewport top
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offs[mid + 1] <= view.top) lo = mid + 1
    else hi = mid
  }
  const first = Math.max(0, lo - 4)
  const out: ReactNode[] = []
  for (let i = first; i < items.length && offs[i] < view.top + view.h + ROW_H * 4; i++) {
    const it = items[i]
    out.push(
      <div key={it.k === 'head' ? `h:${it.title}` : it.row[0]} className="vrow" style={{ transform: `translateY(${offs[i]}px)`, height: it.k === 'head' ? HEAD_H : ROW_H }}>
        {it.k === 'head' ? (
          <div className="lib-head">
            {it.title}
            <span className="num">{it.count.toLocaleString()}</span>
          </div>
        ) : (
          <RowButton row={it.row} note={it.note} onOpen={onOpen} onShowPlace={onShowPlace} />
        )}
      </div>,
    )
  }

  return (
    <div className="vlist" ref={ref} onScroll={onScroll}>
      <div style={{ height: offs[items.length], position: 'relative' }}>{out}</div>
    </div>
  )
}

const RowButton = memo(function RowButton({
  row,
  note,
  onOpen,
  onShowPlace,
}: {
  row: Row
  note?: string
  onOpen: (t: string) => void
  onShowPlace: (id: string) => void
}) {
  const [title, desc, thumb, place] = row
  const [bad, setBad] = useState(false)
  return (
    <div className="lib-row">
      <button className="main" onClick={() => onOpen(title)}>
        <span className={`lib-thumb ${thumb && !bad ? '' : 'none'}`}>
          {thumb && !bad ? <img src={thumbUrl(thumb, 120)} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} /> : title[0]}
        </span>
        <span className="text">
          <b>{title}</b>
          <small>{desc || note || ' '}</small>
          {desc && note && <em>{note}</em>}
        </span>
      </button>
      {place && (
        <button className="lib-pin" onClick={() => onShowPlace(place)} title="Show on the globe" aria-label={`Show ${title} on the globe`}>
          <IconGlobe size={14} />
        </button>
      )}
    </div>
  )
})

// ───────── reading ─────────

function Crumb({ title, shelves, shelfOf }: { title: string; shelves: ShelfInfo[] | undefined; shelfOf: Map<string, number> }) {
  const s = shelfOf.get(title)
  const shelf = s === undefined ? undefined : shelves?.[s]
  return (
    <>
      <small>Library</small>
      <h2>{shelf?.title ?? 'Article'}</h2>
    </>
  )
}

function Reader({
  title,
  shelves,
  shelfOf,
  known,
  resolve,
  onOpen,
  onShowPlace,
}: {
  title: string
  shelves: ShelfInfo[] | undefined
  shelfOf: Map<string, number>
  known: (t: string) => boolean
  resolve: (title: string) => string | undefined
  onOpen: (t: string) => void
  onShowPlace: (id: string) => void
}) {
  const article = useLoad<Article>(`lib:wp:${title}`, () => loadArticle(title, resolve))
  const si = shelfOf.get(title)
  const sh = si === undefined ? undefined : shelves?.[si]
  const shelf = useLoad<ShelfData>(sh ? `lib:shelf:${sh.id}` : null, () => loadShelf(sh!.id))
  const meta = shelf.data ? rowIndex(shelf.data).get(title) : undefined
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const a = article.data
  const place = meta?.row[3]
  const copy = async () => {
    await navigator.clipboard?.writeText(`${location.origin}${location.pathname}${location.search}${hashFor(title)}`)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="lib-reader">
      <header className="lib-article-head">
        {meta?.row[2] && <img className="lib-hero" src={thumbUrl(meta.row[2], 250)} alt="" decoding="async" />}
        <div>
          <div className="kicker">
            {sh?.title ?? 'Wikipedia'}
            {meta && meta.sub !== 'Overview' && <span>{meta.sub}</span>}
          </div>
          <h2>{a?.title ?? title}</h2>
          {meta?.row[1] && <p className="lede">{meta.row[1]}</p>}
        </div>
        <div className="actions">
          {place && (
            <button className="btn primary" onClick={() => onShowPlace(place)}>
              <IconGlobe /> Show on globe
            </button>
          )}
          <button className="btn" onClick={copy}>
            {copied ? <IconCheck /> : <IconLink />} {copied ? 'Copied' : 'Copy link'}
          </button>
          <a className="btn" href={wikiUrl(title)} target="_blank" rel="noreferrer">
            Wikipedia <IconExternal size={13} />
          </a>
        </div>
      </header>

      <div className="lib-article">
        {article.loading && (
          <div className="skeleton" aria-busy>
            {Array.from({ length: 14 }, (_, i) => (
              <span key={i} style={{ width: `${i % 5 === 4 ? 55 : 88 + ((i * 37) % 12)}%` }} />
            ))}
          </div>
        )}
        {article.error && (
          <div className="notice">
            Could not load this article ({article.error}).{' '}
            <a href={wikiUrl(title)} target="_blank" rel="noreferrer">
              Read it on Wikipedia
            </a>
            .
          </div>
        )}
        {a && (
          <ArticleView
            a={a}
            known={known}
            onWiki={onOpen}
            onPlace={onShowPlace}
            onFile={setLightbox}
            note="Links to other Mars articles open here; places on the globe fly there; the rest open Wikipedia."
          />
        )}
      </div>
      {lightbox && <Lightbox items={[{ title: lightbox }]} start={0} onClose={() => setLightbox(null)} />}
    </div>
  )
}
