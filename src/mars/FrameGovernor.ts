import { Cartesian3 } from '@cesium/core'
import type { CesiumWidget } from '@cesium/engine'
import { setCameraMoving } from './mainBudget'
import { PERF } from './perf'

/** The camera counts as moving until it has rested this long, ms. */
const SETTLE_MS = 250
/** Frame interval to hold while moving, ms (≈ 50 fps, so a 60 Hz display never drops below ~30). */
const TARGET_MS = 20
/** How often the resolution may change while moving, ms (each change reallocates framebuffers). */
const ADJUST_MS = 400

/**
 * Keeps the camera smooth while tiles stream in. It runs on scene.preUpdate,
 * which Cesium raises on every animation frame (requestRenderMode included),
 * and does three things:
 *
 * - Tracks whether the camera is moving, and tells mainBudget.ts, so our own
 *   main-thread loading work shrinks to a sliver of each frame meanwhile.
 * - Sets Cesium's per-frame tile-processing slice (texture uploads, mipmaps,
 *   terrain hand-off) the same way: small while moving, larger at rest, so
 *   loading catches up as soon as the view holds still.
 * - While moving, measures the frame interval; if it stays over budget, it
 *   lowers the render resolution step by step (never below the profile's
 *   floor), and restores full resolution once the camera rests.
 */
export class FrameGovernor {
  private readonly widget: CesiumWidget
  private readonly off: () => void
  private readonly lastPos = new Cartesian3()
  private readonly lastDir = new Cartesian3()
  private lastMove = -Infinity
  private lastFrame = 0
  private moving = false
  /** frame interval, ms, exponentially averaged over moving frames */
  private avg = 1000 / 60
  private lastAdjust = 0
  private scale = 1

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

    if (moving) {
      const dt = now - this.lastFrame
      // ignore the gap before the first moving frame and tab switches
      if (this.moving && dt < 250) this.avg += (dt - this.avg) * 0.15
      if (now - this.lastAdjust > ADJUST_MS) {
        if (this.avg > TARGET_MS * 1.15 && this.scale > PERF.minResolution) this.setScale(this.scale - 0.1, now)
        else if (this.avg < TARGET_MS * 0.7 && this.scale < 1) this.setScale(this.scale + 0.1, now)
      }
    }
    if (moving !== this.moving) {
      this.moving = moving
      setCameraMoving(moving)
      this.setSlice(moving ? PERF.loadSliceMoving : PERF.loadSliceIdle)
      if (!moving) {
        // at rest: full detail for the still image, and a fresh average next time
        this.avg = 1000 / 60
        if (this.scale !== 1) this.setScale(1, now)
        this.widget.scene.requestRender()
      }
    }
    this.lastFrame = now
  }

  private setScale(s: number, now: number) {
    this.scale = Math.min(1, Math.max(PERF.minResolution, Math.round(s * 100) / 100))
    this.widget.resolutionScale = this.scale
    this.lastAdjust = now
  }

  /** Cesium's per-frame tile-processing budget (QuadtreePrimitive, private; default 5 ms). */
  private setSlice(ms: number) {
    const surface = (this.widget.scene.globe as unknown as { _surface?: { _loadQueueTimeSlice?: number } })._surface
    if (surface && typeof surface._loadQueueTimeSlice === 'number') surface._loadQueueTimeSlice = ms
  }
}
