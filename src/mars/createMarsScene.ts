// Only named imports from @cesium/engine and @cesium/core, so the bundler
// drops what we never touch. No Viewer and no @cesium/widgets: CesiumWidget
// is just the canvas, the render loop and the credit line.
import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  Color,
  Ellipsoid,
  HeadingPitchRange,
  Math as CesiumMath,
} from '@cesium/core'
import {
  CesiumWidget,
  DynamicAtmosphereLightingType,
  ImageryLayer,
  RequestScheduler,
  sampleTerrain,
  SkyAtmosphere,
  SkyBox,
  Sun,
  type ImageryProvider,
  type TerrainProvider,
} from '@cesium/engine'
import { extentKm, type MarsPlace } from '../places/data'
import { CameraControls, CLEARANCE, type ControlSettings } from './CameraControls'
import { DemTerrainProvider } from './DemTerrainProvider'
import { FrameGovernor } from './FrameGovernor'
import { PlaceOverlay, type OverlayHandlers } from './PlaceOverlay'
import type { Place } from './places'
import { FusedImageryProvider, type ColourMode } from './FusedImageryProvider'
import { DEM } from './sources'
import { MarsDaylight, type DaylightState, type LightingMode } from './MarsDaylight'
import { installMarsFrames } from './marsFrames'
import { MarsMoons } from './MarsMoons'
import { MoonOrbit, type MoonName } from './MoonOrbit'
import { PERF } from './perf'
import { RoverDrive } from './RoverDrive'
import { TerrainGuard } from './TerrainGuard'

export type { DaylightState, LightingMode, MoonName }
export type { DriveState, DriveView } from './RoverDrive'

// Same trick Cesium's own Mars demo uses: anything that defaults to
// Ellipsoid.default (cartographic maths, camera controller, tiling) is now Mars.
Ellipsoid.default = Ellipsoid.MARS
const ellipsoid = Ellipsoid.MARS
// Likewise for time: stars and Sun turn with Mars, not Earth (see marsFrames).
installMarsFrames()
// Fewer tiles in flight on weak devices: each one is decoded and uploaded on arrival.
RequestScheduler.maximumRequests = PERF.requests
RequestScheduler.maximumRequestsPerServer = PERF.requestsPerServer
/** Camera readouts (HUD, sidebar) refresh at most this often, ms: they re-render React and pick the globe. */
const CAMERA_EMIT_MS = PERF.tier === 'low' ? 100 : 66

export interface CameraState {
  lat: number
  lon: number
  /** metres above the Mars ellipsoid */
  height: number
  /** terrain height under the camera, metres, unexaggerated; undefined until loaded */
  ground: number | undefined
  /** height above the rendered (exaggerated) terrain, metres; undefined until loaded */
  agl: number | undefined
  heading: number
  pitch: number
  roll: number
  /** metres per CSS pixel at the centre of the view; undefined when looking past the planet */
  mpp: number | undefined
}

/** Any subset; what is left out stays as it is. Degrees and metres. */
export interface CameraTarget {
  lat?: number
  lon?: number
  /** height above the rendered terrain; when omitted, moving keeps the current height above ground */
  agl?: number
  heading?: number
  pitch?: number
  roll?: number
}

export interface SurfacePoint {
  lat: number
  lon: number
  /** unexaggerated terrain height, metres; undefined until its tile is loaded */
  elevation: number | undefined
}

export interface MarsScene {
  widget: CesiumWidget
  flyTo(place: Place): void
  /** Frame a gazetteer place (or any point with an extent) from a sensible distance. */
  flyToPlace(p: Pick<MarsPlace, 'lat' | 'lon'> & { km?: number | null; cat?: MarsPlace['cat'] }, opts?: { duration?: number }): Promise<void>
  /** MOLA elevation at a point, metres (unexaggerated). */
  sampleElevation(lat: number, lon: number): Promise<number | undefined>
  /** The surface point under a window position, CSS pixels. */
  pick(x: number, y: number): SurfacePoint | undefined
  zoom(direction: 1 | -1): void
  northUp(): void
  /** Orbit around the ground at the view centre, radians; tilt > 0 toward the horizon. */
  orbitCentre(yaw: number, tilt: number): void
  /** Put the camera exactly here, no animation. */
  setCamera(t: CameraTarget): void
  getControls(): ControlSettings
  setControls(patch: Partial<ControlSettings>): void
  onControls(cb: (s: ControlSettings) => void): () => void
  /** fused CTX × Viking (default), or either source alone for comparison */
  setColourMode(mode: ColourMode): void
  setExaggeration(x: number): void
  readCamera(): CameraState
  onCamera(cb: (s: CameraState) => void): () => void
  attachOverlay(parent: HTMLElement, handlers: OverlayHandlers): PlaceOverlay
  /** Sun position, sky and clock; see MarsDaylight. */
  setLighting(mode: LightingMode): void
  setShadows(on: boolean): void
  /** Phobos and Deimos */
  setMoons(on: boolean): void
  /** Circle a moon with the camera (drag turns, wheel zooms); null hands the camera back. */
  orbitMoon(name: MoonName | null): void
  onMoonOrbit(cb: (moon: MoonName | null) => void): () => void
  setTimePlaying(playing: boolean): void
  /** simulation seconds per real second */
  setTimeRate(rate: number): void
  /** local time at the camera, hours: sundial time ('true', default) or the mission clock ('mean') */
  setLocalTime(hours: number, clock?: 'true' | 'mean'): void
  /** solar longitude Ls, degrees */
  setSeason(ls: number): void
  timeNow(): void
  onDaylight(cb: (s: DaylightState) => void): () => void
  /** Drive mode: the Curiosity rover, keyboard-driven, with a chase or Mastcam view. */
  drive: RoverDrive
  destroy(): void
}

// Mars air, tuned against Cesium's own scattering shader (AtmosphereCommon.glsl).
// That model has no separate absorption: whatever scatters a colour also
// removes it from the light passing through. Real Mars dust absorbs blue; here
// the dust can only scatter more red. Heavily red-weighted, dense dust (Cesium's
// Mars sample) uses up the red along long horizon paths and leaves a teal
// horizon. So: thin dust, moderately red-weighted (optical depth along the
// horizon only a few units even in red), bright light to make up for it.
// That gives a darker tan-orange overhead fading to pale butterscotch at the
// horizon. The CO2 air adds almost nothing (Rayleigh ~1/100 of Earth's).
// With no day/night lighting Cesium puts the light directly above every sky
// point, so a low anisotropy keeps the zenith from glaring; under the real
// Sun MarsDaylight raises it (see AIR there).
// The same values feed the limb glow (SkyAtmosphere), the haze and fog on the
// ground (Globe) and scene.atmosphere, so all three agree.
const MARS_AIR = {
  rayleigh: new Cartesian3(5.5e-8, 1.3e-7, 2.8e-7),
  mie: new Cartesian3(6.5e-6, 3.6e-6, 1.8e-6),
  rayleighScaleHeight: 11000,
  mieScaleHeight: 11000,
  mieAnisotropy: 0.3,
  lightIntensity: 38,
  saturationShift: 0,
}

function applyMarsAtmosphere(scene: CesiumWidget['scene']) {
  const sky = scene.skyAtmosphere
  if (sky) {
    sky.atmosphereRayleighCoefficient = MARS_AIR.rayleigh
    sky.atmosphereMieCoefficient = MARS_AIR.mie
    sky.atmosphereRayleighScaleHeight = MARS_AIR.rayleighScaleHeight
    sky.atmosphereMieScaleHeight = MARS_AIR.mieScaleHeight
    sky.atmosphereMieAnisotropy = MARS_AIR.mieAnisotropy
    sky.atmosphereLightIntensity = MARS_AIR.lightIntensity
    sky.saturationShift = MARS_AIR.saturationShift
    sky.perFragmentAtmosphere = PERF.perFragmentAtmosphere
  }

  const globe = scene.globe
  globe.showGroundAtmosphere = true
  // Starts unlit (no day/night), so the sky is too: glow all round the limb.
  // Cesium derives the sky's lighting from this flag every frame;
  // MarsDaylight turns it on with the Sun.
  globe.dynamicAtmosphereLighting = false
  globe.atmosphereRayleighCoefficient = MARS_AIR.rayleigh
  globe.atmosphereMieCoefficient = MARS_AIR.mie
  globe.atmosphereRayleighScaleHeight = MARS_AIR.rayleighScaleHeight
  globe.atmosphereMieScaleHeight = MARS_AIR.mieScaleHeight
  globe.atmosphereMieAnisotropy = MARS_AIR.mieAnisotropy
  globe.atmosphereLightIntensity = MARS_AIR.lightIntensity
  globe.atmosphereSaturationShift = MARS_AIR.saturationShift

  const air = scene.atmosphere
  air.rayleighCoefficient = MARS_AIR.rayleigh
  air.mieCoefficient = MARS_AIR.mie
  air.rayleighScaleHeight = MARS_AIR.rayleighScaleHeight
  air.mieScaleHeight = MARS_AIR.mieScaleHeight
  air.mieAnisotropy = MARS_AIR.mieAnisotropy
  air.lightIntensity = MARS_AIR.lightIntensity
  air.saturationShift = MARS_AIR.saturationShift
  air.dynamicLighting = DynamicAtmosphereLightingType.NONE

  // Distance haze toward the horizon when low over the surface. Cesium turns
  // fog off for non-Earth ellipsoids; Mars dust earns it back, kept light so
  // the surface colours stay true up close.
  scene.fog.enabled = true
  scene.fog.density = 0.0004
  scene.fog.minimumBrightness = 0.05
}

