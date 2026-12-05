import { useEffect } from 'react'
import type { MarsScene } from '../mars/createMarsScene'
import { PLACES } from '../mars/places'
import { CameraPanel } from './CameraPanel'
import { useCamera, useStored } from './hooks'
import { IconGlobe, IconMinus, IconPlus, IconSliders } from './Icons'

const NICE = [1, 2, 5]
const MAX_BAR = 110 // px

/** Bottom-right: compass, zoom, home and a scale bar. */
export function NavCluster({ scene, shifted }: { scene: MarsScene | null; shifted: boolean }) {
  const cam = useCamera(scene)
  const scale = cam?.mpp ? scaleBar(cam.mpp) : null
  const [panel, setPanel] = useStored('mx.cam.panel', false)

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
    <div className={`nav ${shifted ? 'shifted' : ''}`}>
      {panel && scene && <CameraPanel scene={scene} cam={cam} onClose={() => setPanel(false)} />}
      <button
        className="compass"
        title="Face north"
        disabled={!scene}
        onClick={() => scene?.northUp()}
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
      {scale && (
        <div className="scale" title="Scale at the centre of the view">
          <div className="scale-bar" style={{ width: scale.px }} />
          <span className="num">{scale.label}</span>
        </div>
      )}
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
