import { useEffect, useMemo, type ReactNode } from 'react'
import type { LabelSettings } from '../App'
import type { MarsScene } from '../mars/createMarsScene'
import { PLACES } from '../mars/places'
import type { ColourMode } from '../mars/FusedImageryProvider'
import { CATEGORIES, CATEGORY_ORDER, fmtLat, fmtLon, fmtMetres, type Category, type Gazetteer } from '../places/data'
import { useCamera, useDaylight, useStored } from './hooks'
import { IconChevron, IconSearch } from './Icons'
import { SunControls } from './SunControls'
import type { LightingMode } from '../mars/createMarsScene'
import { PERF, PERF_SETTING, setPerfSetting, type PerfSetting } from '../mars/perf'

/** --p drives the filled part of a range track */
const fill = (v: number, min: number, max: number) => ({ '--p': `${((v - min) / (max - min)) * 100}%` }) as React.CSSProperties

const TIER_NAME = { high: 'Max', mid: 'Balanced', low: 'Low' } as const

const fmtAlt = (m: number) =>
  m >= 100_000 ? `${Math.round(m / 1000).toLocaleString()} km` : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : m >= 10 ? `${Math.round(m)} m` : m >= 1 ? `${m.toFixed(2)} m` : `${(m * 100).toFixed(1)} cm`

