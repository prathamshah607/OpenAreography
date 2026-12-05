/**
 * Where the Sun is, seen from Mars: the Mars24 algorithm (Allison & McEwen
 * 2000, Planet. Space Sci. 48, 215; https://www.giss.nasa.gov/tools/mars24/help/algorithm.html).
 * Good to about 0.01° in Ls and a few seconds in solar time for dates within
 * a few centuries of J2000, far better than anything this globe can show.
 *
 * Longitudes here are planetocentric, east-positive (Cesium's convention);
 * Mars24 itself works in west longitude, converted at the end.
 *
 * Pure maths on a Julian date; no Cesium objects, so it can be tested alone.
 */

const DEG = Math.PI / 180
const sinD = (d: number) => Math.sin(d * DEG)
const cosD = (d: number) => Math.cos(d * DEG)
const mod = (x: number, m: number) => ((x % m) + m) % m

/** Earth seconds in one mean solar day on Mars (24 h 39 m 35.244 s). */
export const SOL_SECONDS = 86400 * 1.0274912517
/** TT − TAI, seconds. Cesium's JulianDate counts TAI internally. */
const TT_MINUS_TAI = 32.184

/** Planetary perturbations of Mars's orbit (Mars24 step B-4). */
const PBS: [number, number, number][] = [
  // amplitude °, period (Julian years), phase °
  [0.0071, 2.2353, 49.409],
  [0.0057, 2.7543, 168.173],
  [0.0039, 1.1177, 191.837],
  [0.0037, 15.7866, 21.736],
  [0.0021, 2.1354, 15.704],
  [0.002, 2.4694, 95.528],
  [0.0018, 32.8493, 49.095],
]

export interface MarsSun {
  /** Areocentric solar longitude, degrees: 0 northern spring equinox, 90 northern summer solstice… */
  ls: number
  /** Subsolar point, degrees (planetocentric latitude, east longitude in −180…180). */
  subLat: number
  subLon: number
  /** Equation of time, degrees (true minus mean solar time × 15). */
  eot: number
  /** Mars Sol Date: sols since 29 Dec 1873, with fraction. */
  msd: number
  /** Coordinated Mars Time (mean solar time at the prime meridian), hours. */
  mtc: number
  /** Sun–Mars distance, AU. */
  distanceAU: number
  /** Mars Year in the Clancy et al. numbering (MY 1 began 11 April 1955). */
  marsYear: number
}

/**
 * The Sun for a Julian date given as TAI day number + seconds, which is what
 * Cesium's JulianDate holds (`dayNumber`, `secondsOfDay`).
 */
