import { Ellipsoid, Event } from '@cesium/core'
import { Credit, GeographicTilingScheme, Request, Resource, type ImageryProvider } from '@cesium/engine'
import { STATS_MARGIN, T, type Placed, type Win } from './fuse'
import { fuse } from './fusePool'
import { PERF } from './perf'
import { CTX, DEM_TILES, VIKING, type TileSource } from './sources'

/**
 * The globe's one colour source: CTX (~5 m, greyscale) fused with Viking
 * MDIM 2.1 colour (232 m) in a WebGL2 fragment shader, one Cesium tile at a time.
 *
 * Method: high-pass modulation (HPM, the multiplicative member of the
 * multiresolution-analysis pansharpening family; SFIM is its gain = 1 case)
 * with a locally estimated injection gain:
 *
 *     out = C̃ · (1 + g · (P / P̃ − 1))
 *
 *   P   CTX at this tile's resolution (5 m at level 12)
 *   C̃   Viking colour resampled to this tile
 *   P̃   P degraded to Viking's 232 m grid (box mean per Viking pixel), then
 *       resampled with the same kernel as C̃. Inside the tile it is computed
 *       from P itself, so P/P̃ averages to exactly 1 per 232 m cell. Esri's
 *       own overview runs 0.5–1.2 % brighter than its full-resolution levels,
 *       and the gain would amplify that into a visible darkening. The
 *       overview (CTX level 6) fills only the resampling margin beyond the
 *       tile's edge.
 *   g   CTX's relative contrast converted to Viking's (below)
 *
 * Why multiplicative, with Viking as the base:
 *   - Every band gets the same gain, so per pixel R:G:B is exactly Viking's.
 *     The spectral angle to Viking is zero, and no colour is invented from a
 *     greyscale band.
 *   - At Viking's scale the detail term averages to 0, so the result keeps
 *     Viking's albedo and photometry, and CTX adds only what Viking cannot
 *     resolve. Measured on the 232 m grid, CTX and Viking barely correlate
 *     (r ≈ −0.5…0.6 by region), and every CTX region sits at DN ≈ 130: the
 *     mosaic was normalised image by image, so its coarse brightness is not
 *     albedo. Only its fine structure is used.
 *   - Viking's 232 m colour is a 925 m colour mosaic blended over the 232 m
 *     MDIM greyscale, so its brightness really is resolved at 232 m. P̃ is
 *     therefore taken at 232 m (CTX level 6, same grid), not coarser.
 *
 * Why the gain g: the normalised CTX DNs are roughly aᵢ + bᵢ·radiance per
 * image, with a large unknown offset aᵢ. A plain ratio (SFIM, g = 1) assumes
 * aᵢ = 0 and shrinks CTX's detail severalfold; measured, the shortfall is
 * 0.6× to 4.3× by region, so no single constant fits. A linear stretch scales
 * every spatial frequency's relative contrast by the same factor, so g is
 * measured in the one octave both sensors resolve (232 m to ~1 km):
 *     g = sqrt( E[b_V²] / E[b_P̃²] ),   b_X = (X − lowpass X) / lowpass X
 * over a ~4 km Gaussian neighbourhood, then applied to CTX's finer octaves.
 * Contrast therefore stays continuous across scales: zooming from Viking-only
 * tiles into fused ones neither flattens nor exaggerates the surface. It is
 * computed on the shared 232 m grid from the windows already fetched, so
 * adjacent tiles get identical values and there are no seams. Caveat: it
 * assumes the scene's relative contrast in that octave is the same under
 * Viking's and CTX's (different) illumination.
 *
 * Details that keep it honest:
 *   - C̃ and P̃ use the identical kernel (cubic B-spline) on identical grids, so
 *     the ratio cancels the resampling exactly. Its weights are all
 *     non-negative, so it never rings or overshoots, unlike Catmull-Rom or
 *     Lanczos, and a ratio can never go negative.
 *   - No-data (CTX gaps, pure black; the edge of the world) is handled by
 *     normalised convolution: invalid texels get weight 0 and the rest are
 *     renormalised, so gaps don't darken P̃ and blow up the ratio. Where CTX is
 *     missing the output is plain Viking.
 *   - Neighbouring coarse tiles are stitched into a window with a 2-texel
 *     margin before resampling, so there are no seams at tile borders.
 *   - DNs are used as delivered, with no sRGB decode. Both products are
 *     stretched science data, not photographs, and a ratio of power-law
 *     encoded values equals the encoded ratio, so the gamma choice only
 *     affects the interpolation, and barely.
 *   - The modulation is clamped to [1/8, 8] and g to [0.25, 6], so 8-bit
 *     quantisation in very dark P̃ can't produce speckle.
 *
 * Cesium drives all loading. requestImage is called per tile as the quadtree
 * refines. The tile's main fetch goes through Cesium's request scheduler, so
 * it is throttled, prioritised and cancelled when the camera moves on. The
 * shared coarse tiles (Viking, CTX at 232 m) are fetched once and cached.
 * The fusion itself (fuse.ts) runs in a pool of workers, several tiles at
 * once, each worker with its own WebGL2 context (fusePool.ts), so the main
 * thread only fetches. Tiles persist across sessions in a service worker
 * cache (public/tile-cache-sw.js).
 */
