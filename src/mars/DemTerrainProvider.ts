import {
  AttributeCompression,
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Ellipsoid,
  EllipsoidalOccluder,
  Event,
  OrientedBoundingBox,
  type Rectangle,
} from '@cesium/core'
import {
  Credit,
  GeographicTilingScheme,
  QuantizedMeshTerrainData,
  Request,
  Resource,
  TerrainProvider,
  type TerrainData,
} from '@cesium/engine'
import type { DemEncoding, DemSource } from './sources'

/** Samples per heightmap edge. Cesium heightmaps share their edge row with the neighbour. */
const GRID = 65

/**
 * Terrain from image tiles of elevation (PNG DEM tiles). Cesium has no
 * built-in provider for those, so this one decodes each tile into a
 * GRID×GRID height grid and hands it over as a quantized mesh, because only
 * that carries per-vertex normals: with them the globe is shaded by the
 * slope under the Sun (crater walls, long low-sun relief); a heightmap only
 * gets a day/night terminator. Past the source's deepest level it reports
 * no children, and Cesium upsamples the parent (normals included) instead of
 * asking the server.
 */
export class DemTerrainProvider implements Omit<TerrainProvider, 'availability'> {
  readonly tilingScheme: GeographicTilingScheme
  readonly errorEvent = new Event()
  readonly credit: Credit
  readonly hasWaterMask = false
  readonly hasVertexNormals = true
  readonly availability = undefined
  private readonly levelZeroError: number
  private readonly source: DemSource
  private readonly ellipsoid: Ellipsoid
  private readonly occluder: EllipsoidalOccluder

  constructor(source: DemSource, ellipsoid: Ellipsoid) {
    this.source = source
    this.ellipsoid = ellipsoid
    this.occluder = new EllipsoidalOccluder(ellipsoid)
    this.tilingScheme = new GeographicTilingScheme({ ellipsoid })
    this.credit = new Credit(source.credit)
    this.levelZeroError = TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
      ellipsoid,
      GRID,
      this.tilingScheme.getNumberOfXTilesAtLevel(0),
    )
  }

  getLevelMaximumGeometricError(level: number) {
    return this.levelZeroError / (1 << level)
  }

  getTileDataAvailable(_x: number, _y: number, level: number) {
    return level <= this.source.maximumLevel
  }

  loadTileDataAvailability() {
    return undefined
  }

  requestTileGeometry(x: number, y: number, level: number, request?: Request): Promise<TerrainData> | undefined {
    const resource = new Resource({
      url: this.source.url,
      templateValues: { x, y, z: level },
      request,
    })
    // undefined = the request scheduler is full; Cesium will ask again later.
    const blob = resource.fetchBlob()
    if (!blob) return undefined
    const childTileMask = level < this.source.maximumLevel ? 15 : 0
    return blob.then(async (b) => {
      const heights = await decode(b, this.source.encoding)
      const rect = this.tilingScheme.tileXYToRectangle(x, y, level)
      const skirt = this.getLevelMaximumGeometricError(level) * 5
      return buildMesh(heights, rect, this.ellipsoid, this.occluder, skirt, childTileMask) as unknown as TerrainData
    })
  }
}

// The grid's topology is the same for every tile: build it once.
const N = GRID * GRID
const INDICES = (() => {
  const idx = new Uint16Array((GRID - 1) * (GRID - 1) * 6)
  let k = 0
  for (let r = 0; r < GRID - 1; r++)
    for (let c = 0; c < GRID - 1; c++) {
      const a = r * GRID + c, // north-west corner of the cell (row 0 is north)
        b = a + 1,
        d = a + GRID,
        e = d + 1
      // counter-clockwise seen from above
      idx.set([a, d, b, b, d, e], k)
      k += 6
    }
  return idx
})()
const edge = (f: (i: number) => number) => Array.from({ length: GRID }, (_, i) => f(i))
const WEST = edge((i) => i * GRID)
const EAST = edge((i) => i * GRID + GRID - 1)
const NORTH = edge((i) => i)
const SOUTH = edge((i) => (GRID - 1) * GRID + i)
const Q = 32767

/**
 * A GRID×GRID height grid (row 0 north) as a QuantizedMeshTerrainData, with
 * normals from the slopes of the true (unexaggerated) heights. Tile-edge
 * normals use one-sided differences, so neighbours can disagree very slightly
 * along a seam; at 65 posts per tile that is not visible.
 */
function buildMesh(
  h: Float32Array,
  rect: Rectangle,
  ellipsoid: Ellipsoid,
  occluder: EllipsoidalOccluder,
  skirt: number,
  childTileMask: number,
) {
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
  const orientedBoundingBox = OrientedBoundingBox.fromRectangle(rect, minH, maxH, ellipsoid)
  const horizonOcclusionPoint = occluder.computeHorizonCullingPointFromVerticesPossiblyUnderEllipsoid(
    boundingSphere.center,
    positions,
    3,
    Cartesian3.ZERO,
    minH,
  )

  const data = new QuantizedMeshTerrainData({
    quantizedVertices: verts,
    indices: INDICES,
    encodedNormals: normals,
    minimumHeight: minH,
    maximumHeight: minH + span,
    boundingSphere,
    orientedBoundingBox,
    horizonOcclusionPoint: horizonOcclusionPoint ?? Cartesian3.ZERO,
    westIndices: WEST,
    southIndices: SOUTH,
    eastIndices: EAST,
    northIndices: NORTH,
    westSkirtHeight: skirt,
    southSkirtHeight: skirt,
    eastSkirtHeight: skirt,
    northSkirtHeight: skirt,
    childTileMask,
  })
  // A tile as big as a hemisphere (levels 0–1) has no point that is hidden
  // exactly when the tile is: Cesium then returns undefined, and the globe
  // simply skips horizon culling for that tile. Only this constructor insists
  // on a value; clear the placeholder so it does not cull the tile away.
  if (!horizonOcclusionPoint) (data as unknown as { _horizonOcclusionPoint?: Cartesian3 })._horizonOcclusionPoint = undefined
  return data
}

let canvas: OffscreenCanvas | undefined
let ctx: OffscreenCanvasRenderingContext2D | null = null

async function decode(blob: Blob, enc: DemEncoding): Promise<Float32Array> {
  // Raw pixel values matter here: no colour management, no premultiplying.
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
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
