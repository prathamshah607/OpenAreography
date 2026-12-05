import { Cartesian3, Cartographic, Matrix4 } from '@cesium/core'
import type { CesiumWidget } from '@cesium/engine'

/**
 * Above this height (unexaggerated metres) no Mars terrain can reach the camera:
 * Olympus Mons is ~22 km, with margin for the ellipsoid/areoid offset.
 */
const MAX_RELIEF = 40_000
/** How far (radians, lon + lat) the camera may move before the last known ground height is dropped as a fallback; ~3 km. */
const FALLBACK_RANGE = 0.001

/**
 * Keeps the camera above the rendered (exaggerated) terrain, every tick, whoever
 * moved it: mouse, keys, flights, the rover, or the terrain itself growing when
 * the exaggeration changes.
 *
 * Two layers:
 * - Cesium's own collision detection (ScreenSpaceCameraController), with its
 *   ceiling raised to cover all of Mars's relief. By default it only checks below
 *   ellipsoid radius × 0.0025 (~8.5 km × exaggeration), which Olympus Mons and
 *   Tharsis stick out of, and it waits for the ground height to settle before it
 *   moves the camera.
 * - A hard floor on scene.preUpdate. Cesium calls it after tweens, camera input
 *   and inertia have moved the camera and before the frame is drawn. It runs on
 *   every animation frame, including frames requestRenderMode skips.
 *
 * Terrain meshes are only re-exaggerated when they are drawn. So for one frame
 * after the exaggeration changes, globe.getHeight still returns the old heights;
 * the floor rescales them to the current exaggeration.
 */
export class TerrainGuard {
  private readonly widget: CesiumWidget
  private readonly clearance: number
  private readonly offs: (() => void)[] = []
  /** exaggeration the drawn terrain meshes were built with */
  private meshExag: number
  /** last known ground under the camera, unexaggerated metres, and where; fallback when no tile answers */
  private lastGround: number | undefined
  private lastLon = 0
  private lastLat = 0
  private readonly carto = new Cartographic()
  private readonly world = new Cartesian3()

  constructor(widget: CesiumWidget, clearance: number) {
    this.widget = widget
    this.clearance = clearance
    const { scene } = widget
    this.meshExag = scene.verticalExaggeration

    const ctl = scene.screenSpaceCameraController
    ctl.enableCollisionDetection = true
    // Cesium scales this by the exaggeration itself
    ctl.minimumCollisionTerrainHeight = MAX_RELIEF

    this.offs.push(
      scene.preUpdate.addEventListener(() => this.enforce()),
      scene.postRender.addEventListener(() => {
        this.meshExag = scene.verticalExaggeration
      }),
    )
  }

  destroy() {
    for (const off of this.offs) off()
    this.offs.length = 0
  }

  /** Ground under the camera at the current exaggeration, metres, or undefined if unknown. */
  groundUnderCamera(): number | undefined {
    const { scene, camera } = this.widget
    const c = scene.ellipsoid.cartesianToCartographic(camera.positionWC, this.carto)
    if (!c) return undefined
    const g = scene.globe.getHeight(c)
    if (g !== undefined && this.meshExag !== 0) {
      this.lastGround = g / this.meshExag
      this.lastLon = c.longitude
      this.lastLat = c.latitude
    } else if (Math.abs(c.longitude - this.lastLon) + Math.abs(c.latitude - this.lastLat) > FALLBACK_RANGE) {
      // the camera has moved on: the old ground says nothing about here
      this.lastGround = undefined
    }
    return this.lastGround === undefined ? undefined : this.lastGround * scene.verticalExaggeration
  }

  /** Change the exaggeration and keep the camera's height above the ground. */
  setExaggeration(x: number) {
    const { scene, camera } = this.widget
    const old = scene.verticalExaggeration
    const before = this.groundUnderCamera()
    scene.verticalExaggeration = x
    if (before !== undefined && old !== x && this.lastGround !== undefined) {
      // the ground under the camera moves from lastGround×old to lastGround×x: move with it
      const lift = this.lastGround * (x - old)
      const c = scene.ellipsoid.cartesianToCartographic(camera.positionWC, this.carto)
      if (c) this.place(c.longitude, c.latitude, c.height + lift)
    }
    this.enforce()
    scene.requestRender()
  }

  /** The floor: push the camera up if it is below the terrain plus the clearance. */
  enforce() {
    const { scene, camera } = this.widget
    if (!scene.globe.show) return
    const c = scene.ellipsoid.cartesianToCartographic(camera.positionWC, this.carto)
    if (!c) return
    if (c.height > MAX_RELIEF * Math.max(scene.verticalExaggeration, 1) + 1000) return
    const ground = this.groundUnderCamera()
    if (ground === undefined) return
    const floor = ground + this.clearance
    if (c.height >= floor) return
    this.place(c.longitude, c.latitude, floor)
    scene.requestRender()
  }

  /** Move the camera to a world point (radians, metres), keeping its orientation, whatever its reference frame. */
  private place(lon: number, lat: number, height: number) {
    const { scene, camera } = this.widget
    const world = Cartesian3.fromRadians(lon, lat, height, scene.ellipsoid, this.world)
    if (Matrix4.equals(camera.transform, Matrix4.IDENTITY)) Cartesian3.clone(world, camera.position)
    else Matrix4.multiplyByPoint(camera.inverseTransform, world, camera.position)
  }
}
