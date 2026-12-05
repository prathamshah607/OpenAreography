import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { MarsScene } from '../mars/createMarsScene'
import {
  bearing,
  CATEGORIES,
  compassPoint,
  distanceKm,
  fmtKm,
  fmtLatLon,
  fmtMetres,
  imageUrl,
  nearest,
  summary,
  type MarsPlace,
} from '../places/data'
import {
  hostOf,
  loadArticle,
  loadGallery,
  loadIdentifiers,
  loadMore,
  wikiUrl,
  type Article,
  type Gallery,
  type Identifiers,
  type RefLink,
} from '../places/wiki'
import { IconCheck, IconClose, IconCollapse, IconExpand, IconExternal, IconFly, IconLink } from './Icons'
import { Lightbox, type LightboxItem } from './Lightbox'

type Tab = 'overview' | 'article' | 'gallery' | 'links'

/**
 * Load something keyed by `key` (null: nothing to load). Results for an old key
 * are ignored, and loading is derived from whether the result matches the key.
 */
function useLoad<T>(key: string | null, load: () => Promise<T>) {
  const [s, setS] = useState<{ key: string; data?: T; error?: string } | null>(null)
  useEffect(() => {
    if (key === null) return
    let live = true
    load().then(
      (data) => live && setS({ key, data }),
      (e) => live && setS({ key, error: String(e?.message ?? e) }),
    )
    return () => {
      live = false
    }
    // the key names what load() fetches
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const cur = s && s.key === key ? s : null
  return { data: cur?.data, error: cur?.error, loading: key !== null && !cur }
}

export function PlaceCard({
  place: p,
  places,
  scene,
  wide,
  onWide,
  resolve,
  onSelect,
  onFly,
  onClose,
}: {
  place: MarsPlace
  places: MarsPlace[]
  scene: MarsScene | null
  wide: boolean
  onWide: (w: boolean) => void
  /** Wikipedia title → gazetteer id, for in-app links */
  resolve: (title: string) => string | undefined
  onSelect: (p: MarsPlace) => void
  onFly: () => void
  onClose: () => void
}) {
  const cat = CATEGORIES[p.cat]
  const [tab, setTab] = useState<Tab>('overview')
  const [elev, setElev] = useState<number | undefined | null>(null)
  const [copied, setCopied] = useState(false)
  const [imgLoaded, setImgLoaded] = useState(false)
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; index: number } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const scroller = useRef<HTMLElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    scene?.sampleElevation(p.lat, p.lon).then((h) => live && setElev(h))
    return () => {
      live = false
    }
  }, [scene, p])

  // ── on-demand encyclopedia data ──
  const article = useLoad<Article>(p.wiki ? `wp:${p.wiki}` : null, () => loadArticle(p.wiki!, resolve))
  const ids = useLoad<Identifiers>(`wd:${p.id}`, () => loadIdentifiers(p.id))
  // the gallery starts from the Commons category Wikidata names, so it waits for that
  const gal = useLoad<Gallery>(ids.loading ? null : `gal:${p.id}`, () => loadGallery(p, ids.data?.commonsCategory))
  const [moreGallery, setGallery] = useState<Gallery | null>(null)
  const gallery = moreGallery ?? gal.data ?? null

  const near = useMemo(() => nearest(places, p, 8), [places, p])
  const track = p.track
  const trackKm = useMemo(
    () =>
      track
        ? track.reduce((s, t, i) => (i ? s + distanceKm({ lat: track[i - 1][0], lon: track[i - 1][1] }, { lat: t[0], lon: t[1] }) : 0), 0)
        : 0,
    [track],
  )

  const img = imageUrl(p)
  const tallImg = p.img && p.img.h > p.img.w * 1.1

  const copyLink = async () => {
    await navigator.clipboard?.writeText(`${location.origin}${location.pathname}${location.search}#${p.id}`)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  const show = (t: Tab) => {
    setTab(t)
    // bring the tab bar to the top so the new content starts in view
    const s = scroller.current
    const bar = tabsRef.current
    if (s && bar && s.scrollTop > bar.offsetTop) s.scrollTo({ top: bar.offsetTop })
  }

  const openFile = useCallback((title: string) => setLightbox({ items: [{ title }], index: 0 }), [])
  const openPlace = useCallback(
    (id: string) => {
      const q = places.find((x) => x.id === id)
      if (q) onSelect(q)
    },
    [places, onSelect],
  )

  const links = useMemo(() => refLinks(p, ids.data, gallery), [p, ids.data, gallery])
  const linkCount = links.length + (article.data?.external.length ?? 0)

  return (
    <article ref={scroller} className={`panel place-card ${wide ? 'wide' : ''}`} style={{ '--c': cat.colour } as React.CSSProperties}>
      <div className="card-tools">
        <button className="icon-btn" onClick={() => onWide(!wide)} title={wide ? 'Narrow panel' : 'Widen panel for reading'}>
          {wide ? <IconCollapse /> : <IconExpand />}
        </button>
        <button className="icon-btn" onClick={onClose} title="Close (Esc)">
          <IconClose />
        </button>
      </div>

      {img && (
        <figure className="hero">
          <img
            src={img}
            alt=""
            className={imgLoaded ? 'loaded' : ''}
            onLoad={() => setImgLoaded(true)}
            onClick={() => p.img && openFile(p.img.file.startsWith('File:') ? p.img.file : `File:${p.img.file}`)}
            style={tallImg ? { objectPosition: 'center 30%' } : undefined}
          />
          {p.img && (p.img.artist || p.img.license) && (
            <figcaption>
              <a href={p.img.page} target="_blank" rel="noreferrer" title={p.img.file}>
                {[p.img.artist, p.img.license].filter(Boolean).join(' · ')}
              </a>
            </figcaption>
          )}
        </figure>
      )}

      <header className={`card-head ${img ? '' : 'no-img'}`}>
        <div className="kicker">
          <i />
          {cat.label}
          {p.types[0] && p.types[0].replace(/^Mars /, '').toLowerCase() !== cat.label.toLowerCase() && (
            <span>{p.types[0].replace(/^Mars /, '')}</span>
          )}
        </div>
        <h2>{p.name}</h2>
        <p className="lede">{summary(p)}</p>
        <div className="coords num">{fmtLatLon(p.lat, p.lon, 3)}</div>
        <div className="actions">
          <button className="btn primary" onClick={onFly}>
            <IconFly /> Fly to
          </button>
          <button className="btn" onClick={copyLink}>
            {copied ? <IconCheck /> : <IconLink />} {copied ? 'Copied' : 'Copy link'}
          </button>
          {p.wiki && (
            <a className="btn" href={wikiUrl(p.wiki)} target="_blank" rel="noreferrer">
              Wikipedia <IconExternal size={13} />
            </a>
          )}
        </div>
      </header>

      <div className="tabs" ref={tabsRef} role="tablist">
        <TabBtn on={tab === 'overview'} onClick={() => show('overview')}>
          Overview
        </TabBtn>
        <TabBtn on={tab === 'article'} onClick={() => show('article')} disabled={!p.wiki} count={article.loading ? '…' : undefined}>
          Article
        </TabBtn>
        <TabBtn
          on={tab === 'gallery'}
          onClick={() => show('gallery')}
          count={gal.loading || ids.loading ? '…' : gallery ? `${gallery.images.length}${gallery.more ? '+' : ''}` : undefined}
        >
          Gallery
        </TabBtn>
        <TabBtn on={tab === 'links'} onClick={() => show('links')} count={ids.loading ? '…' : String(linkCount)}>
          Links
        </TabBtn>
      </div>

      <div className="card-body">
        {(tab === 'overview' || (tab === 'article' && !p.wiki)) && (
          <Overview
            p={p}
            elev={elev}
            trackKm={trackKm}
            near={near}
            scene={scene}
            onSelect={onSelect}
            onArticle={p.wiki ? () => show('article') : undefined}
          />
        )}

        {tab === 'article' && p.wiki && (
          <>
            {article.loading && <Skeleton lines={14} />}
            {article.error && (
              <Notice>
                Could not load the article: {article.error}.{' '}
                <a href={wikiUrl(p.wiki)} target="_blank" rel="noreferrer">
                  Read it on Wikipedia
                </a>
              </Notice>
            )}
            {article.data && <ArticleView a={article.data} onPlace={openPlace} onFile={openFile} />}
          </>
        )}

        {tab === 'gallery' && (
          <>
            {(gal.loading || ids.loading) && <div className="gallery-grid">{Array.from({ length: 9 }, (_, i) => <span key={i} className="tile skel" />)}</div>}
            {gal.error && <Notice>Could not reach Wikimedia Commons: {gal.error}</Notice>}
            {gallery && gallery.images.length === 0 && (
              <Notice>
                No images found on Wikimedia Commons.{' '}
                <a href={gallery.source.url} target="_blank" rel="noreferrer">
                  Search Commons
                </a>
              </Notice>
            )}
            {gallery && gallery.images.length > 0 && (
              <>
                <div className="sub-head">
                  <span>
                    {gallery.images.length}
                    {gallery.more ? '+' : ''} images · {gallery.source.kind === 'category' ? 'from ' : 'search for '}
                    <a href={gallery.source.url} target="_blank" rel="noreferrer">
                      {gallery.source.label}
                    </a>
                  </span>
                  <span className="dim">Wikimedia Commons</span>
                </div>
                <div className="gallery-grid">
                  {gallery.images.map((g, i) => (
                    <button
                      key={g.title}
                      className="tile"
                      title={g.title.replace(/^File:/, '')}
                      onClick={() => setLightbox({ items: gallery.images, index: i })}
                    >
                      <img src={g.thumb} alt={g.description ?? ''} loading="lazy" />
                    </button>
                  ))}
                </div>
                {gallery.more && (
                  <button
                    className="btn more"
                    disabled={loadingMore}
                    onClick={async () => {
                      setLoadingMore(true)
                      try {
                        setGallery(await loadMore(gallery))
                      } finally {
                        setLoadingMore(false)
                      }
                    }}
                  >
                    {loadingMore ? 'Loading…' : 'Load more'}
                  </button>
                )}
                {gallery.source.kind === 'search' && (
                  <p className="fine">Search results may include images of other features with a similar name.</p>
                )}
              </>
            )}
          </>
        )}

        {tab === 'links' && <Links links={links} article={article.data} loading={ids.loading || article.loading} />}
      </div>

      {lightbox && <Lightbox items={lightbox.items} start={lightbox.index} onClose={() => setLightbox(null)} />}
    </article>
  )
}

