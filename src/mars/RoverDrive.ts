import { Cartesian2, Cartesian3, Cartographic, Math as CesiumMath, Matrix4, PerspectiveFrustum } from '@cesium/core'
import { Axis, DirectionalLight, Model, type CesiumWidget } from '@cesium/engine'

/**
 * Drive the Curiosity rover anywhere on the globe.
 *
 * The model (public/models/curiosity.glb, built by scripts/stl_to_glb.py from
 * "Curiosity Rover.stl" by Fac-tory-o, CC BY-SA 4.0, Wikimedia Commons) is in
 * metres with +X right, +Y forward, +Z up, origin on the ground between the
 * wheels, so its model matrix is just [right forward up position].
 *
 * Physics, deliberately arcade: a bicycle model for steering, Mars gravity
 * along the slope and when airborne, and no top speed at all: past 200 km/h
 * the throttle keeps compounding, so holding W takes you to thousands of km/h
 * within seconds. Steering is limited to a fixed turn rate above 200 km/h so
 * it stays drivable. Heights are the rendered (exaggerated) terrain, so the rover sits
 * on what you see.
 *
 * Keys: W/S or ↑/↓ throttle and brake/reverse, A/D or ←/→ steer, Space brake,
 * C cruise control (hold the current speed; W raises it, S or Space cancels),
 * V switch camera, R put back on its wheels. Mouse drag looks around, wheel
 * changes the chase distance.
 */

export type DriveView = 'behind' | 'first'
export interface DriveState {
  active: boolean
  /** flying in, or waiting for the ground under a teleport */
  loading: boolean
  view: DriveView
  /** signed, km/h */
  kmh: number
  airborne: boolean
  /** cruise control engaged */
  cruise: boolean
  lat: number
  lon: number
}

const MODEL_URL = `${import.meta.env.BASE_URL}models/curiosity.glb`
const KMH = 1 / 3.6
/** Reference speed for steering and FOV: not a limit. */
const V_REF = 200 * KMH
const V_REV = 30 * KMH
const ACCEL = 10 // m/s² from rest
/** Extra acceleration per m/s of speed: the throttle compounds, e-folding every 1/ACCEL_GROWTH s. */
const ACCEL_GROWTH = 0.25
/** Cruise control won't engage below this, m/s. */
const CRUISE_MIN = 1
const BRAKE = 18
const ROLL_DRAG = 1.2 // m/s² coasting
const G = 3.721 // Mars
const WHEELBASE = 2.2
const PROBE = 1.4 // half the footprint used to read the slope, m
const STEER_LOW = CesiumMath.toRadians(30)
const STEER_HIGH = CesiumMath.toRadians(2.5)
/** Mastcam, in model metres (right, forward, up). */
const MAST_EYE = new Cartesian3(0.53, 1.0, 1.98)
const CHASE_MIN = 4
const CHASE_MAX = 80
const FOV = CesiumMath.toRadians(60)
const FOV_BOOST = CesiumMath.toRadians(18)
/** Parked rovers closer than this to the camera are resumed rather than respawned, m. */
const RESUME_RANGE = 3000

const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'])

export class RoverDrive {
  private readonly widget: CesiumWidget
  private readonly sampleElevation: (lat: number, lon: number) => Promise<number | undefined>
  private readonly suspendCamera: (on: boolean) => void
  private readonly sunLit: () => boolean
  private readonly listeners = new Set<(s: DriveState) => void>()
  private readonly keys = new Set<string>()
  private readonly flatLight = new DirectionalLight({ direction: new Cartesian3(0, 0, -1), intensity: 2.2 })

  private model: Model | undefined
  private modelLoading: Promise<Model> | undefined
  private active = false
  private loading = false
  private view: DriveView = 'behind'
  private raf = 0
  private last = 0
  private lastEmit = 0
  private token = 0
  /** after a spawn or teleport: ride the ground while finer terrain tiles stream in */
  private settling = false
  private settleStart = 0
  private settleCalm = 0

  // rover state
  private lon = 0
  private lat = 0
  private h = 0
  private vz = 0
  private heading = 0
  private speed = 0
  private steer = 0
  /** cruise control set speed, m/s; 0 when off */
  private cruise = 0
  private slopeF = 0
  private slopeR = 0
  private airborne = false
  private lastGround: number | undefined

  // camera state
  private chaseHeading = 0
  private chaseDist = 13
  private lookYaw = 0
  private lookPitch = 0
  private dragging = false
  private dragAt = new Cartesian2()