/**
 * 'height' is not a colour source: it tints MOLA elevation with a hypsometric
 * ramp, hillshades it from its own gradient, and where CTX is finer than
 * 232 m modulates that by CTX's detail ratio (plain SFIM, g = 1) so craters
 * and dunes still read when zoomed far past MOLA's ~460 m.
 */
export type ColourMode = 'fused' | 'viking' | 'ctx' | 'height'

const MODE_ID: Record<ColourMode, number> = { fused: 0, viking: 1, ctx: 2, height: 3 }

export class FusedImageryProvider implements Partial<ImageryProvider> {
  readonly tilingScheme: GeographicTilingScheme
  readonly rectangle
  readonly tileWidth = T
  readonly tileHeight = T
  readonly minimumLevel = 0
  readonly maximumLevel = CTX.maximumLevel
  readonly errorEvent = new Event()
  readonly credit: Credit
  readonly hasAlphaChannel = false
  readonly tileDiscardPolicy = undefined
  readonly proxy = undefined
  readonly mode: ColourMode

  constructor(mode: ColourMode, ellipsoid: Ellipsoid) {
    this.mode = mode
    this.tilingScheme = new GeographicTilingScheme({ ellipsoid })
    this.rectangle = this.tilingScheme.rectangle
    this.credit = new Credit(`${mode === 'height' ? DEM_TILES.credit : VIKING.credit} · ${CTX.credit}`)
    // A failed tile (network error, not "no data") is retried a few times.
    // Meanwhile Cesium keeps drawing its parent, never a black square.
    this.errorEvent.addEventListener((e: { retry: boolean; timesRetried: number }) => {
      e.retry = e.timesRetried < 4
    })
  }

  getTileCredits() {
    return []
  }

  pickFeatures() {
    return undefined
  }

  requestImage(x: number, y: number, level: number, request?: Request): Promise<ImageBitmap> | undefined {
    // CTX joins from the level where its pixels match Viking's (one level earlier than
    // strictly finer), so detail appears sooner while zooming in.
    const detail = (this.mode === 'fused' || this.mode === 'height') && level >= CTX.vikingLevel
    const needP = detail || this.mode === 'ctx'

    // The main fetch carries Cesium's request: undefined = scheduler full, Cesium asks again.
    let p: Promise<ImageBitmap | null> | undefined
    if (needP) {
      p = fetchTile(tileUrl(CTX, level, x, y), request, false)
      if (!p) return undefined
    }
    // In fused mode both coarse windows lie on the same 232 m grid (Viking level 7 =
    // CTX level 6) and carry the extra margin the contrast statistics need.
    const margin = detail ? 2 + STATS_MARGIN : 2
    // the base layer: Viking colour, or MOLA heights in elevation mode
    const base = this.mode === 'height' ? DEM_TILES : VIKING
    // hillshading samples 1.5 DEM texels either side, beyond the B-spline's reach
    const cMargin = this.mode === 'height' ? Math.max(margin, 4) : margin
    const cWin = windowFor(base, level + Math.log2(T / base.tileSize), x, y, level, cMargin)
    const c = gather(cWin, needP ? undefined : request)
    if (!c) return undefined
    // unthrottled (no request), so never undefined
    const lWin = detail ? windowFor(CTX, CTX.vikingLevel, x, y, level, margin) : null
    const l = lWin ? gather(lWin)! : null

    const mode = MODE_ID[this.mode]
    return Promise.all([p ?? null, c, l]).then(([pImg, cTiles, lTiles]) =>
      fuse({ mode, p: pImg, cWin, cTiles, low: lWin && lTiles && { win: lWin, tiles: lTiles } }),
    )
  }
}

