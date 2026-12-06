import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Discover } from './components/Discover'
import { DriveHud } from './components/DriveHud'
import { MoonOrbitHud } from './components/MoonOrbitHud'
import { Library } from './components/Library'
import { libraryFromHash } from './library/data'
import { Intro } from './components/Intro'
import { HoverCard } from './components/HoverCard'
import { MarsGlobe } from './components/MarsGlobe'
import { NavCluster } from './components/NavCluster'
import { PlaceCard } from './components/PlaceCard'
import { SearchPalette } from './components/SearchPalette'
import { Sidebar } from './components/Sidebar'
import { StatusBar } from './components/StatusBar'
import type { MarsScene, MoonName } from './mars/createMarsScene'
import type { PlaceOverlay } from './mars/PlaceOverlay'
import { useStored } from './components/hooks'
import { IconBook, IconChevron, IconSearch } from './components/Icons'
import { buildIndex, CATEGORY_ORDER, loadGazetteer, type Category, type Gazetteer, type MarsPlace } from './places/data'

const TOUR_MS = 14_000

export interface LabelSettings {
  on: boolean
  density: number
  cats: Set<Category>
}

export default function App() {
  const [scene, setScene] = useState<MarsScene | null>(null)
  const [gaz, setGaz] = useState<Gazetteer | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<MarsPlace | null>(null)
  const [hover, setHover] = useState<{ p: MarsPlace; x: number; y: number } | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  /** the Mars library, open on `start` (an article title, or '' for the shelves) */
  const [lib, setLib] = useState<{ start: string; n: number } | null>(() => {
    // open on the library, unless the link names a place or the screen is too narrow to share with the globe
    const article = libraryFromHash(location.hash)
    if (article !== null) return { start: article, n: 1 }
    return location.hash.length > 1 || innerWidth <= 860 ? null : { start: '', n: 1 }
  })
  const [touring, setTouring] = useState(false)
  const [driving, setDriving] = useState(false)
  const [orbiting, setOrbiting] = useState<MoonName | null>(null)
  const [labels, setLabels] = useState<LabelSettings>({ on: true, density: 0.55, cats: new Set(CATEGORY_ORDER) })
  const overlay = useRef<PlaceOverlay | null>(null)
  const globeEl = useRef<HTMLDivElement | null>(null)

  useEffect(() => scene?.drive.onChange((s) => setDriving(s.active)), [scene])
  useEffect(() => scene?.onMoonOrbit(setOrbiting), [scene])
  const setDrive = useCallback(
    (on: boolean) => {
      if (!scene) return
      if (on) {
        setTouring(false)
        scene.orbitMoon(null)
        void scene.drive.start()
      } else scene.drive.stop()
    },
    [scene],
  )

  useEffect(() => {
    loadGazetteer().then(setGaz, (e) => setLoadError(String(e)))
  }, [])

  const index = useMemo(() => (gaz ? buildIndex(gaz.places) : null), [gaz])
  const byId = useMemo(() => new Map(gaz?.places.map((p) => [p.id, p])), [gaz])
  const byWiki = useMemo(() => new Map(gaz?.places.filter((p) => p.wiki).map((p) => [p.wiki!, p.id])), [gaz])
  const wikiTitles = useMemo(() => new Set(byWiki.keys()), [byWiki])
  const resolve = useCallback((title: string) => byWiki.get(title), [byWiki])
  const [wide, setWide] = useStored('mx.card.wide', false)

  // the place card's width drives where the floating controls sit
  useEffect(() => {
    document.body.classList.toggle('card-open', !!selected || !!lib)
    document.body.classList.toggle('card-wide', wide)
  }, [selected, lib, wide])
  const featured = useMemo(
    () => (gaz ? gaz.places.filter((p) => p.img && p.text && p.cat !== 'rock').slice(0, 36) : []),
    [gaz],
  )

  const pool = useMemo(() => (gaz ? gaz.places.filter((p) => p.img && p.cat !== 'rock') : []), [gaz])

  /** Select and frame a place. Anything the user picks goes through here. */
  const go = useCallback(
    (p: MarsPlace | null, opts: { fly?: boolean; fromTour?: boolean } = {}) => {
      if (!opts.fromTour) setTouring(false)
      setSelected(p)
      if (p) setLib(null) // the library and a place card share the right-hand column
      setHover(null)
      history.replaceState(null, '', p ? `#${p.id}` : location.pathname + location.search)
      if (!p || opts.fly === false || !scene) return
      // while driving, picking a place moves the rover there
      if (scene.drive.isActive) void scene.drive.teleport(p.lat, p.lon)
      else void scene.flyToPlace(p)
    },
    [scene],
  )

  const openLibrary = useCallback(
    (start = '') => {
      setSelected(null)
      setHover(null)
      setLib((l) => ({ start, n: (l?.n ?? 0) + 1 }))
    },
    [],
  )
  const showPlace = useCallback((id: string) => byId.has(id) && go(byId.get(id)!), [byId, go])

  // ── overlay: created once the globe and the data both exist ──
  useEffect(() => {
    if (!scene || !gaz || !globeEl.current) return
    const o = scene.attachOverlay(globeEl.current, {
      onSelect: (p) => go(p),
      onHover: (p, at) => setHover(p && at ? { p, ...at } : null),
    })
    o.setPlaces(gaz.places)
    overlay.current = o
    return () => {
      o.destroy()
      overlay.current = null
    }
  }, [scene, gaz, go])

  useEffect(() => {
    const o = overlay.current
    if (!o) return
    o.setVisible(labels.on)
    o.setDensity(labels.density)
    o.setCategories(labels.cats)
  }, [labels, scene, gaz])

  useEffect(() => overlay.current?.setSelected(selected?.id ?? null), [selected, scene, gaz])

  // ── deep link: #Q520 ──
  const linked = useRef(false)
  useEffect(() => {
    if (linked.current || !scene || !gaz) return
    linked.current = true
    const id = location.hash.slice(1)
    const p = byId.get(id)
    if (p) go(p)
  }, [scene, gaz, byId, go])

  // ── tour: step through the featured places ──
  useEffect(() => {
    if (!touring || featured.length === 0) return
    scene?.drive.stop()
    const step = () => {
      const i = selected ? featured.findIndex((f) => f.id === selected.id) : -1
      go(featured[(i + 1) % featured.length], { fromTour: true })
    }
    const t = setTimeout(step, selected && featured.some((f) => f.id === selected.id) ? TOUR_MS : 0)
    return () => clearTimeout(t)
  }, [touring, featured, selected, go, scene])

  // ── keyboard ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault()
        setPaletteOpen(true)
      } else if (e.key === 'Escape') {
        if (paletteOpen) setPaletteOpen(false)
        else if (lib) {
          // the library handles its own Escape (back, then close)
        } else if (scene?.drive.isActive) scene.drive.stop()
        else if (orbiting) scene?.orbitMoon(null)
        else if (selected) go(null, { fly: false })
        setTouring(false)
      } else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'l') setLabels((l) => ({ ...l, on: !l.on }))
        if (e.key === 't') setTouring((t) => !t)
        if (e.key === 'b') {
          if (lib) setLib(null)
          else openLibrary()
        }
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [paletteOpen, selected, go, scene, orbiting, lib, openLibrary])

  const setGlobeEl = useCallback((el: HTMLDivElement | null) => {
    globeEl.current = el
  }, [])

  return (
    <>
      <MarsGlobe onReady={setScene} containerRef={setGlobeEl} />
      <div className="vignette" />
      <Intro />
      <Sidebar
        scene={scene}
        gaz={gaz}
        labels={labels}
        onLabels={setLabels}
        orbiting={orbiting}
      />
      <button className="search-pill" onClick={() => setPaletteOpen(true)} disabled={!gaz}>
        <SearchIcon />
        <span>{gaz ? `Search ${gaz.places.length.toLocaleString()} places and the Mars library` : 'Loading the gazetteer…'}</span>
        <kbd>/</kbd>
      </button>
      <button className={`lib-btn ${lib ? 'on' : ''}`} onClick={() => (lib ? setLib(null) : openLibrary())} title="Mars library (B)">
        <IconBook size={15} />
        <span>Library</span>
        <span className="chev">
          <IconChevron dir="down" size={12} />
        </span>
      </button>
      {selected && (
        <PlaceCard
          key={selected.id}
          place={selected}
          places={gaz?.places ?? []}
          scene={scene}
          wide={wide}
          onWide={setWide}
          resolve={resolve}
          onSelect={(p) => go(p)}
          onFly={() => scene?.flyToPlace(selected)}
          onClose={() => go(null, { fly: false })}
        />
      )}
      {lib && (
        <Library
          key={lib.n}
          start={lib.start}
          wide={wide}
          onWide={setWide}
          resolve={resolve}
          onShowPlace={showPlace}
          onClose={() => setLib(null)}
          paused={paletteOpen}
        />
      )}
      {hover && hover.p.id !== selected?.id && <HoverCard place={hover.p} x={hover.x} y={hover.y} />}
      <Discover
        places={featured}
        pool={pool}
        selected={selected}
        touring={touring}
        onTour={setTouring}
        onSelect={(p) => go(p)}
        driving={driving}
        onDrive={setDrive}
      />
      {driving && scene && <DriveHud scene={scene} onExit={() => setDrive(false)} />}
      {orbiting && scene && <MoonOrbitHud scene={scene} moon={orbiting} />}
      <NavCluster scene={scene} />
      <StatusBar scene={scene} gaz={gaz} />
      {paletteOpen && index && (
        <SearchPalette
          index={index}
          scene={scene}
          onPick={(p) => go(p)}
          onLibrary={openLibrary}
          wikiTitles={wikiTitles}
          onClose={() => setPaletteOpen(false)} />
      )}
      {loadError && <div className="err">Could not load places: {loadError}</div>}
    </>
  )
}

export const SearchIcon = IconSearch
