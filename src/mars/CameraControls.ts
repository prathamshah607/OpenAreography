import { BoundingSphere, Cartesian2, Cartesian3, Cartographic, FixedFrameTransforms, HeadingPitchRange, Math as CesiumMath, Matrix4 } from '@cesium/core'
import {
  CameraEventType,
  KeyboardEventModifier,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  type CesiumWidget,
} from '@cesium/engine'

/** Closest the camera is allowed to the rendered (exaggerated) terrain, metres. */
export const CLEARANCE = 0.05
/** Horizontal speed, in multiples of the height above ground per second (at speed ×1). */
const SPEED = 0.8
/** Slowest horizontal speed, metres per second at ×1, so you can still move when almost touching the ground. */
const MIN_SPEED = 0.25
const BOOST = 4 // Shift
const CLIMB_RATE = 1.2 // e-folds of height per second (Q / E)
const TURN_RATE = CesiumMath.toRadians(70) // rad/s (←/→)
const TILT_RATE = CesiumMath.toRadians(50) // rad/s (↑/↓)
const ROLL_RATE = CesiumMath.toRadians(60) // rad/s (Z / C)
/** Mouse look (pointer lock), radians per pixel at speed ×1. */
const LOOK_SENS = CesiumMath.toRadians(0.12)
/** How quickly velocity follows the keys (1/s); lower = floatier. */
const RESPONSE = 7
/** How quickly the followed ground height catches up (1/s); smooths DEM steps. */
const GROUND_FOLLOW = 5

/** Touch is less precise and has no wheel: pinch zoom and flick momentum are boosted. */
const TOUCH_ZOOM_BOOST = 1.8
/** Trackpad pinch arrives as tiny ctrl+wheel deltas (px); scale to the size of a wheel notch. */
const PINCH_WHEEL_GAIN = 6
/** Safari's gesturechange scale delta → wheel pixels. */
const GESTURE_WHEEL_GAIN = 400

/** Speed dial: speed = 2^speedExp. −20 is about a millionth. */
export const SPEED_EXP_MIN = -20
export const SPEED_EXP_MAX = 6

export type FlightMode = 'terrain' | 'free'
export interface ControlSettings {
  /** terrain: level flight that hugs the ground. free: 6-DOF, moves along the view axes, no horizon lock. */
  mode: FlightMode
  /** speed multiplier exponent, base 2; applies to every key, mouse look and wheel zoom */
  speedExp: number
  /** inertia on mouse drags; off gives exact stops */
  inertia: boolean
  /** pointer-lock mouse look is active */
  mouseLook: boolean
}

const STORE = 'mx.controls'
const DEFAULTS: ControlSettings = { mode: 'terrain', speedExp: 0, inertia: true, mouseLook: false }

const HOLD_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyZ', 'KeyC',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight',
])

type Axes = { fwd: number; right: number; climb: number; yaw: number; tilt: number; roll: number }
const ZERO: Axes = { fwd: 0, right: 0, climb: 0, yaw: 0, tilt: 0, roll: 0 }

/**
 * Camera input on top of Cesium's ScreenSpaceCameraController:
 *
 * Mouse (Cesium's controller, remapped):
 *   left-drag            grab and drag the planet
 *   right-drag           orbit around the point under the cursor
 *   middle / ctrl-drag   orbit too
 *   shift-drag           look around from where you are
 *   wheel / pinch        zoom toward the cursor (scaled by the speed dial)
 *   double-click         fly in toward that point
 *
 * Keyboard (ours), every rate scaled by the speed dial:
 *   W/S A/D              forward/back, strafe (speed scales with height)
 *   Q/E                  down/up
 *   ←/→ ↑/↓              turn, tilt
 *   Z/C                  roll
 *   Shift                ×4
 *   [ / ]                halve / double the speed dial;  \ resets it
 *   G                    terrain-following ↔ free 6-DOF flight
 *   F                    mouse look (pointer lock); Esc leaves it
 *   R                    level the horizon (roll 0)
 */
