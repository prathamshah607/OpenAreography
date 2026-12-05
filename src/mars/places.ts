export interface Place {
  name: string
  lat: number
  lon: number
  /** camera height above the ground, metres */
  height: number
  /** approximate ground elevation there (MOLA, metres), so the height holds under exaggeration */
  ground?: number
  /** degrees, negative looks down */
  pitch: number
}

export const PLACES: Place[] = [
  { name: 'Global', lat: 8, lon: -60, height: 9_000_000, pitch: -90 },
  { name: 'Olympus Mons', lat: 18.65, lon: -133.8, height: 350_000, ground: 21_000, pitch: -55 },
  { name: 'Valles Marineris', lat: -13.9, lon: -59.2, height: 400_000, ground: -2_500, pitch: -50 },
  { name: 'Gale Crater', lat: -5.4, lon: 137.8, height: 80_000, ground: -4_000, pitch: -50 },
  { name: 'Hellas Basin', lat: -42.4, lon: 70.5, height: 600_000, ground: -7_000, pitch: -60 },
  { name: 'Jezero', lat: 18.4, lon: 77.7, height: 40_000, ground: -2_500, pitch: -45 },
  // HiRISE-level close-ups
  { name: 'Perseverance landing', lat: 18.42, lon: 77.4508, height: 2_500, ground: -2_570, pitch: -40 },
  { name: 'Curiosity · Mt Sharp', lat: -4.75, lon: 137.38, height: 5_000, ground: -4_300, pitch: -30 },
  { name: 'Columbia Hills', lat: -14.6, lon: 175.5, height: 3_000, ground: -1_900, pitch: -40 },
]
