import { useEffect, useState } from 'react'
import type { CameraState, DaylightState, MarsScene } from '../mars/createMarsScene'

/** Live camera readout; re-renders the caller on every camera move. */
export function useCamera(scene: MarsScene | null) {
  const [cam, setCam] = useState<CameraState | null>(null)
  useEffect(() => (scene ? scene.onCamera(setCam) : undefined), [scene])
  return cam
}

/** Live Sun and clock state; re-renders the caller when the clock or camera moves. */
export function useDaylight(scene: MarsScene | null) {
  const [s, setS] = useState<DaylightState | null>(null)
  useEffect(() => (scene ? scene.onDaylight(setS) : undefined), [scene])
  return s
}

/** A value that is persisted in localStorage under `key`. */
export function useStored<T>(key: string, initial: T) {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key)
      return s === null ? initial : (JSON.parse(s) as T)
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(v))
    } catch {
      // private mode etc.: just don't persist
    }
  }, [key, v])
  return [v, setV] as const
}
