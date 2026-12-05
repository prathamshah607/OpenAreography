import { useEffect, useRef } from 'react'
import { createMarsScene, type MarsScene } from '../mars/createMarsScene'
import { PLACES } from '../mars/places'

/** Owns the Cesium widget's lifetime; everything else talks to the MarsScene handle. */
export function MarsGlobe({
  onReady,
  containerRef,
}: {
  onReady: (scene: MarsScene | null) => void
  /** the element the canvas lives in; the place labels are layered into it */
  containerRef?: (el: HTMLDivElement | null) => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    containerRef?.(ref.current)
    const scene = createMarsScene(ref.current!, PLACES[0])
    onReady(scene)
    return () => {
      onReady(null)
      scene.destroy()
    }
  }, [onReady, containerRef])

  return <div ref={ref} className="globe" />
}