// ───────── tile windows ─────────

/** The window of `src` (at level ≤ wanted, capped by what it has) under output tile (x, y, L). */
function windowFor(src: TileSource, wanted: number, x: number, y: number, L: number, margin: number): Win {
  const level = Math.min(wanted, src.maximumLevel)
  const f = (2 ** (level - L) * src.tileSize) / T
  const sx = x * T * f
  const sy = y * T * f
  const m = f < 1 ? margin : 0 // B-spline reaches 2 texels out, the statistics further
  const x0 = Math.floor(sx) - m
  const y0 = Math.floor(sy) - m
  // +1 only if the tile edge falls between source pixels (never for these power-of-two grids)
  const span = Math.ceil(T * f) + (sx % 1 || sy % 1 ? 1 : 0)
  return { src, level, x0, y0, w: span + 2 * m, h: span + 2 * m, ox: sx - x0, oy: sy - y0, f }
}

/** Fetch every source tile a window touches. Columns wrap at the antimeridian; rows past a pole stay empty (= no data). */
function gather(win: Win, request?: Request): Promise<Placed> | undefined {
  const { src, level } = win
  const ts = src.tileSize
  const nx = 2 ** (level + 1)
  const ny = 2 ** level
  const jobs: Promise<Placed[number] | null>[] = []
  for (let ty = Math.max(0, Math.floor(win.y0 / ts)); ty <= Math.min(ny - 1, Math.floor((win.y0 + win.h - 1) / ts)); ty++) {
    for (let tx = Math.floor(win.x0 / ts); tx <= Math.floor((win.x0 + win.w - 1) / ts); tx++) {
      const url = tileUrl(src, level, ((tx % nx) + nx) % nx, ty)
      const job = fetchTile(url, jobs.length === 0 ? request : undefined, true)
      if (!job) return undefined
      jobs.push(job.then((img) => img && { img, dx: tx * ts - win.x0, dy: ty * ts - win.y0, key: url }))
    }
  }
  return Promise.all(jobs).then((t) => t.filter((v) => v !== null))
}

const tileUrl = (s: TileSource, z: number, x: number, y: number) =>
  s.url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))

// ───────── fetching ─────────

/** Coarse tiles are shared by many output tiles. Evicted bitmaps are left to GC: one may still be in flight. */
const cache = new Map<string, Promise<ImageBitmap | null>>()
const CACHE_MAX = PERF.coarseCache

/**
 * undefined: Cesium's scheduler is full. null: the server has no such tile
 * (404), which the shader treats as no data. Any other failure, including
 * Cesium cancelling the request, rejects. Cesium then keeps the parent tile
 * and retries, rather than caching a tile with a hole in it.
 *
 * Only finished fetches are shared through the cache when they carry
 * Cesium's request. Otherwise one cancelled request would fail every tile
 * waiting on the same coarse tile.
 */
function fetchTile(url: string, request: Request | undefined, keep: boolean): Promise<ImageBitmap | null> | undefined {
  const hit = keep ? cache.get(url) : undefined
  if (hit) {
    cache.delete(url)
    cache.set(url, hit)
    return hit
  }
  const blob = new Resource({ url, request }).fetchBlob()
  if (!blob) return undefined
  const img = blob.then(decode, (e: { statusCode?: number }) => {
    if (e?.statusCode === 404) return null
    throw e
  })
  if (keep) {
    if (request) img.then((b) => remember(url, Promise.resolve(b)), () => {})
    else {
      remember(url, img)
      img.catch(() => cache.get(url) === img && cache.delete(url))
    }
  }
  return img
}

function remember(url: string, p: Promise<ImageBitmap | null>) {
  if (cache.has(url)) return
  cache.set(url, p)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!)
}

const decode = (blob: Blob) => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })

