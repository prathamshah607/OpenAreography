import { Cartesian3, ClockStep, Color, JulianDate, Math as CesiumMath } from '@cesium/core'
import { DirectionalLight, DynamicAtmosphereLightingType, PostProcessStage, ShadowMode, type CesiumWidget } from '@cesium/engine'
import { localMeanTime, localSolarTime, marsSun, season, SOL_SECONDS, solarElevation, sunriseSunset, type MarsSun } from './marsSun'
import { PERF } from './perf'

/**
 * sun: the real Sun for the clock's date, from the Mars24 algorithm, with day
 * and night, slope shading, sunrise/sunset light and an atmosphere lit from
 * the same direction. flat: every point lit from straight overhead, the
 * original look, best for reading the imagery.
 */
export type LightingMode = 'sun' | 'flat'

export interface DaylightState {
  mode: LightingMode
  shadows: boolean
  playing: boolean
  /** simulation seconds per real second */
  rate: number
  /** the clock, as Earth UTC */
  utc: Date
  marsYear: number
  /** Mars Sol Date, integer part */
  sol: number
  ls: number
  season: string
  /** at the camera: local true solar time (hours), Sun elevation (degrees) */
  ltst: number
  /** at the camera: local mean solar time (the mission clock), hours */
  lmst: number
  elevation: number
  /** local true solar time of sunrise and sunset at the camera's latitude */
  day: { rise: number; set: number } | { polar: 'day' | 'night' }
  /** the same sunrise and sunset in local mean solar time */
  dayMean: { rise: number; set: number } | { polar: 'day' | 'night' }
  subLat: number
  subLon: number
}

/**
 * The atmosphere settings that differ between the two modes. Under a real
 * Sun the dust can forward-scatter strongly: Mars dust is about 1.5 µm, and
 * its bright aureole around the Sun, bluish at sunset as the long path strips
 * out red, is the signature of a Martian sky. With the flat look the light
 * is overhead everywhere, so a low anisotropy keeps the zenith from glaring.
 */
const AIR = {
  sun: { mieAnisotropy: 0.72, lightIntensity: 30 },
  flat: { mieAnisotropy: 0.3, lightIntensity: 38 },
}

/**
 * Direct sunlight colour through Mars dust: per-channel optical depth at the
 * zenith (dust absorbs blue), scaled by the air mass. Kept gentler than the
 * real τ ≈ 0.5–0.9 so a low Sun reads as warm light, not darkness.
 */
const TAU = [0.05, 0.11, 0.2]
const MAX_AIRMASS = 14

/**
 * Mars's blue sunset. Dust grains (~1.5 µm) forward-scatter blue light more
 * tightly than red, so in the long low-Sun path the sky right around the Sun
 * turns blue while the rest stays butterscotch (Viking, Pathfinder,
 * Curiosity, Perseverance all photographed it). Cesium's scattering has no
 * absorbing dust, so it is drawn on top: a tight blue aureole plus a wide
 * faint one, centred on the true Sun, strongest from just above the horizon
 * through twilight. Over terrain only the dust between us and the hills
 * glows, so the ground gets a trace of it.
 */
const BLUE_HALO = `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform vec3 toSun;
uniform float strength;
in vec2 v_textureCoordinates;

void main() {
  vec4 color = texture(colorTexture, v_textureCoordinates);
  vec4 eye = czm_inverseProjection * vec4(v_textureCoordinates * 2.0 - 1.0, 0.0, 1.0);
  vec3 ray = normalize(eye.xyz / eye.w);
  vec3 sunEC = normalize((czm_view * vec4(toSun, 0.0)).xyz);
  float theta = acos(clamp(dot(ray, sunEC), -1.0, 1.0));

  float core = exp(-theta / 0.07);  // ~4°
  float wide = exp(-theta / 0.26);  // ~15°
  float sky = czm_readDepth(depthTexture, v_textureCoordinates) >= 1.0 ? 1.0 : 0.15;
  float glow = strength * sky * (0.7 * core + 0.35 * wide);

  const vec3 blue = vec3(0.40, 0.58, 0.86);
  float lum = dot(color.rgb, vec3(0.299, 0.587, 0.114));
  vec3 tint = blue * max(lum * 1.35, 0.18);
  vec3 rgb = mix(color.rgb, tint, clamp(glow, 0.0, 0.85)) + blue * (0.18 * strength * sky * core);
  out_FragColor = vec4(rgb, color.a);
}
`