export function marsSun(dayNumber: number, secondsOfDay: number): MarsSun {
  // A-1…A-5: days since J2000 in Terrestrial Time. Split the sum so the
  // fraction keeps its precision.
  const dt = dayNumber - 2451545 + (secondsOfDay + TT_MINUS_TAI) / 86400

  // B-1…B-5: mean anomaly, fictitious mean sun, perturbations, equation of centre, Ls.
  const M = mod(19.3871 + 0.52402073 * dt, 360)
  const alphaFMS = mod(270.3871 + 0.524038496 * dt, 360)
  let pbs = 0
  for (const [a, tau, phi] of PBS) pbs += a * cosD((0.985626 * dt) / tau + phi)
  const eoc =
    (10.691 + 3.0e-7 * dt) * sinD(M) +
    0.623 * sinD(2 * M) +
    0.05 * sinD(3 * M) +
    0.005 * sinD(4 * M) +
    0.0005 * sinD(5 * M) +
    pbs
  const ls = mod(alphaFMS + eoc, 360)

  // C-1: equation of time, degrees.
  const eot = 2.861 * sinD(2 * ls) - 0.071 * sinD(4 * ls) + 0.002 * sinD(6 * ls) - eoc

  // C-2: Mars Sol Date and Coordinated Mars Time.
  const msd = (dt - 4.5) / 1.0274912517 + 44796.0 - 0.0009626
  const mtc = mod(24 * msd, 24)

  // D-1: subsolar longitude, west-positive; noon there means LTST = 12 h.
  const subLonWest = mod(mtc * 15 + eot + 180, 360)
  const subLon = mod(-subLonWest + 180, 360) - 180

  // D-2: solar declination, planetocentric: the geometric direction to the
  // Sun, which is what a 3D light vector needs. (Mars24 adds 0.25°·sin Ls to
  // make it planetographic; checked against IAU rotation × JPL orbit, the
  // plain arcsine is the geometric value to < 0.01°.)
  const subLat = Math.asin(0.42565 * sinD(ls)) / DEG

  // D-3: heliocentric distance.
  const distanceAU =
    1.5236 * (1.00436 - 0.09309 * cosD(M) - 0.004336 * cosD(2 * M) - 0.00031 * cosD(3 * M) - 0.00003 * cosD(4 * M))

  // Mars Year: MY 1 began at Ls 0 on 1955-04-11 (JD 2435208.5). Step back to
  // this year's Ls 0 with the mean motion; the error is a fraction of a day.
  const jd = dt + 2451545
  const MARS_YEAR_DAYS = 686.9726
  const marsYear = 1 + Math.round((jd - 2435208.5 - (ls / 360) * MARS_YEAR_DAYS) / MARS_YEAR_DAYS)

  return { ls, subLat, subLon, eot, msd, mtc, distanceAU, marsYear }
}

/** Apparent radius of the solar disc, degrees (0.2666° at 1 AU; about 0.17° from Mars). */
export function sunSemiDiameter(sun: MarsSun) {
  return 0.2666 / sun.distanceAU
}

/**
 * Local mean solar time (LMST), hours 0…24, at an east longitude: the evenly
 * ticking clock Mars missions keep. Sundial time (LTST) runs up to ~50 min
 * ahead of or behind it over a Mars year (the equation of time).
 */
export function localMeanTime(sun: MarsSun, lonEast: number) {
  return mod(sun.mtc + lonEast / 15, 24)
}

/** Local true solar time (sundial time), hours 0…24, at an east longitude. */
export function localSolarTime(sun: MarsSun, lonEast: number) {
  return mod(sun.mtc + lonEast / 15 + sun.eot / 15, 24)
}

/** Elevation of the Sun's centre above the horizon (no refraction; Mars has almost none), degrees. */
export function solarElevation(sun: MarsSun, lat: number, lon: number) {
  const s = sinD(lat) * sinD(sun.subLat) + cosD(lat) * cosD(sun.subLat) * cosD(lon - sun.subLon)
  return Math.asin(Math.max(-1, Math.min(1, s))) / DEG
}

/**
 * Sunrise and sunset in local true solar time at a latitude, hours; the
 * upper limb touching a level horizon. null when the Sun does not cross the
 * horizon that sol (polar day or polar night).
 */
export function sunriseSunset(sun: MarsSun, lat: number): { rise: number; set: number } | { polar: 'day' | 'night' } {
  const h0 = -sunSemiDiameter(sun)
  const c = (sinD(h0) - sinD(lat) * sinD(sun.subLat)) / (cosD(lat) * cosD(sun.subLat))
  if (c <= -1) return { polar: 'day' }
  if (c >= 1) return { polar: 'night' }
  const H = Math.acos(c) / DEG / 15
  return { rise: 12 - H, set: 12 + H }
}

/** Season name for the hemisphere a latitude is in. */
export function season(ls: number, lat: number) {
  const north = ['spring', 'summer', 'autumn', 'winter'][Math.floor(mod(ls, 360) / 90)]
  if (lat >= 0) return `Northern ${north}`
  const south = { spring: 'autumn', summer: 'winter', autumn: 'spring', winter: 'summer' }[north]!
  return `Southern ${south}`
}