  // per-frame vectors in the fixed frame
  private readonly P = new Cartesian3()
  private readonly E = new Cartesian3()
  private readonly N = new Cartesian3()
  private readonly U = new Cartesian3()
  private readonly fwdFlat = new Cartesian3()
  private readonly rightFlat = new Cartesian3()
  private readonly F = new Cartesian3()
  private readonly R = new Cartesian3()
  private readonly Up = new Cartesian3()
  private readonly matrix = new Matrix4()

  constructor(
    widget: CesiumWidget,
    opts: {
      sampleElevation: (lat: number, lon: number) => Promise<number | undefined>
      /** hand the camera over (true) or back (false) */
      suspendCamera: (on: boolean) => void
      /** the scene is lit by the real Sun (otherwise the rover brings its own light) */
      sunLit: () => boolean
    },
  ) {
    this.widget = widget
    this.sampleElevation = opts.sampleElevation
    this.suspendCamera = opts.suspendCamera
    this.sunLit = opts.sunLit
  }

  get isActive() {
    return this.active
  }

  state(): DriveState {
    return {
      active: this.active,
      loading: this.loading,
      view: this.view,
      kmh: this.speed * 3.6,
      airborne: this.airborne,
      cruise: this.cruise > 0,
      lat: CesiumMath.toDegrees(this.lat),
      lon: CesiumMath.toDegrees(this.lon),
    }
  }

  onChange(cb: (s: DriveState) => void) {
    this.listeners.add(cb)
    cb(this.state())
    return () => void this.listeners.delete(cb)
  }

  private emit() {
    const s = this.state()
    for (const cb of this.listeners) cb(s)
  }

  // ───────── lifecycle ─────────

  private loadModel() {
    this.modelLoading ??= Model.fromGltfAsync({
      url: MODEL_URL,
      // the GLB is already in the frame we want: no axis correction
      upAxis: Axis.Z,
      forwardAxis: Axis.X,
      minimumPixelSize: 0,
      // its position is already on the exaggerated terrain; don't stretch it again
      enableVerticalExaggeration: false,
    }).then((m) => {
      this.widget.scene.primitives.add(m)
      this.model = m
      this.placeModel()
      return m
    })
    return this.modelLoading
  }

  /** Spawn under the centre of the view (or resume a parked rover nearby) and take the wheel. */
  async start() {
    if (this.active) return
    const { scene, camera } = this.widget
    const token = ++this.token
    this.active = true
    this.loading = true
    camera.cancelFlight()
    this.suspendCamera(true)
    this.attachInput()
    this.emit()

    const parked = this.model && Cartesian3.distance(camera.positionWC, this.P) < RESUME_RANGE
    if (!parked) {
      const canvas = this.widget.canvas
      const ray = camera.getPickRay(new Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2))
      const hit = ray && scene.globe.pick(ray, scene)
      const c = hit ? Cartographic.fromCartesian(hit, scene.ellipsoid) : camera.positionCartographic
      this.heading = camera.heading
      await this.placeAt(c.latitude, c.longitude)
      if (token !== this.token) return
    }
    this.chaseHeading = this.heading
    this.lookYaw = 0
    this.lookPitch = 0
    try {
      await this.loadModel()
    } catch (e) {
      console.error('rover model:', e)
      this.stop()
      return
    }
    if (token !== this.token) return