export class CameraControls {
  private readonly widget: CesiumWidget
  private readonly handler: ScreenSpaceEventHandler
  private readonly keys = new Set<string>()
  private readonly listeners = new Set<(s: ControlSettings) => void>()
  private settings: ControlSettings
  private vel: Axes = { ...ZERO }
  private ground: number | undefined
  private raf = 0
  private last = 0
  private suspended = false
  private pointerType: string = 'mouse'

  constructor(widget: CesiumWidget) {
    this.widget = widget
    const ctl = widget.scene.screenSpaceCameraController
    ctl.rotateEventTypes = CameraEventType.LEFT_DRAG
    ctl.translateEventTypes = CameraEventType.LEFT_DRAG
    ctl.zoomEventTypes = [CameraEventType.WHEEL, CameraEventType.PINCH]
    ctl.tiltEventTypes = [
      CameraEventType.RIGHT_DRAG,
      CameraEventType.MIDDLE_DRAG,
      CameraEventType.PINCH,
      { eventType: CameraEventType.LEFT_DRAG, modifier: KeyboardEventModifier.CTRL },
    ]
    ctl.lookEventTypes = [{ eventType: CameraEventType.LEFT_DRAG, modifier: KeyboardEventModifier.SHIFT }]
    ctl.minimumZoomDistance = CLEARANCE
    // During wheel inertia Cesium only re-picks the terrain once it was last
    // within ~2 km; otherwise it takes height above the ellipsoid as the
    // distance to the ground. Below the datum (Valles Marineris, Hellas) that
    // is ≤ 0, and zoom reverses and bounces you up. Pick whenever it would
    // without inertia.
    ctl.minimumPickingTerrainDistanceWithInertia = ctl.minimumPickingTerrainHeight
    ctl.maximumZoomDistance = 40_000_000
    // let the terrain come right up to the lens
    widget.camera.frustum.near = 0.01

    let saved: Partial<ControlSettings> = {}
    try {
      saved = JSON.parse(localStorage.getItem(STORE) ?? '{}')
    } catch {
      // ignore
    }
    this.settings = { ...DEFAULTS, ...saved, mouseLook: false }
    this.applyMouseSettings()

    this.handler = new ScreenSpaceEventHandler(widget.canvas)
    this.handler.setInputAction(
      (e: { position: Cartesian2 }) => this.diveTo(e.position),
      ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
    )

    // capture phase: run before Cesium's own listeners on the canvas
    const c = widget.canvas
    c.addEventListener('pointerdown', this.onPointerDown, { capture: true, passive: true })
    c.addEventListener('wheel', this.onWheel, { capture: true, passive: false })
    c.addEventListener('gesturestart', this.onGesture as EventListener, { passive: false })
    c.addEventListener('gesturechange', this.onGesture as EventListener, { passive: false })
    c.addEventListener('gestureend', this.onGesture as EventListener, { passive: false })

    addEventListener('keydown', this.onKeyDown)
    addEventListener('keyup', this.onKeyUp)
    addEventListener('blur', this.onBlur)
    document.addEventListener('pointerlockchange', this.onLockChange)
    document.addEventListener('mousemove', this.onMouseMove)
  }

  destroy() {
    const c = this.widget.canvas
    c.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
    c.removeEventListener('wheel', this.onWheel, { capture: true })
    c.removeEventListener('gesturestart', this.onGesture as EventListener)
    c.removeEventListener('gesturechange', this.onGesture as EventListener)
    c.removeEventListener('gestureend', this.onGesture as EventListener)
    removeEventListener('keydown', this.onKeyDown)
    removeEventListener('keyup', this.onKeyUp)
    removeEventListener('blur', this.onBlur)
    document.removeEventListener('pointerlockchange', this.onLockChange)
    document.removeEventListener('mousemove', this.onMouseMove)
    if (document.pointerLockElement === this.widget.canvas) document.exitPointerLock()
    cancelAnimationFrame(this.raf)
    if (!this.handler.isDestroyed()) this.handler.destroy()
    this.listeners.clear()
  }

