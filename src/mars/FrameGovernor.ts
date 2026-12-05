import { Cartesian3 } from '@cesium/core'
import type { CesiumWidget } from '@cesium/engine'
import { setCameraMoving } from './mainBudget'
import { PERF } from './perf'

/** The camera counts as moving until it has rested this long, ms. */
const SETTLE_MS = 250

/**
 * Keeps the camera smooth while tiles stream in. It runs on scene.preUpdate,
 * which Cesium raises on every animation frame (requestRenderMode included),
 * and does two things:
 *
 * - Tracks whether the camera is moving, and tells mainBudget.ts, so our own
 *   main-thread loading work shrinks to a sliver of each frame meanwhile.
 * - Sets Cesium's per-frame tile-processing slice (texture uploads, mipmaps,
 *   terrain hand-off) the same way: small while moving, larger at rest, so
 *   loading catches up as soon as the view holds still.
 *
 * It never changes the render resolution: Cesium divides each tile's
 * screen-space error by the pixel ratio, so a lower resolution while moving
 * loads coarser tiles, and every move then ends in a second, finer load.
 */
export class FrameGovernor {
  private readonly widget: CesiumWidget
  private readonly off: () => void
  private readonly lastPos = new Cartesian3()
  private readonly lastDir = new Cartesian3()
  private lastMove = -Infinity
  private moving = false

  constructor(widget: CesiumWidget) {
    this.widget = widget
    this.setSlice(PERF.loadSliceIdle)
    this.off = widget.scene.preUpdate.addEventListener(() => this.tick())
  }

  destroy() {
    this.off()
    setCameraMoving(false)
  }

  private tick() {
    const now = performance.now()
    const { camera } = this.widget
    const pos = camera.positionWC
    const dir = camera.directionWC
    // relative to height: a millimetre matters on the ground, not from orbit
    const eps = Math.max(Cartesian3.magnitude(pos) * 1e-9, 1e-4)
    if (!Cartesian3.equalsEpsilon(pos, this.lastPos, 0, eps) || !Cartesian3.equalsEpsilon(dir, this.lastDir, 1e-7)) {
      Cartesian3.clone(pos, this.lastPos)
      Cartesian3.clone(dir, this.lastDir)
      this.lastMove = now
    }
    const moving = now - this.lastMove < SETTLE_MS
    if (moving !== this.moving) {
      this.moving = moving
      setCameraMoving(moving)
      this.setSlice(moving ? PERF.loadSliceMoving : PERF.loadSliceIdle)
      // at rest: a frame to spend the larger slice on
      if (!moving) this.widget.scene.requestRender()
    }
  }

  /** Cesium's per-frame tile-processing budget (QuadtreePrimitive, private; default 5 ms). */
  private setSlice(ms: number) {
    const surface = (this.widget.scene.globe as unknown as { _surface?: { _loadQueueTimeSlice?: number } })._surface
    if (surface && typeof surface._loadQueueTimeSlice === 'number') surface._loadQueueTimeSlice = ms
  }
}
