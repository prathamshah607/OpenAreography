import { BoundingSphere, Cartesian3, Ellipsoid, Event, OrientedBoundingBox } from '@cesium/core'
import {
  Credit,
  GeographicTilingScheme,
  QuantizedMeshTerrainData,
  Request,
  Resource,
  TerrainProvider,
  type TerrainData,
} from '@cesium/engine'
import { GRID, type MeshParts } from './demMesh'
import { meshDem } from './fusePool'
import type { DemSource } from './sources'

/**
 * Terrain from image tiles of elevation (PNG DEM tiles). Cesium has no
 * built-in provider for those, so this one decodes each tile into a
 * GRID×GRID height grid and hands it over as a quantized mesh, because only
 * that carries per-vertex normals: with them the globe is shaded by the
 * slope under the Sun (crater walls, long low-sun relief); a heightmap only
 * gets a day/night terminator. Past the source's deepest level it reports
 * no children, and Cesium upsamples the parent (normals included) instead of
 * asking the server.
 *
 * Decoding and meshing (demMesh.ts) run in the worker pool, off the thread
 * that draws the camera.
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
  private readonly radii: [number, number, number]

  constructor(source: DemSource, ellipsoid: Ellipsoid) {
    this.source = source
    this.radii = [ellipsoid.radii.x, ellipsoid.radii.y, ellipsoid.radii.z]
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
    const r = this.tilingScheme.tileXYToRectangle(x, y, level)
    const skirt = this.getLevelMaximumGeometricError(level) * 5
    return blob.then(async (b) => {
      const parts = await meshDem({
        blob: b,
        encoding: this.source.encoding,
        rect: [r.west, r.south, r.east, r.north],
        radii: this.radii,
      })
      return terrainData(parts, skirt, childTileMask) as unknown as TerrainData
    })
  }
}


// The grid's topology is the same for every tile: build it once.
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

/**
 * The mesh arrays as a QuantizedMeshTerrainData, with normals from the slopes
 * of the true (unexaggerated) heights. Tile-edge normals use one-sided
 * differences, so neighbours can disagree very slightly along a seam; at 65
 * posts per tile that is not visible.
 */
function terrainData(m: MeshParts, skirt: number, childTileMask: number) {
  const data = new QuantizedMeshTerrainData({
    quantizedVertices: m.verts,
    indices: INDICES,
    encodedNormals: m.normals,
    minimumHeight: m.minH,
    maximumHeight: m.maxH,
    boundingSphere: BoundingSphere.unpack(m.sphere),
    orientedBoundingBox: OrientedBoundingBox.unpack(m.obb),
    horizonOcclusionPoint: m.horizon ? new Cartesian3(...m.horizon) : Cartesian3.ZERO,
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
  if (!m.horizon) (data as unknown as { _horizonOcclusionPoint?: Cartesian3 })._horizonOcclusionPoint = undefined
  return data
}