  /** Hand the camera to something else (the rover): no keys, no mouse, no pointer lock. */
  setSuspended(on: boolean) {
    this.suspended = on
    this.keys.clear()
    this.vel = { ...ZERO }
    const ctl = this.widget.scene.screenSpaceCameraController
    ctl.enableInputs = !on
    if (on && document.pointerLockElement === this.widget.canvas) document.exitPointerLock()
  }

  // ───────── settings ─────────

  getSettings(): ControlSettings {
    return { ...this.settings }
  }

  /** The speed dial as a plain multiplier. */
  get speed() {
    return 2 ** this.settings.speedExp
  }

  setSettings(patch: Partial<ControlSettings>) {
    const next = { ...this.settings, ...patch }
    next.speedExp = CesiumMath.clamp(Math.round(next.speedExp), SPEED_EXP_MIN, SPEED_EXP_MAX)
    if (next.mouseLook !== this.settings.mouseLook) {
      // the actual state follows pointerlockchange
      if (next.mouseLook) void this.widget.canvas.requestPointerLock()
      else if (document.pointerLockElement) document.exitPointerLock()
      next.mouseLook = this.settings.mouseLook
    }
    this.settings = next
    this.applyMouseSettings()
    try {
      const { mouseLook: _, ...keep } = next
      localStorage.setItem(STORE, JSON.stringify(keep))
    } catch {
      // private mode
    }
    this.emit()
  }

  onSettings(cb: (s: ControlSettings) => void) {
    this.listeners.add(cb)
    cb(this.getSettings())
    return () => void this.listeners.delete(cb)
  }

  private emit() {
    const s = this.getSettings()
    for (const cb of this.listeners) cb(s)
  }

  private applyMouseSettings() {
    const ctl = this.widget.scene.screenSpaceCameraController
    // Cesium's default wheel zoom is 5; scale it with the dial, never to zero
    const touch = this.pointerType === 'touch'
    ctl.zoomFactor = Math.max(5 * Math.min(this.speed, 1) * (touch ? TOUCH_ZOOM_BOOST : 1), 1e-6)
    const on = this.settings.inertia
    ctl.inertiaSpin = on ? (touch ? 0.93 : 0.9) : 0
    ctl.inertiaTranslate = on ? (touch ? 0.93 : 0.9) : 0
    ctl.inertiaZoom = on ? (touch ? 0.88 : 0.8) : 0
  }

  // ───────── device profiles: mouse / trackpad / touch ─────────

  private onPointerDown = (e: PointerEvent) => {
    const type = e.pointerType === 'touch' || e.pointerType === 'pen' ? 'touch' : 'mouse'
    if (type === this.pointerType) return
    this.pointerType = type
    this.applyMouseSettings()
  }

  /**
   * Trackpad pinch (Chrome/Edge/Firefox) arrives as a wheel event with ctrlKey
   * set, which Cesium files under Ctrl+wheel (nothing) and the browser would
   * use to zoom the page. Re-send it as a plain wheel zoom at the cursor.
   */
  private onWheel = (e: WheelEvent) => {
    if (!e.isTrusted || !e.ctrlKey) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (this.suspended) return
    const px = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 16 : e.deltaY
    this.sendWheel(e.clientX, e.clientY, px * PINCH_WHEEL_GAIN)
  }

  private sendWheel(clientX: number, clientY: number, deltaY: number) {
    this.widget.canvas.dispatchEvent(
      new WheelEvent('wheel', { clientX, clientY, deltaY, deltaMode: WheelEvent.DOM_DELTA_PIXEL, bubbles: true, cancelable: true }),
    )
  }

