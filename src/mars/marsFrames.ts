/**
 * Makes Mars Cesium's central body for everything that hangs off time: the
 * star field (SkyBox), the Sun primitive and czm_sunDirectionWC.
 *
 * Cesium places those through three replaceable functions, all built for
 * Earth:
 *   CelestialFrameTransforms.computeIcrfToCentralBodyFixedMatrix
 *     inertial → body-fixed axes for the Sun (documented as replaceable;
 *     Cesium's own example swaps in the Moon's).
 *   CelestialFrameTransforms.computeTemeToPseudoFixedMatrix
 *     what the SkyBox shader rotates the stars by (Earth sidereal time).
 *   Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame
 *     the Sun as seen from Earth.
 * Here they become Mars's orientation (IAU rotational elements) and the Sun
 * as seen from Mars (Mars24, the same numbers that aim the scene light), so
 * stars, Sun disc, terrain light and sky all agree.
 *
 * Global, like Ellipsoid.default = Ellipsoid.MARS: this app has no Earth.
 * Earth's Moon would now be misplaced, so the scene has none.
 */
import { Cartesian3, JulianDate, Math as CesiumMath, Matrix3 } from '@cesium/core'
import * as engine from '@cesium/engine'
import { marsSun } from './marsSun'

// The engine exports CelestialFrameTransforms, but its typings only describe
// the same functions under Transforms, which holds copies: replacing those
// would not reach the renderer. Same shape, so borrow that type.
const { CelestialFrameTransforms, Simon1994PlanetaryPositions } = engine as unknown as {
  CelestialFrameTransforms: typeof engine.Transforms
  Simon1994PlanetaryPositions: typeof engine.Simon1994PlanetaryPositions
}

const AU = 149_597_870_700
const DEG = Math.PI / 180

/**
 * ICRF → Mars body-fixed rotation (IAU WGCCRE 2009 elements; the 2015
 * revision differs by < 0.002° today). Rz(W) · Rx(90° − δ0) · Rz(90° + α0).
 */
export function icrfToMarsFixed(time: JulianDate, result = new Matrix3()) {
  // days and centuries since J2000, TDB ≈ TT = TAI + 32.184 s
  const d = time.dayNumber - 2451545 + (time.secondsOfDay + 32.184) / 86400
  const T = d / 36525
  const a0 = (317.68143 - 0.1061 * T) * DEG
  const d0 = (52.8865 - 0.0609 * T) * DEG
  const W = CesiumMath.zeroToTwoPi((176.63 + 350.89198226 * d) * DEG)

  // passive rotations (rotate the axes, not the vector)
  const rz = (t: number) => {
    const c = Math.cos(t),
      s = Math.sin(t)
    return new Matrix3(c, s, 0, -s, c, 0, 0, 0, 1)
  }
  const e = Math.PI / 2 - d0
  const rx = new Matrix3(1, 0, 0, 0, Math.cos(e), Math.sin(e), 0, -Math.sin(e), Math.cos(e))
  Matrix3.multiply(rx, rz(Math.PI / 2 + a0), result)
  return Matrix3.multiply(rz(W), result, result)
}

const scratchM = new Matrix3()

/** Sun relative to Mars's centre, ICRF axes, metres (Mars24 direction and distance). */
function sunFromMarsIcrf(time: JulianDate, result = new Cartesian3()) {
  const s = marsSun(time.dayNumber, time.secondsOfDay)
  const lat = s.subLat * DEG,
    lon = s.subLon * DEG
  const r = s.distanceAU * AU
  result.x = r * Math.cos(lat) * Math.cos(lon)
  result.y = r * Math.cos(lat) * Math.sin(lon)
  result.z = r * Math.sin(lat)
  // fixed → ICRF is the transpose of ICRF → fixed
  Matrix3.transpose(icrfToMarsFixed(time, scratchM), scratchM)
  return Matrix3.multiplyByVector(scratchM, result, result)
}

let installed = false

export function installMarsFrames() {
  if (installed) return
  installed = true
  const toFixed = (date: JulianDate, result?: Matrix3) => icrfToMarsFixed(date, result)
  CelestialFrameTransforms.computeIcrfToCentralBodyFixedMatrix = toFixed
  // The SkyBox's star map is in TEME axes, within 0.4° of ICRF since 2000.
  CelestialFrameTransforms.computeTemeToPseudoFixedMatrix = toFixed as typeof CelestialFrameTransforms.computeTemeToPseudoFixedMatrix
  Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame = (date, result) => sunFromMarsIcrf(date ?? JulianDate.now(), result)
}