function TabBtn({ on, onClick, disabled, count, children }: { on: boolean; onClick: () => void; disabled?: boolean; count?: string; children: ReactNode }) {
  return (
    <button role="tab" aria-selected={on} className={on ? 'on' : ''} onClick={onClick} disabled={disabled}>
      {children}
      {count && <span className="count num">{count}</span>}
    </button>
  )
}

// ───────── overview ─────────

function Overview({
  p,
  elev,
  trackKm,
  near,
  scene,
  onSelect,
  onArticle,
}: {
  p: MarsPlace
  elev: number | undefined | null
  trackKm: number
  near: { p: MarsPlace; d: number }[]
  scene: MarsScene | null
  onSelect: (p: MarsPlace) => void
  onArticle?: () => void
}) {
  const paras = p.text?.split('\n\n') ?? []
  const track = p.track
  return (
    <>
      <dl className="facts">
        {p.km != null && <Fact label={p.cat === 'crater' ? 'Diameter' : 'Extent'} value={fmtKm(p.km)} />}
        <Fact label="Elevation" value={elev === null ? '…' : elev === undefined ? '–' : fmtMetres(elev)} hint="MOLA, relative to the Mars datum" />
        <Fact label="Latitude" value={`${Math.abs(p.lat).toFixed(3)}° ${p.lat >= 0 ? 'N' : 'S'}`} />
        <Fact label="Longitude" value={`${Math.abs(p.lon).toFixed(3)}° ${p.lon >= 0 ? 'E' : 'W'}`} />
        {p.named && <Fact label="Named after" value={p.named} hint={p.namedDesc} wide={p.named.length > 18} />}
        {p.part && <Fact label="Part of" value={p.part} wide={p.part.length > 18} />}
        {p.date && <Fact label={p.cat === 'spacecraft' ? 'Date' : 'Discovered'} value={p.date} />}
        {track && <Fact label="Traverse" value={`${fmtKm(trackKm)} · ${track.length} fixes`} hint="straight lines between dated positions" />}
        <Fact label="Wikidata" value={p.id} href={`https://www.wikidata.org/wiki/${p.id}`} />
      </dl>

      {paras.length > 0 && (
        <section className="block">
          <h3>Summary</h3>
          <div className="prose">
            {paras.map((t, i) => (
              <p key={i}>{t}</p>
            ))}
          </div>
          <div className="source">
            {onArticle && (
              <button className="link" onClick={onArticle}>
                Read the full article →
              </button>
            )}
            <span className="dim">Wikipedia · CC BY-SA 4.0</span>
          </div>
        </section>
      )}

      {track && (
        <section className="block">
          <h3>Traverse</h3>
          <ol className="track">
            {track.map(([lat, lon, sol, date], i) => (
              <li key={i}>
                <button onClick={() => scene?.flyToPlace({ lat, lon, km: 0.6 })}>
                  <span className="num sol">{sol != null ? `Sol ${sol}` : `#${i + 1}`}</span>
                  <span className="dim">{date}</span>
                  <span className="num dim">{fmtLatLon(lat, lon, 3)}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}

      {near.length > 0 && (
        <section className="block">
          <h3>Nearby</h3>
          <ul className="nearby">
            {near.map(({ p: q, d }) => (
              <li key={q.id}>
                <button onClick={() => onSelect(q)} style={{ '--c': CATEGORIES[q.cat].colour } as React.CSSProperties}>
                  <Thumb place={q} />
                  <span className="nb-name">
                    {q.name}
                    <small>{summary(q)}</small>
                  </span>
                  <span className="nb-dist num">
                    <span className="arrow" style={{ transform: `rotate(${bearing(p, q)}deg)` }}>
                      ↑
                    </span>
                    {fmtKm(d)} {compassPoint(bearing(p, q))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function Fact({ label, value, hint, wide, href }: { label: string; value: string; hint?: string; wide?: boolean; href?: string }) {
  return (
    <div className={`fact ${wide ? 'wide' : ''}`} title={hint}>
      <dt>{label}</dt>
      <dd className="num">
        {href ? (
          <a href={href} target="_blank" rel="noreferrer">
            {value}
          </a>
        ) : (
          value
        )}
      </dd>
      {hint && wide && <dd className="hint">{hint}</dd>}
    </div>
  )
}

// ───────── article ─────────

function ArticleView({ a, onPlace, onFile }: { a: Article; onPlace: (id: string) => void; onFile: (title: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => ({ __html: a.html }), [a.html])

  const jump = (id: string) => {
    const el = ref.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
    if (!el) return
    const det = el.closest('details')
    if (det) det.open = true
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  useEffect(() => {
    const root = ref.current
    if (!root) return
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element).closest<HTMLAnchorElement>('a')
      if (!link || !root.contains(link) || e.ctrlKey || e.metaKey || e.shiftKey) return
      const { anchor, place, file } = link.dataset
      if (anchor) {
        e.preventDefault()
        jump(anchor)
      } else if (place) {
        e.preventDefault()
        onPlace(place)
      } else if (file) {
        e.preventDefault()
        onFile(file)
      }
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  })

  return (
    <>
      {a.sections.length > 1 && (
        <nav className="contents">
          {a.sections.map((s) => (
            <button key={s.id} onClick={() => jump(s.id)}>
              {s.title}
            </button>
          ))}
        </nav>
      )}
      <div className="wiki" ref={ref} dangerouslySetInnerHTML={html} />
      <footer className="attribution">
        Text from the Wikipedia article{' '}
        <a href={a.url} target="_blank" rel="noreferrer">
          “{a.title}”
        </a>{' '}
        (
        <a href={`https://en.wikipedia.org/w/index.php?oldid=${a.revid}`} target="_blank" rel="noreferrer">
          revision {a.revid}
        </a>
        ,{' '}
        <a href={`https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(a.title)}&action=history`} target="_blank" rel="noreferrer">
          authors
        </a>
        ), licensed{' '}
        <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer">
          CC BY-SA 4.0
        </a>
        . Links to places on this map open here; others open Wikipedia.
      </footer>
    </>
  )
}

// ───────── links ─────────

function refLinks(p: MarsPlace, ids: Identifiers | undefined, gallery: Gallery | null): RefLink[] {
  const out: RefLink[] = []
  if (p.wiki) out.push({ label: 'Wikipedia', url: wikiUrl(p.wiki), note: `en.wikipedia.org · ${p.wiki}` })
  out.push({ label: 'Wikidata', url: `https://www.wikidata.org/wiki/${p.id}`, note: `wikidata.org · ${p.id}` })
  if (ids?.commonsCategory) {
    const c = `Category:${ids.commonsCategory}`
    out.push({ label: 'Wikimedia Commons', url: `https://commons.wikimedia.org/wiki/${encodeURIComponent(c.replace(/ /g, '_'))}`, note: c })
  } else if (gallery) out.push({ label: 'Wikimedia Commons', url: gallery.source.url, note: 'image search' })
  return [...out, ...(ids?.links ?? [])]
}

function Links({ links, article, loading }: { links: RefLink[]; article?: Article; loading: boolean }) {
  const main = links.filter((l) => !l.authority)
  const auth = links.filter((l) => l.authority)
  return (
    <>
      <section className="block">
        <h3>Reference</h3>
        <LinkList items={main.map((l) => ({ url: l.url, title: l.label, sub: l.note ?? hostOf(l.url) }))} />
      </section>
      {article && article.external.length > 0 && (
        <section className="block">
          <h3>From the article</h3>
          <LinkList items={article.external.map((l) => ({ url: l.url, title: l.text, sub: l.host }))} />
        </section>
      )}
      {auth.length > 0 && (
        <section className="block">
          <h3>Authority records</h3>
          <LinkList items={auth.map((l) => ({ url: l.url, title: l.label, sub: l.note ?? hostOf(l.url) }))} />
        </section>
      )}
      {loading && <Skeleton lines={3} />}
    </>
  )
}

function LinkList({ items }: { items: { url: string; title: string; sub: string }[] }) {
  return (
    <ul className="link-list">
      {items.map((l) => (
        <li key={l.url}>
          <a href={l.url} target="_blank" rel="noreferrer">
            <span>
              {l.title}
              <small>{l.sub}</small>
            </span>
            <IconExternal size={14} />
          </a>
        </li>
      ))}
    </ul>
  )
}

// ───────── bits ─────────

function Skeleton({ lines }: { lines: number }) {
  return (
    <div className="skeleton" aria-busy>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} style={{ width: `${i % 5 === 4 ? 55 : 88 + ((i * 37) % 12)}%` }} />
      ))}
    </div>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return <div className="notice">{children}</div>
}

export function Thumb({ place, size = 40 }: { place: MarsPlace; size?: number }) {
  const src = imageUrl(place)
  const c = CATEGORIES[place.cat]
  return (
    <span className="thumb" style={{ width: size, height: size, '--c': c.colour } as React.CSSProperties}>
      {src ? <img src={src} alt="" loading="lazy" /> : <span>{c.glyph}</span>}
    </span>
  )
}