export function createMarsScene(container: HTMLElement, initialView: Place, colourMode: ColourMode = 'fused'): MarsScene {
  // depthPlaneEllipsoidOffset is passed through by CesiumWidget at runtime
  // (to Scene) but is missing from its published typings.
  const widgetOptions: NonNullable<ConstructorParameters<typeof CesiumWidget>[1]> & {
    depthPlaneEllipsoidOffset?: number
  } = {
    ellipsoid,
    baseLayer: false,
    terrainProvider: new DemTerrainProvider(DEM, ellipsoid) as unknown as TerrainProvider,
    // Cesium's star field, turned by Mars's rotation (marsFrames). The Sun
    // is added below; Earth's Moon is left out (Phobos and Deimos: MarsMoons).
    skyBox: SkyBox.createEarthSkyBox(),
    // Cesium's own scattering model, re-tuned for Mars below.
    skyAtmosphere: new SkyAtmosphere(ellipsoid),
    scene3DOnly: true,
    // Cesium draws an invisible depth-only ellipsoid at height 0 to fill the
    // depth buffer behind the globe. Mars terrain goes far below the datum
    // (Hellas −8.2 km, Valles Marineris −5 km, ×10 at full relief), so the
    // plane sat above canyon floors: zoom picks it as the "surface" and stalls
    // at datum height, and anything placed by depth lands on it. Sink it below
    // the deepest exaggerated terrain.
    depthPlaneEllipsoidOffset: -9_000 * 10,
    requestRenderMode: true,
    msaaSamples: PERF.msaa,
  }
  const widget = new CesiumWidget(container, widgetOptions)
  const { scene, camera } = widget
  scene.sun = new Sun()
  // Mars dust forward-scatters strongly: a wide aureole round the disc.
  scene.sun.glowFactor = 1.5
  scene.moon = undefined
  const globe = scene.globe
  globe.baseColor = Color.fromCssColorString('#2a160d')
  globe.enableLighting = false
  applyMarsAtmosphere(scene)
  // Streaming refinement: Cesium walks the quadtree each frame, requests the
  // tiles the view needs, and draws the nearest loaded ancestor (stretched)
  // until they arrive. Keep tiles around so panning back is instant, and
  // load parents (and, where the device can afford it, siblings) first so
  // there is always something coarse to show. Sized by the device (perf.ts).
  globe.tileCacheSize = PERF.tileCache
  globe.preloadAncestors = true
  globe.preloadSiblings = PERF.preloadSiblings
  globe.loadingDescendantLimit = PERF.descendantLimit
  globe.maximumScreenSpaceError = PERF.screenSpaceError
  // keeps the camera smooth while all of that streams in
  const governor = new FrameGovernor(widget)
  const controls = new CameraControls(widget)
  // the camera never goes below the (exaggerated) terrain, whatever moves it
  const guard = new TerrainGuard(widget, CLEARANCE)
  const daylight = new MarsDaylight(widget)
  // after daylight, so its preUpdate has aimed the Sun before the moons read it
  const moons = new MarsMoons(widget, () => ({ toSun: daylight.toSun, dark: daylight.starsOut }))

  // One colour source: CTX fused with Viking colour, tile by tile on the GPU.
  let surface: ImageryLayer | undefined
  const setColourMode = (mode: ColourMode) => {
    if (surface && (surface.imageryProvider as unknown as FusedImageryProvider).mode === mode) return
    if (surface) scene.imageryLayers.remove(surface, true)
    const provider = new FusedImageryProvider(mode, ellipsoid) as unknown as ImageryProvider
    surface = scene.imageryLayers.addImageryProvider(provider)
    scene.requestRender()
  }
  setColourMode(colourMode)

  const view = (p: Place) => ({
    destination: Cartesian3.fromDegrees(p.lon, p.lat, p.height + (p.ground ?? 0) * scene.verticalExaggeration, ellipsoid),
    orientation: { heading: 0, pitch: CesiumMath.toRadians(p.pitch), roll: 0 },
  })
  camera.setView(view(initialView))

  const scratch = new Cartographic()
  const scratchPx = new Cartesian2()
  const pickWorld = (x: number, y: number) => {
    scratchPx.x = x
    scratchPx.y = y
    const ray = camera.getPickRay(scratchPx)
    return ray ? globe.pick(ray, scene) : undefined
  }
  const metresPerPixel = () => {
    const { clientWidth: w, clientHeight: h } = widget.canvas
    const centre = pickWorld(w / 2, h / 2)
    if (!centre) return undefined
    const d = Cartesian3.distance(camera.positionWC, centre)
    return camera.frustum.getPixelDimensions(w, h, d, 1, scratchPx).y
  }
  const readCamera = (): CameraState => {
    const c = camera.positionCartographic
    scratch.longitude = c.longitude
    scratch.latitude = c.latitude
    const g = globe.getHeight(scratch)
    return {
      lat: CesiumMath.toDegrees(c.latitude),
      lon: CesiumMath.toDegrees(c.longitude),
      height: c.height,
      ground: g === undefined ? undefined : g / scene.verticalExaggeration,
      agl: g === undefined ? undefined : c.height - g,
      heading: CesiumMath.toDegrees(CesiumMath.zeroToTwoPi(camera.heading)),
      pitch: CesiumMath.toDegrees(camera.pitch),
      roll: CesiumMath.toDegrees(CesiumMath.negativePiToPi(camera.roll)),
      mpp: metresPerPixel(),
    }
  }

  const terrain = globe.terrainProvider
  const sampleElevation = async (lat: number, lon: number) => {
    const at = [Cartographic.fromDegrees(lon, lat)]
    const timeout = new Promise<undefined>((r) => setTimeout(r, 2500))
    try {
      const done = await Promise.race([sampleTerrain(terrain, DEM.maximumLevel, at), timeout])
      return done?.[0].height
    } catch {
      return undefined
    }
  }

  // One camera feed for every subscriber: readCamera picks the globe, so it
  // runs once per emission, not once per subscriber, and at most every
  // CAMERA_EMIT_MS (with a trailing update so the last position always lands).
  // Rendered frames drive it (requestRenderMode: only when something changed);
  // tile loads change the ground height without moving, so a slow timer too.
  const cameraSubs = new Set<(s: CameraState) => void>()
  let lastEmit = 0
  let trailing: ReturnType<typeof setTimeout> | undefined
  let feedOff: (() => void) | undefined
  const emitCamera = () => {
    trailing = undefined
    lastEmit = performance.now()
    const s = readCamera()
    for (const cb of cameraSubs) cb(s)
  }
  const onFrame = () => {
    const wait = CAMERA_EMIT_MS - (performance.now() - lastEmit)
    if (wait <= 0) emitCamera()
    else trailing ??= setTimeout(emitCamera, wait)
  }
  const startCameraFeed = () => {
    const off = scene.postRender.addEventListener(onFrame)
    const t = setInterval(emitCamera, 500)
    feedOff = () => {
      off()
      clearInterval(t)
      clearTimeout(trailing)
      trailing = undefined
    }
  }
  const stopCameraFeed = () => {
    feedOff?.()
    feedOff = undefined
  }

  const overlays: PlaceOverlay[] = []
  const moonOrbit = new MoonOrbit(widget, moons, (on) => controls.setSuspended(on))
  const drive = new RoverDrive(widget, {
    sampleElevation,
    suspendCamera: (on) => controls.setSuspended(on),
    sunLit: () => daylight.lightingMode === 'sun',
  })

  return {
    widget,
    flyTo: (p) => {
      moonOrbit.stop()
      camera.flyTo({ ...view(p), duration: 3 })
    },
    async flyToPlace(p, opts) {
      moonOrbit.stop()
      const ground = (await sampleElevation(p.lat, p.lon)) ?? 0
      const target = Cartesian3.fromDegrees(p.lon, p.lat, ground * scene.verticalExaggeration, ellipsoid)
      const km = p.cat ? extentKm(p as MarsPlace) : (p.km ?? 20)
      // frame the whole feature; tiny things (rovers) still get some context
      const range = CesiumMath.clamp(km * 1000 * 2.6, 2_500, 7_000_000)
      // top-down for continents, oblique for anything you can stand next to
      const t = CesiumMath.clamp((Math.log10(range) - 4) / 2.4, 0, 1)
      const pitch = CesiumMath.toRadians(-38 - 50 * t)
      const from = Cartesian3.distance(camera.positionWC, target)
      const duration = opts?.duration ?? CesiumMath.clamp(1.2 + Math.log10(Math.max(from / range, 1)) * 0.9, 1.2, 4.5)
      await new Promise<void>((resolve) =>
        camera.flyToBoundingSphere(new BoundingSphere(target, 0), {
          offset: new HeadingPitchRange(0, pitch, range),
          duration,
          complete: resolve,
          cancel: resolve,
        }),
      )
    },
    sampleElevation,
    pick(x, y) {
      const w = pickWorld(x, y)
      if (!w) return undefined
      const c = Cartographic.fromCartesian(w, ellipsoid)
      const g = globe.getHeight(c)
      return {
        lat: CesiumMath.toDegrees(c.latitude),
        lon: CesiumMath.toDegrees(c.longitude),
        elevation: g === undefined ? undefined : g / scene.verticalExaggeration,
      }
    },
    zoom(direction) {
      const c = readCamera()
      const agl = Math.max(c.height - (c.ground ?? 0) * scene.verticalExaggeration, 200)
      const amount = direction > 0 ? agl * 0.5 : -agl
      camera.flyTo({
        destination: Cartesian3.add(
          camera.positionWC,
          Cartesian3.multiplyByScalar(camera.directionWC, amount, new Cartesian3()),
          new Cartesian3(),
        ),
        orientation: { heading: camera.heading, pitch: camera.pitch, roll: 0 },
        duration: 0.5,
      })
    },
    northUp: () => controls.northUp(),
    orbitCentre: (yaw, tilt) => controls.orbitCentre(yaw, tilt),
    setCamera(t) {
      moonOrbit.stop()
      camera.cancelFlight()
      const c = camera.positionCartographic
      const lat = t.lat !== undefined ? CesiumMath.toRadians(CesiumMath.clamp(t.lat, -90, 90)) : c.latitude
      const lon = t.lon !== undefined ? CesiumMath.toRadians(t.lon) : c.longitude
      const groundHere = globe.getHeight(c)
      const groundThere = globe.getHeight(new Cartographic(lon, lat)) ?? groundHere ?? 0
      const agl = t.agl ?? (groundHere !== undefined ? c.height - groundHere : c.height - groundThere)
      const height = groundThere + Math.max(agl, CLEARANCE)
      camera.setView({
        destination: Cartesian3.fromRadians(lon, lat, height, ellipsoid),
        orientation: {
          heading: t.heading !== undefined ? CesiumMath.toRadians(t.heading) : camera.heading,
          pitch: t.pitch !== undefined ? CesiumMath.toRadians(CesiumMath.clamp(t.pitch, -90, 90)) : camera.pitch,
          roll: t.roll !== undefined ? CesiumMath.toRadians(t.roll) : camera.roll,
        },
      })
      scene.requestRender()
    },
    getControls: () => controls.getSettings(),
    setControls: (patch) => controls.setSettings(patch),
    onControls: (cb) => controls.onSettings(cb),
    setColourMode,
    setExaggeration(x) {
      guard.setExaggeration(x)
      for (const o of overlays) o.invalidateHeights()
      scene.requestRender()
    },
    readCamera,
    attachOverlay(parent, handlers) {
      const o = new PlaceOverlay(widget, ellipsoid, parent, handlers)
      overlays.push(o)
      return o
    },
    setLighting: (mode) => daylight.setMode(mode),
    setShadows: (on) => daylight.setShadows(on),
    setMoons: (on) => {
      if (!on) moonOrbit.stop()
      moons.setShow(on)
    },
    orbitMoon(name) {
      if (!name) return moonOrbit.stop()
      drive.stop()
      moons.setShow(true)
      moonOrbit.start(name)
    },
    onMoonOrbit: (cb) => moonOrbit.onChange(cb),
    setTimePlaying: (on) => daylight.setPlaying(on),
    setTimeRate: (r) => daylight.setRate(r),
    setLocalTime: (h, clock) => daylight.setLocalTime(h, clock),
    setSeason: (ls) => daylight.setSeason(ls),
    timeNow: () => daylight.now(),
    onDaylight: (cb) => daylight.onChange(cb),
    onCamera(cb) {
      cb(readCamera())
      cameraSubs.add(cb)
      if (cameraSubs.size === 1) startCameraFeed()
      return () => {
        cameraSubs.delete(cb)
        if (cameraSubs.size === 0) stopCameraFeed()
      }
    },
    drive,
    destroy() {
      drive.destroy()
      for (const o of overlays) o.destroy()
      moonOrbit.destroy()
      moons.destroy()
      daylight.destroy()
      controls.destroy()
      guard.destroy()
      governor.destroy()
      stopCameraFeed()
      if (!widget.isDestroyed()) widget.destroy()
    },
  }
}