  /** Safari (macOS) reports trackpad pinch as gesture events, not ctrl+wheel. */
  private lastScale = 1
  private onGesture = (e: Event & { scale: number; clientX: number; clientY: number }) => {
    e.preventDefault()
    // iOS also fires these for touch pinches, which Cesium already handles
    if (this.suspended || this.pointerType === 'touch') return
    if (e.type === 'gesturechange') {
      // pinch out (scale up) = zoom in = negative wheel deltaY
      this.sendWheel(e.clientX, e.clientY, -(e.scale - this.lastScale) * GESTURE_WHEEL_GAIN)
    }
    this.lastScale = e.scale
  }

  /** Turn to face north, keeping position and tilt; levels the horizon. */
  northUp() {
    const { camera } = this.widget
    camera.flyTo({
      destination: camera.positionWC.clone(),
      orientation: { heading: 0, pitch: camera.pitch, roll: 0 },
      duration: 0.8,
    })
  }

  /**
   * Orbit around the ground at the centre of the view: yaw turns about the
   * local vertical there, tilt > 0 lowers the camera toward the horizon (never
   * below 1° above it). Radians. Sky at the centre: turn in place instead.
   * Used by the compass drag, which works on any device (no right button needed).
   */
  orbitCentre(yaw: number, tilt: number) {
    if (this.suspended) return
    const { scene, camera } = this.widget
    camera.cancelFlight()
    const c = this.widget.canvas
    const ray = camera.getPickRay(new Cartesian2(c.clientWidth / 2, c.clientHeight / 2))
    const pivot = ray && scene.globe.pick(ray, scene)
    if (!pivot) {
      this.rotate(-yaw, -tilt, 0)
      scene.requestRender()
      return
    }
    const save = { destination: Cartesian3.clone(camera.positionWC), direction: Cartesian3.clone(camera.directionWC), up: Cartesian3.clone(camera.upWC) }
    const axis = camera.constrainedAxis
    camera.lookAtTransform(FixedFrameTransforms.eastNorthUpToFixedFrame(pivot, scene.ellipsoid))
    camera.constrainedAxis = Cartesian3.UNIT_Z
    const p = camera.position
    const elev = Math.asin(CesiumMath.clamp(p.z / Math.max(Cartesian3.magnitude(p), 1e-9), -1, 1))
    const down = CesiumMath.clamp(tilt, Math.min(0, elev - CesiumMath.PI_OVER_TWO + 1e-3), Math.max(0, elev - CesiumMath.toRadians(1)))
    if (yaw) camera.rotateRight(yaw)
    // Cesium's rotateUp moves the camera down toward the horizon (the view swings up)
    if (down) camera.rotateUp(down)
    camera.lookAtTransform(Matrix4.IDENTITY)
    camera.constrainedAxis = axis
    const after = camera.positionCartographic
    const g = scene.globe.getHeight(after)
    if (g !== undefined && after.height < g + CLEARANCE) {
      camera.setView({ destination: save.destination, orientation: { direction: save.direction, up: save.up } })
    } else if (this.settings.mode === 'terrain') {
      camera.setView({ orientation: { heading: camera.heading, pitch: camera.pitch, roll: 0 } })
    }
    scene.requestRender()
  }

  // ───────── double-click: fly in toward a point ─────────

  private diveTo(screen: Cartesian2) {
    if (this.suspended) return
    const { scene, camera } = this.widget
    const ray = camera.getPickRay(screen)
    const target = ray && scene.globe.pick(ray, scene)
    if (!target) return
    const range = Cartesian3.distance(camera.positionWC, target) * 0.35
    camera.flyToBoundingSphere(new BoundingSphere(target, 0), {
      offset: new HeadingPitchRange(camera.heading, Math.min(camera.pitch, CesiumMath.toRadians(-25)), Math.max(range, 5)),
      duration: 1.4,
    })
  }

  // ───────── keyboard ─────────

