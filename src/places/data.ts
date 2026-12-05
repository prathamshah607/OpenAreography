// The static gazetteer built by scripts/fetch_places.py from Wikidata,
// Wikipedia and Wikimedia Commons. Loaded once, at runtime, from /places/.

export type Category = 'crater' | 'volcano' | 'valley' | 'mountain' | 'region' | 'spacecraft' | 'rock'

export interface PlaceImage {
  /** 500 px Wikimedia Commons thumbnail */
  url: string
  file: string
  page?: string
  artist?: string
  license?: string
  w: number
  h: number
}

/** [lat, lon, sol | null, ISO date | null] */
export type TrackPoint = [number, number, number | null, string | null]

export interface MarsPlace {
  /** Wikidata Q-id */
  id: string
  name: string
  cat: Category
  /** Wikidata "instance of" labels */
  types: string[]
  lat: number
  /** east-positive, −180…180 */
  lon: number
  /** diameter or extent, km, when Wikidata has it */
  km: number | null
  /** Wikipedia sitelinks: a fair stand-in for how well known it is */
  sl: number
  rank: number
  desc?: string
  /** English Wikipedia title */
  wiki?: string
  /** lead section of the Wikipedia article, plain text */
  text?: string
  named?: string
  namedDesc?: string
  part?: string
  date?: string
  track?: TrackPoint[]
  img?: PlaceImage
}

export interface Gazetteer {
  generated: string
  source: string
  places: MarsPlace[]
}

export const CATEGORIES: Record<Category, { label: string; plural: string; colour: string; glyph: string }> = {
  spacecraft: { label: 'Spacecraft', plural: 'Landers & rovers', colour: '#ffffff', glyph: '◆' },
  crater: { label: 'Crater', plural: 'Craters', colour: '#f0a99a', glyph: '◯' },
  volcano: { label: 'Volcano', plural: 'Volcanoes', colour: '#e8603a', glyph: '▲' },
  valley: { label: 'Valley', plural: 'Valleys & chasms', colour: '#9db2cc', glyph: '≈' },
  mountain: { label: 'Mountain', plural: 'Mountains & ridges', colour: '#e6d6b4', glyph: '⌃' },
  region: { label: 'Region', plural: 'Plains & regions', colour: '#a9bba0', glyph: '▭' },
  rock: { label: 'Rock', plural: 'Rocks & meteorites', colour: '#a3a3a3', glyph: '•' },
}

export const CATEGORY_ORDER: Category[] = ['spacecraft', 'crater', 'volcano', 'valley', 'mountain', 'region', 'rock']

/** Rough extent when Wikidata has none; keep in step with DEFAULT_KM in the build script. */
const DEFAULT_KM: Record<Category, number> = {
  spacecraft: 4,
  crater: 20,
  volcano: 150,
  valley: 300,
  mountain: 60,
  rock: 0.05,
  region: 900,
}

export const extentKm = (p: MarsPlace) => p.km ?? DEFAULT_KM[p.cat]

export const imageUrl = (p: MarsPlace) => p.img?.url

let loading: Promise<Gazetteer> | undefined
export function loadGazetteer(): Promise<Gazetteer> {
  loading ??= fetch(`${import.meta.env.BASE_URL}places/places.json`).then((r) => {
    if (!r.ok) throw new Error(`places.json: HTTP ${r.status}`)
    return r.json() as Promise<Gazetteer>
  })
  return loading
}

// ───────── geometry ─────────

const MARS_R = 3389.5 // km, mean radius
const rad = (d: number) => (d * Math.PI) / 180

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * MARS_R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Initial bearing from a to b, degrees clockwise from north. */
export function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat))
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon))
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
export const compassPoint = (deg: number) => COMPASS[Math.round(deg / 45) % 8]

export function nearest(places: MarsPlace[], from: MarsPlace, n: number) {
  return places
    .filter((p) => p.id !== from.id && p.name !== from.name)
    .map((p) => ({ p, d: distanceKm(from, p) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
}

// ───────── formatting ─────────

export const fmtLat = (v: number, dp = 2) => `${Math.abs(v).toFixed(dp)}°${v >= 0 ? 'N' : 'S'}`
export const fmtLon = (v: number, dp = 2) => `${Math.abs(v).toFixed(dp)}°${v >= 0 ? 'E' : 'W'}`
export const fmtLatLon = (lat: number, lon: number, dp = 2) => `${fmtLat(lat, dp)} ${fmtLon(lon, dp)}`

export function fmtKm(km: number) {
  if (km < 1) return `${Math.round(km * 1000)} m`
  if (km < 10) return `${km.toFixed(1)} km`
  return `${Math.round(km).toLocaleString()} km`
}

export const fmtMetres = (m: number) => `${m < 0 ? '−' : ''}${Math.abs(Math.round(m)).toLocaleString()} m`

/** The best short line we have about a place. */
export function summary(p: MarsPlace) {
  if (p.desc && !/^(crater|impact crater) on (the planet )?mars$/i.test(p.desc)) return capital(p.desc)
  const what = CATEGORIES[p.cat].label.toLowerCase()
  const size = p.km ? `${fmtKm(p.km)} ${p.cat === 'crater' ? 'wide ' : 'across '}` : ''
  const named = p.named ? `, named after ${p.named}` : ''
  return capital(`${size}${p.types[0]?.replace(/^Mars /, '') ?? what} on Mars${named}`)
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// ───────── search ─────────

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

export interface SearchIndex {
  search(q: string, cats?: Set<Category>, limit?: number): MarsPlace[]
}

export function buildIndex(places: MarsPlace[]): SearchIndex {
  const keys = places.map((p) => ({
    p,
    name: fold(p.name),
    rest: fold([p.desc, p.named, p.part, ...p.types].filter(Boolean).join(' ')),
  }))
  return {
    search(q, cats, limit = 40) {
      const t = fold(q.trim())
      const pool = cats?.size ? keys.filter((k) => cats.has(k.p.cat)) : keys
      if (!t) return pool.slice(0, limit).map((k) => k.p)
      const words = t.split(/\s+/)
      const scored: { p: MarsPlace; s: number }[] = []
      for (const k of pool) {
        let s = 0
        if (k.name === t) s = 100
        else if (k.name.startsWith(t)) s = 60
        else if (k.name.split(/[\s-]/).some((w) => w.startsWith(t))) s = 40
        else if (k.name.includes(t)) s = 25
        else if (words.every((w) => k.name.includes(w) || k.rest.includes(w))) s = 10
        else continue
        scored.push({ p: k.p, s: s + k.p.rank })
      }
      return scored
        .sort((a, b) => b.s - a.s)
        .slice(0, limit)
        .map((x) => x.p)
    },
  }
}
