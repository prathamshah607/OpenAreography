import { Cartesian3, Math as CesiumMath, Matrix4 } from '@cesium/core'
import type { CesiumWidget } from '@cesium/engine'
import type { MarsMoons } from './MarsMoons'
import type { MoonElements } from './marsMoonsOrbit'

export type MoonName = MoonElements['name']

/** Starting distance from each moon's centre, m: the whole body in view with room around it. */
const START_RANGE: Record<MoonName, number> = { Phobos: 60e3, Deimos: 35e3 }
/** One lap every this many seconds of real time. */
const LAP_SECONDS = 120
const DEG = Math.PI / 180
/** How far past the moon toward Mars the camera aims, in ranges: ~17° off the moon. */
const LOOK_TOWARD_MARS = 0.3

/**
 * A camera that circles Phobos or Deimos. It rides in the moon's own frame
 * (x toward Mars, z along the orbit pole); both moons are tidally locked, so
 * there Mars hangs still and the slow lap swings it out from behind the moon
 * and back. Drag turns, the wheel zooms, stop() hands the camera back.
 */
export class MoonOrbit {
  private readonly widget: CesiumWidget
  private readonly moons: MarsMoons
  private readonly suspendCamera: (on: boolean) => void
  private readonly listeners = new Set<(moon: MoonName | null) => void>()
  private moon: MoonName | null = null
  private flying = false
  /** around the orbit pole from the direction of Mars, and above the orbit plane, radians */
  private az = 0
  private el = 0
  private range = 0
  private raf = 0
  private last = 0
  private drag: { x: number; y: number } | null = null
  private readonly offUpdate: () => void

  constructor(widget: CesiumWidget, moons: MarsMoons, suspendCamera: (on: boolean) => void) {
    this.widget = widget
    this.moons = moons
    this.suspendCamera = suspendCamera
    // after MarsMoons' own preUpdate (registered first), so the frame is this frame's
    this.offUpdate = widget.scene.preUpdate.addEventListener(() => {
      if (this.moon && !this.flying) this.place()
    })
  }

  get active() {
    return this.moon
  }

  start(name: MoonName) {
    if (this.moon === name) return
    const { camera } = this.widget
    const wasActive = this.moon !== null
    this.moon = name
    // Start on the far side (az 180°: looking back at the moon with Mars
    // behind it), turned up to 35° toward the Sun so more of the moon is lit.
    // Mars is 21° in radius from Phobos and 8° from Deimos, so both keep it
    // in frame. A little above the orbit plane.
    const sun = this.sunAzimuth(name) ?? Math.PI
    // this.az is kept relative to the Sun (see pose), so the lighting holds steady as time runs
    this.az = Math.PI + CesiumMath.clamp(CesiumMath.negativePiToPi(sun - Math.PI), -35 * DEG, 35 * DEG) - sun
    this.el = 12 * DEG
    this.range = START_RANGE[name]
    camera.cancelFlight()
    if (!wasActive) {
      this.suspendCamera(true)
      this.attach()
    }

    const pose = this.pose()
    if (!pose) return
    this.flying = true
    const far = Cartesian3.distance(camera.positionWC, pose.pos)
    camera.flyTo({
      destination: pose.pos,
      orientation: { direction: pose.dir, up: pose.up },
      duration: CesiumMath.clamp(1.2 + Math.log10(Math.max(far / 1e5, 1)) * 1.2, 1.2, 4),
      complete: () => (this.flying = false),
      cancel: () => (this.flying = false),
    })
    this.last = performance.now()
    if (!this.raf) this.raf = requestAnimationFrame(this.tick)
    this.emit()
  }

  stop() {
    if (!this.moon) return
    this.moon = null
    this.flying = false
    this.widget.camera.cancelFlight()
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.detach()
    this.suspendCamera(false)
    this.widget.scene.requestRender()
    this.emit()
  }

  onChange(cb: (moon: MoonName | null) => void) {
    this.listeners.add(cb)
    cb(this.moon)
    return () => void this.listeners.delete(cb)
  }

  destroy() {
    this.stop()
    this.offUpdate()
    this.listeners.clear()
  }

  private emit() {
    for (const cb of this.listeners) cb(this.moon)
  }