  private onKeyDown = (e: KeyboardEvent) => {
    if (this.suspended) return
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return
    switch (e.code) {
      case 'BracketLeft':
        e.preventDefault()
        return this.setSettings({ speedExp: this.settings.speedExp - 1 })
      case 'BracketRight':
        e.preventDefault()
        return this.setSettings({ speedExp: this.settings.speedExp + 1 })
      case 'Backslash':
        e.preventDefault()
        return this.setSettings({ speedExp: 0 })
      case 'KeyG':
        if (e.repeat) return
        return this.setSettings({ mode: this.settings.mode === 'terrain' ? 'free' : 'terrain' })
      case 'KeyF':
        if (e.repeat) return
        return this.setSettings({ mouseLook: !this.settings.mouseLook })
      case 'KeyR': {
        if (e.repeat) return
        const { camera, scene } = this.widget
        camera.cancelFlight()
        camera.setView({ orientation: { heading: camera.heading, pitch: camera.pitch, roll: 0 } })
        scene.requestRender()
        return
      }
    }
    if (!HOLD_KEYS.has(e.code)) return
    e.preventDefault()
    if (!this.keys.has(e.code)) {
      this.keys.add(e.code)
      this.widget.camera.cancelFlight()
      this.start()
    }
  }

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code)
  }

  private onBlur = () => this.keys.clear()

  // ───────── mouse look ─────────

  private onLockChange = () => {
    const locked = document.pointerLockElement === this.widget.canvas
    if (locked === this.settings.mouseLook) return
    this.settings = { ...this.settings, mouseLook: locked }
    this.emit()
  }

  private onMouseMove = (e: MouseEvent) => {
    if (!this.settings.mouseLook || document.pointerLockElement !== this.widget.canvas) return
    const k = LOOK_SENS * this.speed * (e.shiftKey ? BOOST : 1)
    this.widget.camera.cancelFlight()
    this.rotate(e.movementX * k, -e.movementY * k, 0)
    this.widget.scene.requestRender()
  }

  /** Yaw right, tilt up, roll right, radians. Terrain mode keeps the horizon frame; free mode turns about the camera's own axes. */
  private rotate(yaw: number, tilt: number, roll: number) {
    const { camera } = this.widget
    if (this.settings.mode === 'free') {
      if (yaw) camera.lookRight(yaw)
      if (tilt) camera.lookUp(tilt)
      if (roll) camera.twistRight(roll)
      return
    }
    camera.setView({
      orientation: {
        heading: camera.heading + yaw,
        pitch: CesiumMath.clamp(camera.pitch + tilt, -CesiumMath.PI_OVER_TWO, CesiumMath.PI_OVER_TWO),
        roll: camera.roll + roll,
      },
    })
  }

  // ───────── keyboard flight ─────────

  private start() {
    if (this.raf) return
    this.last = performance.now()
    this.ground = undefined
    this.raf = requestAnimationFrame(this.tick)
  }

  private targetAxes(): Axes {
    const k = (code: string) => (this.keys.has(code) ? 1 : 0)
    return {
      fwd: k('KeyW') - k('KeyS'),
      right: k('KeyD') - k('KeyA'),
      climb: k('KeyE') - k('KeyQ'),
      yaw: k('ArrowRight') - k('ArrowLeft'),
      tilt: k('ArrowUp') - k('ArrowDown'),
      roll: k('KeyC') - k('KeyZ'),
    }
  }

  private tick = (now: number) => {
    const dt = Math.min(0.1, (now - this.last) / 1000)
    this.last = now

    // ease velocity toward what the keys ask for: smooth starts and stops
    const target = this.targetAxes()
    const a = 1 - Math.exp(-RESPONSE * dt)
    let moving = false
    for (const k of Object.keys(target) as (keyof Axes)[]) {
      this.vel[k] += (target[k] - this.vel[k]) * a
      if (Math.abs(this.vel[k]) < 1e-3 && target[k] === 0) this.vel[k] = 0
      else moving = true
    }
    if (!moving) {
      this.raf = 0
      return
    }
    if (this.settings.mode === 'free') this.stepFree(dt)
    else this.stepTerrain(dt)
    this.widget.scene.requestRender()
    this.raf = requestAnimationFrame(this.tick)
  }

  private rate() {
    return this.speed * (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? BOOST : 1)
  }

  /** Level flight along the surface, following the terrain. */
  private stepTerrain(dt: number) {
    const { scene, camera } = this.widget
    const globe = scene.globe
    const ellipsoid = scene.ellipsoid
    const v = this.vel
    const r = this.rate()

    const here = Cartographic.clone(camera.positionCartographic)
    const groundHere = globe.getHeight(here) ?? this.ground ?? 0
    this.ground ??= groundHere
    let agl = Math.max(here.height - this.ground, CLEARANCE)

    // climb is multiplicative so it feels the same at 1 m and 1000 km
    agl = Math.max(agl * Math.exp(v.climb * CLIMB_RATE * r * dt), CLEARANCE)

    // move along the surface in the direction the camera faces
    const heading = camera.heading
    const dist = Math.max(agl * SPEED, MIN_SPEED) * r * dt
    const dN = (v.fwd * Math.cos(heading) - v.right * Math.sin(heading)) * dist
    const dE = (v.fwd * Math.sin(heading) + v.right * Math.cos(heading)) * dist
    const R = ellipsoid.maximumRadius
    const lat = CesiumMath.clamp(here.latitude + dN / R, -CesiumMath.toRadians(89.99), CesiumMath.toRadians(89.99))
    const lon = CesiumMath.negativePiToPi(here.longitude + dE / (R * Math.max(Math.cos(lat), 1e-6)))

    // follow the terrain, smoothed, but never below it
    const there = new Cartographic(lon, lat)
    const groundThere = globe.getHeight(there) ?? this.ground
    this.ground += (groundThere - this.ground) * (1 - Math.exp(-GROUND_FOLLOW * dt))
    const height = Math.max(this.ground + agl, groundThere + CLEARANCE)

    camera.setView({
      destination: Cartesian3.fromRadians(lon, lat, height, ellipsoid),
      orientation: {
        heading: heading + v.yaw * TURN_RATE * r * dt,
        pitch: CesiumMath.clamp(camera.pitch + v.tilt * TILT_RATE * r * dt, -CesiumMath.PI_OVER_TWO, CesiumMath.PI_OVER_TWO),
        roll: camera.roll + v.roll * ROLL_RATE * r * dt,
      },
    })
  }

  /** 6-DOF: translate along the camera's own axes, rotate about them. Only the ground stops you. */
  private stepFree(dt: number) {
    const { scene, camera } = this.widget
    const globe = scene.globe
    const v = this.vel
    const r = this.rate()

    const here = camera.positionCartographic
    const ground = globe.getHeight(here) ?? this.ground ?? 0
    this.ground = ground
    const agl = Math.max(here.height - ground, CLEARANCE)
    const dist = Math.max(agl * SPEED, MIN_SPEED) * r * dt

    this.rotate(v.yaw * TURN_RATE * r * dt, v.tilt * TILT_RATE * r * dt, v.roll * ROLL_RATE * r * dt)
    if (v.fwd) camera.moveForward(v.fwd * dist)
    if (v.right) camera.moveRight(v.right * dist)
    if (v.climb) camera.moveUp(v.climb * dist)

    // floor: never through the surface
    const after = camera.positionCartographic
    const g = globe.getHeight(after)
    if (g !== undefined && after.height < g + CLEARANCE) {
      const { heading, pitch, roll } = camera
      camera.setView({
        destination: Cartesian3.fromRadians(after.longitude, after.latitude, g + CLEARANCE, scene.ellipsoid),
        orientation: { heading, pitch, roll },
      })
    }
  }
}

function isTyping(t: EventTarget | null) {
  return t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && (t as HTMLInputElement).type !== 'range')
}
