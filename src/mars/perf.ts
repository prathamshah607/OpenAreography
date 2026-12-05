/**
 * How hard this device can be pushed: one profile, read once at startup,
 * that every other module sizes itself from (worker count, caches, request
 * concurrency, render quality).
 *
 * Threads: one core always belongs to the main thread, which runs the camera
 * and draws every frame. Background work is never given more threads than are
 * left after that. Cesium's terrain workers (mesh build, upsample, picking)
 * are counted as one, since they mostly run in short bursts.
 *
 * Chosen in the sidebar's Performance section (or ?perf=low|mid|high|auto in
 * the URL), saved in localStorage as mx.perf. Nothing saved means max (high);
 * 'auto' sizes from the device. Most of the profile is fixed at startup, so a
 * change applies by reloading the page.
 */
export type PerfTier = 'low' | 'mid' | 'high'

export interface PerfProfile {
  tier: PerfTier
  /** logical cores the browser reports */
  cores: number
  /** fusion / DEM workers: cores − 1 (main thread) − 1 (Cesium's workers), 1…4 */
  workers: number
  /** WebGL multisampling; 1 = off */
  msaa: number
  /** globe refinement: higher = coarser tiles, fewer of them */
  screenSpaceError: number
  /** Cesium's tile cache, tiles */
  tileCache: number
  /** descendants Cesium loads before it shows them */
  descendantLimit: number
  preloadSiblings: boolean
  perFragmentAtmosphere: boolean
  /** concurrent HTTP requests through Cesium's scheduler, overall and per host */
  requests: number
  requestsPerServer: number
  /** coarse source bitmaps kept on the main thread */
  coarseCache: number
  /** decoded coarse bytes each worker keeps */
  workerCacheBytes: number
  /** ms per frame Cesium may spend turning loaded tiles into GPU resources: while the camera moves / while it rests */
  loadSliceMoving: number
  loadSliceIdle: number
  /** ms per frame for our own main-thread loading work (mainBudget.ts) */
  mainSliceMoving: number
  mainSliceIdle: number
  shadowMapSize: number
  softShadows: boolean
}

function detectTier(cores: number): PerfTier {
  const nav = navigator as Navigator & { deviceMemory?: number }
  const mem = nav.deviceMemory // GB, Chromium only, capped at 8
  const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  const mobile = touch || mobileUA
  if (cores <= 2 || (mem !== undefined && mem <= 2)) return 'low'
  if (cores <= 4 || (mem !== undefined && mem <= 4)) return mobile ? 'low' : 'mid'
  // big phones have the cores but not the thermals or the GPU
  return mobile ? 'mid' : 'high'
}

export type PerfSetting = PerfTier | 'auto'
const isSetting = (s: string | null): s is PerfSetting => s === 'low' || s === 'mid' || s === 'high' || s === 'auto'

function readSetting(): PerfSetting {
  try {
    const q = new URLSearchParams(location.search).get('perf')
    if (isSetting(q)) localStorage.setItem('mx.perf', q)
    const s = localStorage.getItem('mx.perf')
    return isSetting(s) ? s : 'high'
  } catch {
    return 'high'
  }
}

/** the saved choice this page started with */
export const PERF_SETTING: PerfSetting = readSetting()

/** save a new choice and reload so every module re-sizes itself from it */
export function setPerfSetting(s: PerfSetting) {
  if (s === PERF_SETTING) return
  try {
    localStorage.setItem('mx.perf', s)
  } catch {
    return
  }
  const url = new URL(location.href)
  url.searchParams.delete('perf')
  location.replace(url.toString())
}

function build(): PerfProfile {
  const cores = Math.max(1, navigator.hardwareConcurrency || 2)
  const tier = PERF_SETTING === 'auto' ? detectTier(cores) : PERF_SETTING
  const workers = Math.max(1, Math.min(4, cores - 2))
  const MB = 2 ** 20
  switch (tier) {
    case 'low':
      return {
        tier, cores, workers: Math.min(workers, 2),
        msaa: 1, screenSpaceError: 3, tileCache: 150, descendantLimit: 10, preloadSiblings: false,
        perFragmentAtmosphere: false, requests: 12, requestsPerServer: 6,
        coarseCache: 80, workerCacheBytes: 16 * MB,
        loadSliceMoving: 1.5, loadSliceIdle: 8, mainSliceMoving: 2, mainSliceIdle: 8,
        shadowMapSize: 1024, softShadows: false,
      }
    case 'mid':
      return {
        tier, cores, workers: Math.min(workers, 3),
        msaa: 2, screenSpaceError: 2, tileCache: 300, descendantLimit: 20, preloadSiblings: true,
        perFragmentAtmosphere: true, requests: 30, requestsPerServer: 12,
        coarseCache: 160, workerCacheBytes: 24 * MB,
        loadSliceMoving: 2.5, loadSliceIdle: 10, mainSliceMoving: 3, mainSliceIdle: 10,
        shadowMapSize: 2048, softShadows: true,
      }
    default:
      return {
        tier, cores, workers,
        msaa: 4, screenSpaceError: 2, tileCache: 500, descendantLimit: 30, preloadSiblings: true,
        perFragmentAtmosphere: true, requests: 50, requestsPerServer: 18,
        coarseCache: 300, workerCacheBytes: 40 * MB,
        loadSliceMoving: 4, loadSliceIdle: 12, mainSliceMoving: 4, mainSliceIdle: 12,
        shadowMapSize: 2048, softShadows: true,
      }
  }
}

export const PERF: PerfProfile = build()
