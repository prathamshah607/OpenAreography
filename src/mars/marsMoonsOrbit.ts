/**
 * Phobos and Deimos: where they are, from mean orbital elements.
 *
 * Shapes, tilts, nodes and their precession: JPL Solar System Dynamics,
 * Planetary Satellite Mean Elements, ephemeris MAR099 (Brozović, Jacobson &
 * Park 2025), epoch 2000-01-01.5 TDB, angles in each moon's Laplace plane
 * with the node counted from where that plane crosses the ICRF equator.
 * That table rounds the periods to 4 digits, which over decades would lose
 * Phobos entirely, so the mean motions come from the precise sidereal
 * periods instead. Mean elements, not a full ephemeris: good to a degree or
 * so along the orbit, plenty to see them rise, cross the sky and transit.
 *
 * Pure maths: positions in ICRF axes relative to Mars's centre, metres.
 */

const DEG = Math.PI / 180

export interface MoonElements {
  name: 'Phobos' | 'Deimos'
  /** semi-major axis, m */
  a: number
  e: number
  /** argument of periapsis, mean anomaly, inclination, node at epoch, degrees */
  w: number
  M: number
  i: number
  node: number
  /** sidereal period, days (mean longitude rate) */
  period: number
  /** apsidal and nodal precession periods, Julian years (0 = none) */
  pApsis: number
  pNode: number
  /** Laplace plane pole, ICRF, degrees */
  poleRA: number
  poleDec: number
  /** triaxial radii, m: long axis toward Mars, middle along the orbit, short along the pole */
  radii: [number, number, number]
}

export const MOONS: MoonElements[] = [
  {
    name: 'Phobos',
    a: 9_375e3,
    e: 0.015,
    w: 216.3,
    M: 189.7,
    i: 1.1,
    node: 169.2,
    period: 0.31891023,
    pApsis: 1.1,
    pNode: 2.3,
    poleRA: 317.7,
    poleDec: 52.9,
    radii: [13.0e3, 11.4e3, 9.1e3],
  },
  {
    name: 'Deimos',
    a: 23_457e3,
    e: 0.0,
    w: 0.0,
    M: 205.0,
    i: 1.8,
    node: 54.3,
    period: 1.2624407,
    pApsis: 0,
    pNode: 56.2,
    poleRA: 316.6,
    poleDec: 53.5,
    radii: [7.8e3, 6.0e3, 5.1e3],
  },
]

export interface MoonState {
  /** position, ICRF axes, m from Mars's centre */
  pos: [number, number, number]
  /** unit orbit normal, ICRF */
  normal: [number, number, number]
}

/** d = days since J2000 TDB. */
export function moonState(m: MoonElements, d: number): MoonState {
  const yr = 365.25
  const node = m.node - (m.pNode ? (360 / (m.pNode * yr)) * d : 0)
  const peri0 = m.node + m.w // longitude of periapsis
  const peri = peri0 + (m.pApsis ? (360 / (m.pApsis * yr)) * d : 0)
  const lambda = peri0 + m.M + (360 / m.period) * d // mean longitude
  const M = (lambda - peri) * DEG
  const w = (peri - node) * DEG
  const O = node * DEG,
    I = m.i * DEG,
    e = m.e

  let E = M
  for (let k = 0; k < 6; k++) E = M + e * Math.sin(E)
  const xp = m.a * (Math.cos(E) - e),
    yp = m.a * Math.sqrt(1 - e * e) * Math.sin(E)

  // orbit plane → Laplace-plane axes (x toward the plane's node on the ICRF equator)
  const cO = Math.cos(O),
    sO = Math.sin(O),
    cw = Math.cos(w),
    sw = Math.sin(w),
    cI = Math.cos(I),
    sI = Math.sin(I)
  const lx = (cO * cw - sO * sw * cI) * xp + (-cO * sw - sO * cw * cI) * yp
  const ly = (sO * cw + cO * sw * cI) * xp + (-sO * sw + cO * cw * cI) * yp
  const lz = sw * sI * xp + cw * sI * yp
  const nx = sO * sI,
    ny = -cO * sI,
    nz = cI

  // Laplace-plane axes → ICRF: x = node of the plane on the equator, z = its pole
  const a = m.poleRA * DEG,
    dd = m.poleDec * DEG
  const X = [-Math.sin(a), Math.cos(a), 0]
  const Z = [Math.cos(dd) * Math.cos(a), Math.cos(dd) * Math.sin(a), Math.sin(dd)]
  const Y = [Z[1] * X[2] - Z[2] * X[1], Z[2] * X[0] - Z[0] * X[2], Z[0] * X[1] - Z[1] * X[0]]
  const toIcrf = (x: number, y: number, z: number): [number, number, number] => [
    X[0] * x + Y[0] * y + Z[0] * z,
    X[1] * x + Y[1] * y + Z[1] * z,
    X[2] * x + Y[2] * y + Z[2] * z,
  ]
  return { pos: toIcrf(lx, ly, lz), normal: toIcrf(nx, ny, nz) }
}
