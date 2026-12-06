import { useEffect, useLayoutEffect, useRef } from 'react'
import type { MarsScene } from '../mars/createMarsScene'
import { PLACES } from '../mars/places'
import { CameraPanel } from './CameraPanel'
import { useCamera, useStored } from './hooks'
import { IconGlobe, IconMinus, IconPlus, IconSliders } from './Icons'

const NICE = [1, 2, 5]
const MAX_BAR = 110 // px
/** Compass drag: radians of orbit per pixel. */
const COMPASS_SENS = 0.008
/** Movement (px) before a press on the compass counts as a drag rather than a click. */
const DRAG_SLOP = 3

/** Bottom-right above the gallery, in a row: scale bar, compass, zoom, home and the camera panel button. */
export function NavCluster({ scene }: { scene: MarsScene | null }) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutVars(root)
  const cam = useCamera(scene)
  const scale = cam?.mpp ? scaleBar(cam.mpp) : null
  const [panel, setPanel] = useStored('mx.cam.panel', false)
  // drag the compass to orbit: works with one finger on any trackpad or touchscreen
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const onDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!scene || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
  }
  const onMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!scene || !d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < DRAG_SLOP) return
    d.moved = true
    d.x = e.clientX
    d.y = e.clientY
    // drag right turns the view right; drag down tips it toward the horizon
    scene.orbitCentre(-dx * COMPASS_SENS, dy * COMPASS_SENS)
  }
  const onUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (!d.moved) scene?.northUp()
  }

  // P toggles the camera panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target
      if (e.code !== 'KeyP' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      setPanel((p) => !p)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [setPanel])

  return (
    <div className="nav" ref={root}>
      {scale && (
        <div className="scale" title="Scale at the centre of the view">
          <div className="scale-bar" style={{ width: scale.px }} />
          <span className="num">{scale.label}</span>
        </div>
      )}
      <button
        className="compass"
        title="Click: face north · Drag: orbit (sideways turns, up/down tilts)"
        disabled={!scene}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && scene?.northUp()}
      >
        <svg viewBox="0 0 48 48" style={{ transform: `rotate(${-(cam?.heading ?? 0)}deg)` }}>
          <circle cx="24" cy="24" r="21" className="ring" />
          {Array.from({ length: 12 }, (_, i) => (
            <line key={i} x1="24" y1="5" x2="24" y2={i % 3 ? 8 : 10} transform={`rotate(${i * 30} 24 24)`} />
          ))}
          <path d="M24 9 L29 24 L24 22 L19 24 Z" className="north" />
          <path d="M24 39 L29 24 L24 26 L19 24 Z" className="south" />
          <text x="24" y="19.5" textAnchor="middle">
            N
          </text>
        </svg>
      </button>
      <div className="zoom">
        <button disabled={!scene} onClick={() => scene?.zoom(1)} title="Zoom in">
          <IconPlus />
        </button>
        <button disabled={!scene} onClick={() => scene?.flyTo(PLACES[0])} title="Whole planet">
          <IconGlobe />
        </button>
        <button disabled={!scene} onClick={() => scene?.zoom(-1)} title="Zoom out">
          <IconMinus />
        </button>
        <button disabled={!scene} className={panel ? 'on' : ''} onClick={() => setPanel((p) => !p)} title="Camera controls (P)">
          <IconSliders />
        </button>
      </div>
      {panel && scene && <CameraPanel scene={scene} cam={cam} onClose={() => setPanel(false)} />}
    </div>
  )
}

function scaleBar(mpp: number) {
  const maxM = mpp * MAX_BAR
  const exp = 10 ** Math.floor(Math.log10(maxM))
  let m = exp
  for (const n of NICE) if (n * exp <= maxM) m = n * exp
  return { px: m / mpp, label: m >= 1000 ? `${(m / 1000).toLocaleString()} km` : `${m} m` }
}

/**
 * Publish the sidebar's right edge (--side-right) 
 * and the gap above the gallery (--nav-bottom).
 */
function useLayoutVars(root: React.RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const me = root.current
    const app = me?.parentElement
    if (!me || !app) return
    const body = document.body.style
    let side: HTMLElement | null = null
    const ro = new ResizeObserver(() => measure())
    const measure = () => {
      const s = app.querySelector<HTMLElement>('aside.sidebar, .sidebar-tab')
      if (s !== side) {
        if (side) ro.unobserve(side)
        side = s
        if (s) ro.observe(s)
      }
      // layout box, not the bounding rect: the sidebar slides in with a transform
      body.setProperty('--side-right', `${s ? s.offsetLeft + s.offsetWidth : 0}px`)
      // sit just above the gallery / hints, whatever height they are
      const d = app.querySelector<HTMLElement>('.discover')
      const top = d && d.offsetHeight ? d.getBoundingClientRect().top : 0
      if (top) {
        const nb = Math.round(innerHeight - top + 8)
        body.setProperty('--nav-bottom', `${nb}px`)
      } else {
        body.removeProperty('--nav-bottom')
      }
    }
    ro.observe(me)
    const disc = app.querySelector('.discover')
    if (disc) ro.observe(disc)
    const mo = new MutationObserver(measure)
    mo.observe(app, { childList: true, subtree: true })
    addEventListener('resize', measure)
    measure()
    return () => {
      ro.disconnect()
      mo.disconnect()
      removeEventListener('resize', measure)
      body.removeProperty('--side-right')
      body.removeProperty('--nav-bottom')
    }
  }, [root])
}