    // fly in to the chase position, then hand over to the loop
    this.frame()
    const { pos, dir, up } = this.chasePose()
    const far = Cartesian3.distance(camera.positionWC, pos)
    await new Promise<void>((resolve) =>
      camera.flyTo({
        destination: pos,
        orientation: { direction: dir, up },
        duration: far < 200 ? 0.6 : CesiumMath.clamp(1 + Math.log10(far / 200) * 0.8, 1, 4),
        complete: resolve,
        cancel: resolve,
      }),
    )
    if (token !== this.token) return
    this.beginSettle()
    this.raf = requestAnimationFrame(this.tick)
  }

  private beginSettle() {
    this.settling = true
    this.settleStart = this.last = performance.now()
    this.settleCalm = 0
  }

  /** Hold the rover on the ground until the terrain under it stops refining. */
  private settle(now: number, dt: number) {
    const { globe } = this.widget.scene
    const g = globe.getHeight(new Cartographic(this.lon, this.lat))
    if (g === undefined) return
    const moved = this.lastGround === undefined ? Infinity : Math.abs(g - this.lastGround)
    this.lastGround = g
    this.h = g
    this.vz = 0
    this.airborne = false
    this.settleCalm = moved < 0.05 && globe.tilesLoaded ? this.settleCalm + dt : 0
    if (this.settleCalm > 0.4 || now - this.settleStart > 8000) {
      this.settling = false
      this.loading = false
      this.emit()
    }
  }

  /** Leave the rover parked where it is and give the camera back. */
  stop() {
    if (!this.active) return
    this.token++
    this.active = false
    this.loading = false
    this.settling = false
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.detachInput()
    this.speed = 0
    this.steer = 0
    this.cruise = 0
    const { camera, scene } = this.widget
    camera.cancelFlight()
    if (camera.frustum instanceof PerspectiveFrustum) camera.frustum.fov = FOV
    if (this.view === 'first' && this.model) {
      const { pos, dir, up } = this.chasePose()
      camera.setView({ destination: pos, orientation: { direction: dir, up } })
    }
    this.suspendCamera(false)
    scene.requestRender()
    this.emit()
  }

  /** Move the rover somewhere else, keeping the wheel. */
  async teleport(latDeg: number, lonDeg: number) {
    if (!this.active) return
    const token = ++this.token
    this.loading = true
    this.emit()
    await this.placeAt(CesiumMath.toRadians(latDeg), CesiumMath.toRadians(lonDeg))
    if (token !== this.token) return
    this.chaseHeading = this.heading
    this.beginSettle()
    if (!this.raf) this.raf = requestAnimationFrame(this.tick)
  }

  setView(v: DriveView) {
    this.view = v
    this.lookYaw = 0
    this.lookPitch = 0
    this.emit()
  }

  destroy() {
    this.stop()
    this.listeners.clear()
    if (this.model && !this.model.isDestroyed()) this.widget.scene.primitives.remove(this.model)
  }

  private async placeAt(lat: number, lon: number) {
    const { scene } = this.widget
    this.lat = CesiumMath.clamp(lat, -CesiumMath.toRadians(89.5), CesiumMath.toRadians(89.5))
    this.lon = lon
    this.speed = 0
    this.steer = 0
    this.cruise = 0
    this.vz = 0
    this.slopeF = this.slopeR = 0
    const here = scene.globe.getHeight(new Cartographic(this.lon, this.lat))
    const g = here ?? ((await this.sampleElevation(CesiumMath.toDegrees(this.lat), CesiumMath.toDegrees(this.lon))) ?? 0) * scene.verticalExaggeration
    this.h = g + 0.5
    this.lastGround = g
    this.airborne = true
    this.frame()
    this.placeModel()
  }

  // ───────── input ─────────

  private attachInput() {
    addEventListener('keydown', this.onKeyDown)
    addEventListener('keyup', this.onKeyUp)
    addEventListener('blur', this.onBlur)
    const c = this.widget.canvas
    c.addEventListener('pointerdown', this.onPointerDown)
    addEventListener('pointermove', this.onPointerMove)
    addEventListener('pointerup', this.onPointerUp)
    c.addEventListener('wheel', this.onWheel, { passive: false })
  }

  private detachInput() {
    removeEventListener('keydown', this.onKeyDown)
    removeEventListener('keyup', this.onKeyUp)
    removeEventListener('blur', this.onBlur)
    const c = this.widget.canvas
    c.removeEventListener('pointerdown', this.onPointerDown)
    removeEventListener('pointermove', this.onPointerMove)
    removeEventListener('pointerup', this.onPointerUp)
    c.removeEventListener('wheel', this.onWheel)
    this.keys.clear()
    this.dragging = false
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return
    if (e.code === 'KeyV' && !e.repeat) return this.setView(this.view === 'behind' ? 'first' : 'behind')
    if (e.code === 'KeyR' && !e.repeat) {
      this.vz = 0
      this.speed = 0
      this.cruise = 0
      this.slopeF = this.slopeR = 0
      const g = this.widget.scene.globe.getHeight(new Cartographic(this.lon, this.lat))
      if (g !== undefined) this.h = g + 0.5
      return
    }
    if (e.code === 'KeyC' && !e.repeat) {
      this.cruise = this.cruise > 0 || this.speed < CRUISE_MIN ? 0 : this.speed
      return this.emit()
    }
    if (!KEYS.has(e.code)) return
    e.preventDefault()
    this.keys.add(e.code)
  }

  private onKeyUp = (e: KeyboardEvent) => void this.keys.delete(e.code)
  private onBlur = () => this.keys.clear()

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 2) return
    this.dragging = true
    this.dragAt.x = e.clientX
    this.dragAt.y = e.clientY
  }

  private onPointerMove = (e: PointerEvent) => {
    if (!this.dragging) return
    const k = CesiumMath.toRadians(0.25)
    this.lookYaw += (e.clientX - this.dragAt.x) * k
    this.lookPitch = CesiumMath.clamp(this.lookPitch - (e.clientY - this.dragAt.y) * k, -1.2, 1.2)
    this.dragAt.x = e.clientX
    this.dragAt.y = e.clientY
  }

  private onPointerUp = () => {
    this.dragging = false
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault()
    if (this.view !== 'behind') return
    this.chaseDist = CesiumMath.clamp(this.chaseDist * Math.exp(e.deltaY * 0.0015), CHASE_MIN, CHASE_MAX)
  }

  // ───────── simulation ─────────

  private tick = (now: number) => {
    if (!this.active) return
    const dt = Math.min(0.05, (now - this.last) / 1000)
    this.last = now
    if (this.settling) this.settle(now, dt)
    else if (!this.loading) this.step(dt)
    this.frame()
    this.placeModel()
    this.placeCamera(dt)
    this.widget.scene.requestRender()
    if (now - this.lastEmit > 80) {
      this.lastEmit = now
      this.emit()
    }
    this.raf = requestAnimationFrame(this.tick)
  }

  private step(dt: number) {
    const k = (c: string) => (this.keys.has(c) ? 1 : 0)
    const throttle = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown')
    const steerIn = k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft')
    const braking = this.keys.has('Space')
    let v = this.speed
    const grip = this.airborne ? 0 : 1
    // braking or backing off cancels cruise
    if (this.cruise > 0 && (braking || throttle < 0)) {
      this.cruise = 0
      this.emit()
    }

    // throttle, brakes, rolling drag
    let a = 0
    if (braking) a = -Math.sign(v) * BRAKE
    else if (throttle > 0) a = v < 0 ? BRAKE : ACCEL + v * ACCEL_GROWTH
    else if (throttle < 0) a = v > 0 ? -BRAKE : -ACCEL * 0.6 * Math.max(0, 1 - (-v / V_REV) ** 2)
    else a = -Math.sign(v) * (ROLL_DRAG + Math.abs(v) * 0.015)
    // gravity along the slope (slopeF is rise over run going forward)
    a -= G * Math.sin(Math.atan(this.slopeF))
    const before = v
    v += a * dt * grip
    // brakes and drag stop the rover; they do not reverse it
    if ((braking || throttle === 0) && before !== 0 && Math.sign(v) !== Math.sign(before) && Math.abs(this.slopeF) < 0.15) v = 0
    // cruise: hold the set speed on the ground (the engine fights slopes and drag); W raises it
    if (this.cruise > 0) {
      if (throttle > 0) this.cruise = Math.max(this.cruise, v)
      else if (grip) v = this.cruise
    }
    this.speed = Math.max(v, -V_REV)

    // steering: full lock when slow, a few degrees at 200 km/h, then a constant turn rate beyond
    const vAbs = Math.abs(this.speed)
    const t = Math.min(vAbs / V_REF, 1)
    let lock = STEER_LOW + (STEER_HIGH - STEER_LOW) * Math.sqrt(t)
    if (vAbs > V_REF) lock = Math.atan((Math.tan(STEER_HIGH) * V_REF) / vAbs)
    this.steer += (steerIn * lock - this.steer) * (1 - Math.exp(-6 * dt))
    this.heading = CesiumMath.zeroToTwoPi(this.heading + ((this.speed * Math.tan(this.steer)) / WHEELBASE) * dt * grip)

    // move along the surface
    const { scene } = this.widget
    const R = scene.ellipsoid.maximumRadius
    const d = this.speed * dt
    const dN = Math.cos(this.heading) * d
    const dE = Math.sin(this.heading) * d
    this.lat = CesiumMath.clamp(this.lat + dN / R, -CesiumMath.toRadians(89.5), CesiumMath.toRadians(89.5))
    this.lon = CesiumMath.negativePiToPi(this.lon + dE / (R * Math.max(Math.cos(this.lat), 1e-6)))

    // vertical: ballistic, the ground pushes up; crests launch you
    const globe = scene.globe
    const g = globe.getHeight(new Cartographic(this.lon, this.lat)) ?? this.lastGround ?? this.h
    let dg = this.lastGround === undefined ? 0 : g - this.lastGround
    this.lastGround = g
    // Steeper than any real slope over this step: a finer terrain tile swapped
    // in, not a cliff. Move with it rather than launching or dropping.
    if (Math.abs(dg) > Math.abs(this.speed) * dt * 2 + 0.3) {
      this.h += dg
      dg = 0
    }
    const groundRate = dg / dt
    this.vz -= G * dt
    this.h += this.vz * dt
    if (this.h <= g + 0.05) {
      // on the ground: ride it. A tile swapping in can jump the height; cap the kick.
      this.vz = CesiumMath.clamp(groundRate, -Infinity, Math.abs(this.speed) * 0.6 + 2)
      if (this.h < g) this.h = g
      this.airborne = false
    } else if (this.h > g + 0.4) {
      this.airborne = true
    }

    // slope under the wheels, smoothed (keep the last one in the air)
    if (!this.airborne) {
      const hAt = (fwd: number, right: number) => {
        const dn = Math.cos(this.heading) * fwd - Math.sin(this.heading) * right
        const de = Math.sin(this.heading) * fwd + Math.cos(this.heading) * right
        const c = new Cartographic(this.lon + de / (R * Math.max(Math.cos(this.lat), 1e-6)), this.lat + dn / R)
        return globe.getHeight(c) ?? g
      }
      const sf = (hAt(PROBE, 0) - hAt(-PROBE, 0)) / (2 * PROBE)
      const sr = (hAt(0, PROBE) - hAt(0, -PROBE)) / (2 * PROBE)
      const s = 1 - Math.exp(-10 * dt)
      this.slopeF += (CesiumMath.clamp(sf, -3, 3) - this.slopeF) * s
      this.slopeR += (CesiumMath.clamp(sr, -3, 3) - this.slopeR) * s
    }
  }

  /** Recompute the local frame and the rover's axes from lat/lon/h/heading/slope. */
  private frame() {
    const { lat, lon } = this
    const sl = Math.sin(lat)
    const cl = Math.cos(lat)
    const so = Math.sin(lon)
    const co = Math.cos(lon)
    Cartesian3.fromElements(-so, co, 0, this.E)
    Cartesian3.fromElements(-sl * co, -sl * so, cl, this.N)
    Cartesian3.fromElements(cl * co, cl * so, sl, this.U)
    Cartesian3.fromRadians(lon, lat, this.h, this.widget.scene.ellipsoid, this.P)

    const ch = Math.cos(this.heading)
    const sh = Math.sin(this.heading)
    lin(this.N, ch, this.E, sh, this.fwdFlat)
    lin(this.E, ch, this.N, -sh, this.rightFlat)
    // up = normal of the slope; forward along it; right completes the frame
    const t = new Cartesian3()
    lin(this.U, 1, this.fwdFlat, -this.slopeF, this.Up)
    Cartesian3.add(this.Up, Cartesian3.multiplyByScalar(this.rightFlat, -this.slopeR, t), this.Up)
    Cartesian3.normalize(this.Up, this.Up)
    lin(this.fwdFlat, 1, this.U, this.slopeF, this.F)
    // remove any leftover tilt toward right so F ⟂ Up exactly
    Cartesian3.subtract(this.F, Cartesian3.multiplyByScalar(this.Up, Cartesian3.dot(this.F, this.Up), t), this.F)
    Cartesian3.normalize(this.F, this.F)
    Cartesian3.cross(this.F, this.Up, this.R)
  }

  private placeModel() {
    const m = this.model
    if (!m) return
    const { R, F, Up, P } = this
    Matrix4.fromArray(
      // column-major: right, forward, up, position
      [R.x, R.y, R.z, 0, F.x, F.y, F.z, 0, Up.x, Up.y, Up.z, 0, P.x, P.y, P.z, 1],
      0,
      this.matrix,
    )
    m.modelMatrix = this.matrix
    if (!this.sunLit() && this.widget.scene.light !== this.flatLight) this.widget.scene.light = this.flatLight
    if (this.widget.scene.light === this.flatLight) {
      // from above, ahead and to the right of the rover, whatever it is doing
      const d = this.flatLight.direction
      lin(this.U, -1, this.fwdFlat, -0.5, d)
      Cartesian3.add(d, Cartesian3.multiplyByScalar(this.rightFlat, 0.35, new Cartesian3()), d)
      Cartesian3.normalize(d, d)
    }
  }

  /** Chase camera: behind and above, heading lagging the rover's. */
  private chasePose(yaw = 0, pitch = 0) {
    const target = Cartesian3.add(this.P, Cartesian3.multiplyByScalar(this.U, 1.3, new Cartesian3()), new Cartesian3())
    const h = this.chaseHeading + yaw
    const p = CesiumMath.clamp(CesiumMath.toRadians(14) - pitch, CesiumMath.toRadians(-5), CesiumMath.toRadians(85))
    const back = lin(this.N, -Math.cos(h), this.E, -Math.sin(h), new Cartesian3())
    const off = lin(back, Math.cos(p), this.U, Math.sin(p), new Cartesian3())
    const pos = Cartesian3.add(target, Cartesian3.multiplyByScalar(off, this.chaseDist, off), new Cartesian3())

    // keep the camera out of the ground
    const { scene } = this.widget
    const c = Cartographic.fromCartesian(pos, scene.ellipsoid)
    const g = c && scene.globe.getHeight(c)
    if (c && g !== undefined && c.height < g + 1) Cartesian3.fromRadians(c.longitude, c.latitude, g + 1, scene.ellipsoid, pos)

    // aim a little past and above the rover, so it sits in the lower third with the road ahead in view
    const aim = lin(back, -2, this.U, 0.6, new Cartesian3())
    Cartesian3.add(aim, target, aim)
    const dir = Cartesian3.normalize(Cartesian3.subtract(aim, pos, new Cartesian3()), new Cartesian3())
    const right = Cartesian3.normalize(Cartesian3.cross(dir, this.U, new Cartesian3()), new Cartesian3())
    const up = Cartesian3.cross(right, dir, new Cartesian3())
    return { pos, dir, up }
  }

  private placeCamera(dt: number) {
    const { camera } = this.widget
    camera.cancelFlight()
    // the chase view swings round after the rover; drag offsets drift home once moving
    const dh = CesiumMath.negativePiToPi(this.heading - this.chaseHeading)
    this.chaseHeading += dh * (1 - Math.exp(-3.5 * dt))
    if (!this.dragging && Math.abs(this.speed) > 2) {
      const s = Math.exp(-1.2 * dt)
      this.lookYaw *= s
      this.lookPitch *= s
    }

    const frustum = camera.frustum
    if (frustum instanceof PerspectiveFrustum) {
      const target = FOV + FOV_BOOST * Math.min(Math.abs(this.speed) / V_REF, 1) ** 2
      const fov = frustum.fov ?? FOV
      frustum.fov = fov + (target - fov) * (1 - Math.exp(-3 * dt))
    }

    if (this.view === 'behind') {
      const { pos, dir, up } = this.chasePose(this.lookYaw, this.lookPitch)
      camera.setView({ destination: pos, orientation: { direction: dir, up } })
      return
    }
    // first person: the Mastcam, looking along the rover's own axes
    const { R, F, Up } = this
    const pos = Cartesian3.clone(this.P)
    Cartesian3.add(pos, Cartesian3.multiplyByScalar(R, MAST_EYE.x, new Cartesian3()), pos)
    Cartesian3.add(pos, Cartesian3.multiplyByScalar(F, MAST_EYE.y, new Cartesian3()), pos)
    Cartesian3.add(pos, Cartesian3.multiplyByScalar(Up, MAST_EYE.z, new Cartesian3()), pos)
    const y = this.lookYaw
    const p = this.lookPitch - CesiumMath.toRadians(6)
    const dir = lin(F, Math.cos(p) * Math.cos(y), R, Math.cos(p) * Math.sin(y), new Cartesian3())
    Cartesian3.add(dir, Cartesian3.multiplyByScalar(Up, Math.sin(p), new Cartesian3()), dir)
    Cartesian3.normalize(dir, dir)
    const right = Cartesian3.normalize(Cartesian3.cross(dir, Up, new Cartesian3()), new Cartesian3())
    const up = Cartesian3.cross(right, dir, new Cartesian3())
    camera.setView({ destination: pos, orientation: { direction: dir, up } })
  }
}

/** a·x + b·y */
function lin(a: Cartesian3, x: number, b: Cartesian3, y: number, out: Cartesian3) {
  out.x = a.x * x + b.x * y
  out.y = a.y * x + b.y * y
  out.z = a.z * x + b.z * y
  return out
}

function isTyping(t: EventTarget | null) {
  return t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
}