  /** Camera position, direction and up in world axes for the current az/el/range. */
  private pose() {
    const M = this.moon && this.moons.frameOf(this.moon, scratchM)
    if (!M) return undefined
    const ce = Math.cos(this.el)
    // The moon turns once per orbit (Phobos: 7.6 h), so a camera fixed to it
    // sees the Sun sweep past, lit and dark, as soon as time moves. Hold the
    // angle to the Sun instead: the moon turns under a steady light.
    const az = this.az + (this.sunAzimuth(this.moon!) ?? 0)
    scratchLocal.x = this.range * ce * Math.cos(az)
    scratchLocal.y = this.range * ce * Math.sin(az)
    scratchLocal.z = this.range * Math.sin(this.el)
    const pos = Matrix4.multiplyByPoint(M, scratchLocal, new Cartesian3())
    // Look a little past the moon toward Mars (local +x): the moon sits off
    // centre and Mars, when it is behind, comes into frame instead of
    // hiding under the side panel.
    const centre = Matrix4.getTranslation(M, scratchCentre)
    const toMars = Cartesian3.normalize(Cartesian3.negate(centre, scratchTmp), scratchTmp)
    const target = Cartesian3.add(centre, Cartesian3.multiplyByScalar(toMars, this.range * LOOK_TOWARD_MARS, scratchTmp), scratchTarget)
    const dir = Cartesian3.normalize(Cartesian3.subtract(target, pos, new Cartesian3()), new Cartesian3())
    // up: the moon's orbit pole, squared up against the view direction
    const pole = Matrix4.multiplyByPointAsVector(M, Cartesian3.UNIT_Z, scratchPole)
    Cartesian3.normalize(pole, pole)
    const up = Cartesian3.subtract(pole, Cartesian3.multiplyByScalar(dir, Cartesian3.dot(pole, dir), scratchTmp), new Cartesian3())
    Cartesian3.normalize(up, up)
    return { pos, dir, up }
  }

  /** The Sun's direction around the orbit pole in the moon's frame (0 = toward Mars). */
  private sunAzimuth(name: MoonName) {
    const M = this.moons.frameOf(name, scratchM)
    if (!M) return undefined
    const inv = Matrix4.inverseTransformation(M, new Matrix4())
    const s = Matrix4.multiplyByPointAsVector(inv, this.moons.sunDirection(), scratchTmp)
    return Math.atan2(s.y, s.x)
  }

  private place() {
    const pose = this.pose()
    if (pose) this.widget.camera.setView({ destination: pose.pos, orientation: { direction: pose.dir, up: pose.up } })
  }

  private tick = (now: number) => {
    const dt = Math.min((now - this.last) / 1000, 0.1)
    this.last = now
    if (!this.flying && !this.drag) this.az += (CesiumMath.TWO_PI / LAP_SECONDS) * dt
    this.widget.scene.requestRender()
    this.raf = requestAnimationFrame(this.tick)
  }

  // ───────── drag to turn, wheel to zoom ─────────

  private attach() {
    const c = this.widget.canvas
    c.addEventListener('pointerdown', this.onDown)
    addEventListener('pointermove', this.onMove)
    addEventListener('pointerup', this.onUp)
    c.addEventListener('wheel', this.onWheel, { passive: false })
  }

  private detach() {
    const c = this.widget.canvas
    c.removeEventListener('pointerdown', this.onDown)
    removeEventListener('pointermove', this.onMove)
    removeEventListener('pointerup', this.onUp)
    c.removeEventListener('wheel', this.onWheel)
    this.drag = null
  }

  private onDown = (e: PointerEvent) => {
    this.drag = { x: e.clientX, y: e.clientY }
  }

  private onMove = (e: PointerEvent) => {
    if (!this.drag || this.flying) return
    this.az -= (e.clientX - this.drag.x) * 0.3 * DEG
    this.el = CesiumMath.clamp(this.el + (e.clientY - this.drag.y) * 0.3 * DEG, -80 * DEG, 80 * DEG)
    this.drag = { x: e.clientX, y: e.clientY }
  }

  private onUp = () => {
    this.drag = null
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault()
    if (!this.moon || this.flying) return
    const min = this.moons.radiusOf(this.moon) * 1.6
    this.range = CesiumMath.clamp(this.range * Math.exp(e.deltaY * 0.0015), min, 3_000e3)
  }
}

const scratchM = new Matrix4()
const scratchLocal = new Cartesian3()
const scratchCentre = new Cartesian3()
const scratchPole = new Cartesian3()
const scratchTmp = new Cartesian3()
const scratchTarget = new Cartesian3()