export function Sidebar({
  scene,
  gaz,
  labels,
  onLabels,
  onSearch,
}: {
  scene: MarsScene | null
  gaz: Gazetteer | null
  labels: LabelSettings
  onLabels: (f: (l: LabelSettings) => LabelSettings) => void
  onSearch: () => void
}) {
  const cam = useCamera(scene)
  const [collapsed, setCollapsed] = useStored('mx.sidebar.collapsed', false)
  const [exag, setExag] = useStored('mx.exag', 1)
  const [colour, setColour] = useStored<ColourMode>('mx.colour', 'fused')
  const [lighting, setLighting] = useStored<LightingMode>('mx.lighting', 'sun')
  const [shadows, setShadows] = useStored('mx.shadows', false)
  const [moons, setMoons] = useStored('mx.moons', true)
  const sun = useDaylight(scene)

  useEffect(() => scene?.setExaggeration(exag), [scene, exag])
  useEffect(() => scene?.setColourMode(colour), [scene, colour])
  useEffect(() => scene?.setLighting(lighting), [scene, lighting])
  useEffect(() => scene?.setShadows(shadows), [scene, shadows])
  useEffect(() => scene?.setMoons(moons), [scene, moons])
  // Open on a mid-afternoon Sun at the starting view: low enough to show
  // the relief, and never a black night on first load. "Now" gives real time.
  useEffect(() => scene?.setLocalTime(15.5), [scene])

  const counts = useMemo(() => {
    const c = Object.fromEntries(CATEGORY_ORDER.map((k) => [k, 0])) as Record<Category, number>
    for (const p of gaz?.places ?? []) c[p.cat]++
    return c
  }, [gaz])

  const toggleCat = (c: Category, solo: boolean) =>
    onLabels((l) => {
      const cats = new Set(l.cats)
      if (solo) return { ...l, on: true, cats: cats.size === 1 && cats.has(c) ? new Set(CATEGORY_ORDER) : new Set([c]) }
      if (cats.has(c)) cats.delete(c)
      else cats.add(c)
      return { ...l, cats }
    })

  const agl = cam ? (cam.agl ?? cam.height - (cam.ground ?? 0) * exag) : 0

  if (collapsed) {
    return (
      <button className="panel sidebar-tab" onClick={() => setCollapsed(false)} title="Show panel">
        <Logo />
        <span className="num">{cam ? fmtAlt(agl) : ''}</span>
        <IconChevron size={14} />
      </button>
    )
  }

  return (
    <aside className="panel sidebar">
      <header className="brand">
        <Logo />
        <div>
          <div className="brand-name">OpenAreography</div>
          <div className="brand-sub">
            <a href="https://github.com/prathamshah607/OpenAreography" target="_blank" rel="noreferrer">
              Open-Source
            </a>{' '}
            Mars Explorer
          </div>
        </div>
        <button className="icon-btn" title="Hide panel" onClick={() => setCollapsed(true)}>
          <IconChevron dir="left" />
        </button>
      </header>

      <div className="telemetry">
        <Stat label="Latitude" value={cam ? fmtLat(cam.lat, 3) : '–'} />
        <Stat label="Longitude" value={cam ? fmtLon(cam.lon, 3) : '–'} />
        <Stat label="Altitude" value={cam ? fmtAlt(agl) : '–'} accent />
        <Stat label="Ground" value={cam?.ground !== undefined ? fmtMetres(cam.ground) : '–'} />
        <Stat label="Heading" value={cam ? `${cam.heading.toFixed(1)}°` : '–'} />
        <Stat label="Pitch" value={cam ? `${cam.pitch.toFixed(1)}°` : '–'} />
      </div>

      <div className="scroll">
        <Section id="labels" title="Place names" aside={<Switch on={labels.on} onChange={(on) => onLabels((l) => ({ ...l, on }))} />}>
          <div className={labels.on ? '' : 'disabled'}>
            <div className="chips">
              {CATEGORY_ORDER.map((c) => (
                <button
                  key={c}
                  className={`chip ${labels.cats.has(c) ? 'on' : ''}`}
                  style={{ '--c': CATEGORIES[c].colour } as React.CSSProperties}
                  onClick={(e) => toggleCat(c, e.altKey || e.shiftKey)}
                  title="Click to toggle · shift-click to show only this"
                >
                  <i />
                  {CATEGORIES[c].plural}
                  <span className="count num">{counts[c].toLocaleString()}</span>
                </button>
              ))}
            </div>
            <label className="slider">
              <span>Density</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={labels.density}
                style={fill(labels.density, 0, 1)}
                onChange={(e) => onLabels((l) => ({ ...l, density: +e.target.value }))}
              />
              <span className="num val">{Math.round(labels.density * 100)}%</span>
            </label>
          </div>
        </Section>

        <Section id="layers" title="Imagery">
          <div className="layer-row">
            <span>
              CTX × Viking colour
              <small>5 m detail · 232 m colour · SFIM fusion</small>
            </span>
          </div>
          <label className="slider">
            <span>Relief</span>
            <input type="range" min={1} max={10} step={0.5} value={exag} style={fill(exag, 1, 10)} onChange={(e) => setExag(+e.target.value)} />
            <span className="num val">{exag.toFixed(1)}×</span>
          </label>
          <label className="slider">
            <span>Colour</span>
            <select value={colour} onChange={(e) => setColour(e.target.value as ColourMode)}>
              <option value="fused">Fused</option>
              <option value="viking">Viking only</option>
              <option value="ctx">CTX only</option>
              <option value="height">Elevation (MOLA)</option>
            </select>
          </label>
        </Section>

        <Section id="sun" title="Sun & time" aside={<Switch on={lighting === 'sun'} onChange={(on) => setLighting(on ? 'sun' : 'flat')} />}>
          {scene && sun && (
<SunControls scene={scene} sun={sun} onShadows={setShadows} moons={moons} onMoons={setMoons} />
          )}
        </Section>

        <Section id="views" title="Viewpoints">
          <div className="viewpoints">
            {PLACES.map((p) => (
              <button key={p.name} disabled={!scene} onClick={() => scene?.flyTo(p)}>
                {p.name}
              </button>
            ))}
            {(['Phobos', 'Deimos'] as const).map((m) => (
              <button key={m} disabled={!scene} onClick={() => scene?.orbitMoon(m)} title={`Circle ${m}`}>
                {m}
              </button>
            ))}
          </div>
        </Section>

        <Section id="perf" title="Performance">
          <label className="slider">
            <span>Quality</span>
            <select value={PERF_SETTING} onChange={(e) => setPerfSetting(e.target.value as PerfSetting)}>
              <option value="high">Max</option>
              <option value="mid">Balanced</option>
              <option value="low">Low</option>
              <option value="auto">Auto ({PERF_SETTING === 'auto' ? TIER_NAME[PERF.tier] : 'detect device'})</option>
            </select>
          </label>
          <div className="layer-row">
            <span>
              Changing this reloads the page
              <small>
                {PERF.workers} worker{PERF.workers === 1 ? '' : 's'} · {PERF.msaa > 1 ? `${PERF.msaa}× MSAA` : 'no MSAA'} · {PERF.shadowMapSize} px shadows
              </small>
            </span>
          </div>
        </Section>

        <Section id="help" title="Controls" defaultOpen={false}>
          <dl className="keys">
            <dt>drag</dt>
            <dd>pan</dd>
            <dt>right-drag</dt>
            <dd>orbit</dd>
            <dt>shift-drag</dt>
            <dd>look around</dd>
            <dt>wheel</dt>
            <dd>zoom to cursor</dd>
            <dt>double-click</dt>
            <dd>fly in</dd>
            <dt>
              <kbd>W</kbd>
              <kbd>A</kbd>
              <kbd>S</kbd>
              <kbd>D</kbd>
            </dt>
            <dd>fly</dd>
            <dt>
              <kbd>Q</kbd>
              <kbd>E</kbd>
            </dt>
            <dd>down / up</dd>
            <dt>arrows</dt>
            <dd>turn / tilt</dd>
            <dt>
              <kbd>/</kbd>
            </dt>
            <dd>search</dd>
            <dt>
              <kbd>L</kbd>
            </dt>
            <dd>labels</dd>
            <dt>
              <kbd>T</kbd>
            </dt>
            <dd>tour</dd>
            <dt>
              <kbd>Esc</kbd>
            </dt>
            <dd>close</dd>
          </dl>
        </Section>
      </div>

      <button className="search-row" onClick={onSearch} disabled={!gaz}>
        <IconSearch size={14} />
        <span>Find a crater, volcano, rover…</span>
        <kbd>/</kbd>
      </button>
    </aside>
  )
}

function Section({
  id,
  title,
  aside,
  defaultOpen = true,
  children,
}: {
  id: string
  title: string
  aside?: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useStored(`mx.section.${id}`, defaultOpen)
  return (
    <section className={`section ${open ? 'open' : ''}`}>
      <div className="section-head">
        <button onClick={() => setOpen(!open)}>
          <IconChevron size={12} className="caret" />
          {title}
        </button>
        {aside}
      </div>
      {open && <div className="section-body">{children}</div>}
    </section>
  )
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className={`stat ${accent ? 'accent' : ''}`}>
      <span>{label}</span>
      <b className="num">{value}</b>
    </div>
  )
}

export function Switch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      className={`switch ${on ? 'on' : ''}`}
      onClick={(e) => {
        e.preventDefault()
        onChange(!on)
      }}
    >
      <i />
    </button>
  )
}

export function Logo() {
  return (
    <svg className="logo" width="24" height="24" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="10" fill="var(--red)" />
    </svg>
  )
}
