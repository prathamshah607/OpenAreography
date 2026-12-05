import {
  AttributeCompression,
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Ellipsoid,
  EllipsoidalOccluder,
  OrientedBoundingBox,
  Rectangle,
} from '@cesium/core'
import type { DemEncoding } from './sources'

/**
 * A DEM tile, from PNG bytes to the arrays of a quantized mesh. Free of DOM
 * globals and of anything that can't cross postMessage, so it runs in a pool
 * worker (fuse.worker.ts) and, where workers can't, on the main thread inside
 * the frame budget (mainBudget.ts). DemTerrainProvider wraps the result.
 */

/** Samples per heightmap edge. Cesium heightmaps share their edge row with the neighbour. */
export const GRID = 65
const N = GRID * GRID
const Q = 32767

/** Everything a QuantizedMeshTerrainData needs that differs per tile; plain data. */
export interface MeshParts {
  verts: Uint16Array
  normals: Uint8Array
  minH: number
  maxH: number
  /** BoundingSphere.pack */
  sphere: number[]
  /** OrientedBoundingBox.pack */
  obb: number[]
  /** horizon culling point, or null for tiles too big to have one */
  horizon: [number, number, number] | null
}

export interface DemJob {
  blob: Blob
  encoding: DemEncoding
  /** west, south, east, north, radians */
  rect: [number, number, number, number]
  /** ellipsoid radii, metres */
  radii: [number, number, number]
}

const ellipsoids = new Map<string, { e: Ellipsoid; occ: EllipsoidalOccluder }>()

export async function demMesh(job: DemJob): Promise<MeshParts> {
  const heights = await decode(job.blob, job.encoding)
  return buildMesh(heights, job)
}

/** The synchronous part, for callers that decode separately. */
export function buildMesh(h: Float32Array, job: Pick<DemJob, 'rect' | 'radii'>): MeshParts {
  const key = job.radii.join()
  let ell = ellipsoids.get(key)
  if (!ell) {
    const e = new Ellipsoid(...job.radii)
    ell = { e, occ: new EllipsoidalOccluder(e) }
    ellipsoids.set(key, ell)
  }
  const { e: ellipsoid, occ: occluder } = ell
  const rect = new Rectangle(...job.rect)

  let minH = Infinity,
    maxH = -Infinity
  for (let i = 0; i < N; i++) {
    if (h[i] < minH) minH = h[i]
    if (h[i] > maxH) maxH = h[i]
  }
  const span = Math.max(maxH - minH, 1)

  const verts = new Uint16Array(N * 3)
  const normals = new Uint8Array(N * 2)
  const positions = new Float64Array(N * 3)
  const dLon = rect.width / (GRID - 1),
    dLat = rect.height / (GRID - 1)
  const R = ellipsoid.maximumRadius
  const p = new Cartesian3(),
    n = new Cartesian3(),
    oct = new Cartesian2()

  for (let r = 0; r < GRID; r++) {
    const lat = rect.north - r * dLat
    const sLat = Math.sin(lat),
      cLat = Math.cos(lat)
    // metres between posts at this latitude; at a pole the whole row is
    // one point, so there is no east-west slope
    const mx = R * cLat * dLon,
      my = R * dLat
    for (let c = 0; c < GRID; c++) {
      const i = r * GRID + c
      const lon = rect.west + c * dLon
      const sLon = Math.sin(lon),
        cLon = Math.cos(lon)

      verts[i] = Math.round((c / (GRID - 1)) * Q)
      verts[N + i] = Math.round(((GRID - 1 - r) / (GRID - 1)) * Q)
      verts[2 * N + i] = Math.round(((h[i] - minH) / span) * Q)

      Cartesian3.fromRadians(lon, lat, h[i], ellipsoid, p)
      positions[i * 3] = p.x
      positions[i * 3 + 1] = p.y
      positions[i * 3 + 2] = p.z

      // slope by central differences (one-sided at the edges)
      const cw = Math.max(c - 1, 0),
        ce = Math.min(c + 1, GRID - 1)
      const rn = Math.max(r - 1, 0),
        rs = Math.min(r + 1, GRID - 1)
      const dhdx = mx < 1 ? 0 : (h[r * GRID + ce] - h[r * GRID + cw]) / ((ce - cw) * mx)
      const dhdy = (h[rn * GRID + c] - h[rs * GRID + c]) / ((rs - rn) * my)
      // local east/north/up normal (−dh/dx, −dh/dy, 1), rotated into Mars-fixed axes
      const ex = -dhdx,
        ny = -dhdy
      n.x = ex * -sLon + ny * -sLat * cLon + cLat * cLon
      n.y = ex * cLon + ny * -sLat * sLon + cLat * sLon
      n.z = ny * cLat + sLat
      Cartesian3.normalize(n, n)
      AttributeCompression.octEncode(n, oct)
      normals[i * 2] = oct.x
      normals[i * 2 + 1] = oct.y
    }
  }

  const boundingSphere = BoundingSphere.fromVertices(positions as unknown as number[], Cartesian3.ZERO, 3)
  const obb = OrientedBoundingBox.fromRectangle(rect, minH, maxH, ellipsoid)
  const horizon = occluder.computeHorizonCullingPointFromVerticesPossiblyUnderEllipsoid(
    boundingSphere.center,
    positions,
    3,
    Cartesian3.ZERO,
    minH,
  )
  return {
    verts,
    normals,
    minH,
    maxH: minH + span,
    sphere: BoundingSphere.pack(boundingSphere, []),
    obb: OrientedBoundingBox.pack(obb, []),
    horizon: horizon ? [horizon.x, horizon.y, horizon.z] : null,
  }
}