const smoothstep = (a: number, b: number, x: number) => {
  const t = CesiumMath.clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

export class MarsDaylight {
  private readonly widget: CesiumWidget
  private readonly light = new DirectionalLight({ direction: new Cartesian3(1, 0, 0), intensity: 1 })
  private readonly listeners = new Set<(s: DaylightState) => void>()
  private readonly offs: (() => void)[] = []
  private mode: LightingMode = 'flat'
  private shadows = false
  private sun: MarsSun
  /** unit vector from Mars's centre toward the Sun, Mars-fixed; updated every frame */
  readonly toSun = new Cartesian3()
  /** whether the sky at the camera is dark enough for stars (and moons at full brightness) */
  starsOut = false
  private readonly colour = new Color()
  private readonly halo: PostProcessStage
  private haloStrength = 0

  constructor(widget: CesiumWidget) {
    this.widget = widget
    const { scene, clock } = widget
    clock.clockStep = ClockStep.SYSTEM_CLOCK_MULTIPLIER
    clock.shouldAnimate = false
    clock.multiplier = 1
    clock.currentTime = JulianDate.now()
    this.sun = this.sunAt(clock.currentTime)

    this.halo = new PostProcessStage({
      name: 'mars_blue_sunset',
      fragmentShader: BLUE_HALO,
      uniforms: { toSun: () => this.toSun, strength: () => this.haloStrength },
    })
    this.halo.enabled = false
    scene.postProcessStages.add(this.halo)
    this.offs.push(() => void scene.postProcessStages.remove(this.halo))

    const shadow = scene.shadowMap
    shadow.maximumDistance = 40_000
    shadow.size = PERF.shadowMapSize
    shadow.softShadows = PERF.softShadows
    shadow.darkness = 0.35

    this.offs.push(scene.preUpdate.addEventListener((_s, time) => this.update(time)))
    // Display state: after every render, and once a second for a slow clock.
    // per frame only as often as a clock readout needs; setters below emit at once
    let last = 0
    this.offs.push(
      scene.postRender.addEventListener(() => {
        const now = performance.now()
        if (now - last < 100) return
        last = now
        this.emit()
      }),
    )
    const t = setInterval(() => this.emit(), 1000)
    this.offs.push(() => clearInterval(t))
  }

  private sunAt(t: JulianDate) {
    return marsSun(t.dayNumber, t.secondsOfDay)
  }

  get lightingMode(): LightingMode {
    return this.mode
  }

  setMode(mode: LightingMode) {
    if (mode === this.mode) return
    this.mode = mode
    const { scene } = this.widget
    const globe = scene.globe
    const sun = mode === 'sun'
    // Cesium's default light is a SunLight placed by Earth's orbit and spin;
    // ours is placed by Mars's. With dynamicAtmosphereLightingFromSun off,
    // the sky, the ground haze and the fog all take their direction from
    // scene.light too, so surface and air agree.
    if (sun) scene.light = this.light
    globe.enableLighting = sun
    globe.dynamicAtmosphereLighting = sun
    globe.dynamicAtmosphereLightingFromSun = false
    scene.atmosphere.dynamicLighting = sun ? DynamicAtmosphereLightingType.SCENE_LIGHT : DynamicAtmosphereLightingType.NONE

    globe.atmosphereSaturationShift = 0
    const air = AIR[mode]
    if (scene.skyAtmosphere) {
      scene.skyAtmosphere.atmosphereMieAnisotropy = air.mieAnisotropy
      scene.skyAtmosphere.atmosphereLightIntensity = air.lightIntensity
    }
    globe.atmosphereMieAnisotropy = air.mieAnisotropy
    globe.atmosphereLightIntensity = air.lightIntensity
    scene.atmosphere.mieAnisotropy = air.mieAnisotropy
    scene.atmosphere.lightIntensity = air.lightIntensity

    // The Sun primitive is placed by marsFrames from the same Mars24 numbers;
    // under the flat look the light is overhead everywhere, so no disc.
    if (scene.sun) scene.sun.show = sun
    this.update(this.widget.clock.currentTime)
    this.applyShadows()
    this.applyRenderBudget()
    scene.requestRender()
    this.emit()
  }

  setShadows(on: boolean) {
    this.shadows = on
    this.applyShadows()
    this.widget.scene.requestRender()
    this.emit()
  }

  private applyShadows() {
    const on = this.shadows && this.mode === 'sun'
    this.widget.scene.shadowMap.enabled = on
    this.widget.scene.globe.shadows = on ? ShadowMode.ENABLED : ShadowMode.RECEIVE_ONLY
  }

  setPlaying(playing: boolean) {
    this.widget.clock.shouldAnimate = playing
    this.applyRenderBudget()
    this.widget.scene.requestRender()
    this.emit()
  }

  setRate(rate: number) {
    this.widget.clock.multiplier = rate
    this.applyRenderBudget()
    this.emit()
  }

  /**
   * With requestRenderMode the scene redraws when the clock has moved this far
   * (simulation seconds): 5 s turns the Sun 0.02°, below what shows, so real
   * time costs a frame every 5 s and fast-forward still runs smoothly.
   */
  private applyRenderBudget() {
    this.widget.scene.maximumRenderTimeChange = this.mode === 'sun' ? 5 : Infinity
  }

  /** Back to the real present, at real speed. */
  now() {
    this.widget.clock.currentTime = JulianDate.now()
    this.widget.clock.multiplier = 1
    this.changed()
  }

  /**
   * Move the clock within the current sol to this local time (hours) at the
   * camera: sundial time ('true', LTST) or the mission clock ('mean', LMST).
   */
  setLocalTime(hours: number, clock: 'true' | 'mean' = 'true') {
    const lon = this.cameraLonLat()[0]
    const t = JulianDate.clone(this.widget.clock.currentTime)
    const timeAt = clock === 'mean' ? localMeanTime : localSolarTime
    // Both run almost evenly with the clock; a second pass absorbs the
    // equation of time's drift across the step.
    for (let i = 0; i < 2; i++) {
      const now = timeAt(this.sunAt(t), lon)
      const dh = ((((hours - now) % 24) + 36) % 24) - 12 // nearest way round, −12…12 h
      JulianDate.addSeconds(t, (dh / 24) * SOL_SECONDS, t)
    }
    this.widget.clock.currentTime = t
    this.changed()
  }

  /** Move the clock to the nearest date with this solar longitude, keeping the local solar time. */
  setSeason(ls: number) {
    const keep = this.state().ltst
    const clock = this.widget.clock
    const t = JulianDate.clone(clock.currentTime)
    for (let i = 0; i < 5; i++) {
      const a = this.sunAt(t).ls
      const b = this.sunAt(JulianDate.addDays(t, 1, new JulianDate())).ls
      const rate = CesiumMath.negativePiToPi(CesiumMath.toRadians(b - a)) / CesiumMath.RADIANS_PER_DEGREE // °/day
      const d = CesiumMath.negativePiToPi(CesiumMath.toRadians(ls - a)) / CesiumMath.RADIANS_PER_DEGREE
      if (Math.abs(d) < 1e-4) break
      JulianDate.addDays(t, d / rate, t)
    }
    clock.currentTime = t
    this.setLocalTime(keep)
  }

  private changed() {
    this.update(this.widget.clock.currentTime)
    this.widget.scene.requestRender()
    this.emit()
  }

  private cameraLonLat(): [number, number, number] {
    const c = this.widget.camera.positionCartographic
    return [CesiumMath.toDegrees(c.longitude), CesiumMath.toDegrees(c.latitude), c.height]
  }

  /** Every frame, before the scene updates: aim the light, tint it, set the skylight. */
  private update(time: JulianDate) {
    this.sun = this.sunAt(time)
    const { scene } = this.widget
    const globe = scene.globe
    const s = this.sun

    // Unit vector from Mars's centre to the Sun, in Mars-fixed axes.
    // Kept up to date in both modes: the moons are lit by it too.
    const lat = CesiumMath.toRadians(s.subLat),
      lon = CesiumMath.toRadians(s.subLon)
    this.toSun.x = Math.cos(lat) * Math.cos(lon)
    this.toSun.y = Math.cos(lat) * Math.sin(lon)
    this.toSun.z = Math.sin(lat)
    // DirectionalLight.direction is the way the light travels: from the Sun.
    Cartesian3.negate(this.toSun, this.light.direction)

    // Near the ground the light is what reaches *this* spot: reddened by the
    // dust it crossed, and a skylight that fades through a long twilight
    // (dust stays sunlit high up until the Sun is ~16° down). From orbit the
    // view spans day and night at once, so the light stays white and the
    // ambient low, for a crisp terminator.
    const [cLon, cLat, h] = this.cameraLonLat()
    const local = 1 - smoothstep(4.3, 5.7, Math.log10(Math.max(h, 1)))
    const el = solarElevation(s, cLat, cLon)

    // Stars: Cesium's sky barely veils them, but the dusty Martian day sky
    // hides them all. They show once the rendered sky here has gone dark:
    // Sun 3° down at the surface, sooner higher up, where there is less air
    // above (most of it is below ~11 km); always from orbit. Under the flat
    // look it is day everywhere, so only from orbit.
    this.starsOut = this.mode === 'sun' ? local < 0.5 || el < -3 + 10 * (1 - local) : local < 0.5
    if (scene.skyBox) scene.skyBox.show = this.starsOut
    if (this.mode !== 'sun') {
      this.halo.enabled = false
      return
    }

    // Blue halo: from ~15° up, through sunset, into twilight until the dust
    // overhead falls into shadow (~12° down). Only seen from inside the air.
    this.haloStrength = local * smoothstep(-12, -3, el) * (1 - smoothstep(5, 16, el))
    this.halo.enabled = this.haloStrength > 0.01

    const sinEl = Math.sin(CesiumMath.toRadians(Math.max(el, 0.5)))
    // Kasten & Young air mass, capped: the beam never fully vanishes.
    const airmass = Math.min(1 / (sinEl + 0.50572 * Math.pow(Math.max(el, 0.5) + 6.07995, -1.6364)), MAX_AIRMASS)
    this.colour.red = CesiumMath.lerp(1, Math.exp(-TAU[0] * (airmass - 1)), local)
    this.colour.green = CesiumMath.lerp(1, Math.exp(-TAU[1] * (airmass - 1)), local)
    this.colour.blue = CesiumMath.lerp(1, Math.exp(-TAU[2] * (airmass - 1)), local)
    this.light.color = this.colour

    const skylight = 0.03 + 0.2 * smoothstep(-16, 10, el)
    globe.vertexShadowDarkness = CesiumMath.lerp(0.035, skylight, local)
    globe.lambertDiffuseMultiplier = 1

    // Haze over the ground at a low Sun: Cesium's scattering, with no
    // absorption, leaves teal light at the end of long red-depleted paths.
    // Right for the glow in the sky where the Sun has set (Mars's blue
    // sunset); wrong for the dust hanging over dark ground. Grey it out.
    globe.atmosphereSaturationShift = -0.6 * local * (1 - smoothstep(-4, 10, el))
  }

  state(): DaylightState {
    const s = this.sun
    const [lon, lat] = this.cameraLonLat()
    const day = sunriseSunset(s, lat)
    const clock = this.widget.clock
    return {
      mode: this.mode,
      shadows: this.shadows,
      playing: clock.shouldAnimate,
      rate: clock.multiplier,
      utc: JulianDate.toDate(clock.currentTime),
      marsYear: s.marsYear,
      sol: Math.floor(s.msd),
      ls: s.ls,
      season: season(s.ls, lat),
      ltst: localSolarTime(s, lon),
      elevation: solarElevation(s, lat, lon),
      lmst: localMeanTime(s, lon),
      day,
      dayMean: 'rise' in day ? { rise: day.rise - s.eot / 15, set: day.set - s.eot / 15 } : day,
      subLat: s.subLat,
      subLon: s.subLon,
    }
  }

  private emit() {
    if (!this.listeners.size) return
    const st = this.state()
    for (const cb of this.listeners) cb(st)
  }

  onChange(cb: (s: DaylightState) => void) {
    this.listeners.add(cb)
    cb(this.state())
    return () => void this.listeners.delete(cb)
  }

  destroy() {
    for (const off of this.offs) off()
    this.listeners.clear()
  }
}
