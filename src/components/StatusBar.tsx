import { useEffect, useState } from 'react'
import type { MarsScene, SurfacePoint } from '../mars/createMarsScene'
import { fmtLatLon, fmtMetres, type Gazetteer } from '../places/data'

/** Bottom-left: what's under the cursor. */
export function StatusBar({ scene, gaz }: { scene: MarsScene | null; gaz: Gazetteer | null }) {
  const [at, setAt] = useState<SurfacePoint | undefined>()

  useEffect(() => {
    if (!scene) return
    const canvas = scene.widget.canvas
    let raf = 0
    let last: PointerEvent | undefined
    const onMove = (e: PointerEvent) => {
      last = e
      raf ||= requestAnimationFrame(() => {
        raf = 0
        if (last) setAt(scene.pick(last.offsetX, last.offsetY))
      })
    }
    const onLeave = () => setAt(undefined)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerleave', onLeave)
    return () => {
      cancelAnimationFrame(raf)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerleave', onLeave)
    }
  }, [scene])

  return (
    <div className="status">
      <span className="mono">
        {at ? (
          <>
            <span className="dim">cursor</span> {fmtLatLon(at.lat, at.lon, 3)}
            {at.elevation !== undefined && <> · {fmtMetres(at.elevation)}</>}
          </>
        ) : (
          <span className="dim">point at the surface for coordinates</span>
        )}
      </span>
      {gaz && (
        <span className="dim" title={gaz.source}>
          places: Wikidata · {gaz.generated}
        </span>
      )}
      <span className="dim">
        imagery &amp; elevation:{' '}
        <a href="https://trek.nasa.gov/mars/" target="_blank" rel="noreferrer">
          NASA Mars Trek
        </a>
      </span>
    </div>
  )
}