let canvas: OffscreenCanvas | undefined
let ctx: OffscreenCanvasRenderingContext2D | null = null

export async function decode(blob: Blob, enc: DemEncoding): Promise<Float32Array> {
  // Raw pixel values matter here: no colour management, no premultiplying.
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  return heightsOf(bmp, enc)
}

/** Pixels → GRID×GRID heights (closes the bitmap). */
export function heightsOf(bmp: ImageBitmap, enc: DemEncoding): Float32Array {
  const w = bmp.width,
    h = bmp.height
  if (!canvas || canvas.width !== w || canvas.height !== h) {
    canvas = new OffscreenCanvas(w, h)
    ctx = canvas.getContext('2d', { willReadFrequently: true })
  }
  ctx!.clearRect(0, 0, w, h)
  ctx!.drawImage(bmp, 0, 0)
  bmp.close()
  const px = ctx!.getImageData(0, 0, w, h).data

  const scale = (enc.max - enc.min) / 255
  const at = (i: number, j: number) => {
    const k = (j * w + i) * 4
    return px[k + 3] === 0 ? 0 : enc.min + px[k] * scale
  }

  // Resample the w×h pixel tile onto the GRID×GRID posts (bilinear, edges
  // land on the tile border so neighbours agree).
  const out = new Float32Array(GRID * GRID)
  for (let r = 0; r < GRID; r++) {
    const fy = (r / (GRID - 1)) * (h - 1)
    const y0 = Math.floor(fy),
      y1 = Math.min(y0 + 1, h - 1),
      ty = fy - y0
    for (let c = 0; c < GRID; c++) {
      const fx = (c / (GRID - 1)) * (w - 1)
      const x0 = Math.floor(fx),
        x1 = Math.min(x0 + 1, w - 1),
        tx = fx - x0
      const top = at(x0, y0) * (1 - tx) + at(x1, y0) * tx
      const bot = at(x0, y1) * (1 - tx) + at(x1, y1) * tx
      out[r * GRID + c] = top * (1 - ty) + bot * ty
    }
  }
  return out
}
