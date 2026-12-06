// The Mars library index: titles, short descriptions and thumbnails for every
// article, sharded by shelf (see scripts/fetch_library.py). Only the manifest is
// fetched when the library opens; a shelf's file is fetched when it is opened;
// the title index when first needed for search or in-article links. Full
// articles come from Wikipedia on demand (places/wiki.ts).

export interface SubShelfInfo {
  title: string
  count: number
}

export interface ShelfInfo {
  id: string
  title: string
  blurb: string
  count: number
  subs: SubShelfInfo[]
}

export interface Manifest {
  generated: string
  total: number
  shelves: ShelfInfo[]
}

/** [title, short description, thumbnail tail, gazetteer id (when the globe has it)] */
export type Row = [title: string, desc: string, thumb: string, place: string]

export interface ShelfData {
  id: string
  subs: { title: string; count: number; rows: Row[] }[]
}

const base = `${import.meta.env.BASE_URL}library/`

const memo = new Map<string, Promise<unknown>>()
function once<T>(file: string): Promise<T> {
  let p = memo.get(file) as Promise<T> | undefined
  if (!p) {
    p = fetch(`${base}${file}`).then((r) => {
      if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`)
      return r.json() as Promise<T>
    })
    memo.set(file, p)
    p.catch(() => memo.delete(file))
  }
  return p
}

export const loadManifest = () => once<Manifest>('shelves.json')
export const loadShelf = (id: string) => once<ShelfData>(`${id}.json`)

/** every title with its shelf index */
export type SearchIndex = [title: string, shelf: number][]
export const loadSearchIndex = () => once<SearchIndex>('search.json')

/** A thumbnail `w` px wide, rebuilt from the stored tail ("commons/thumb/a/ab/File.jpg/~File.jpg"). */
export function thumbUrl(tail: string, w = 120) {
  return tail ? `https://upload.wikimedia.org/wikipedia/${tail.replace('~', `${w}px-`)}` : ''
}

export interface Hit {
  title: string
  shelf: number
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/** Title search: whole-title prefix, then word prefix, then substring; shorter titles first. */
export function search(index: SearchIndex, query: string, limit = 120): Hit[] {
  const q = norm(query.trim())
  if (!q) return []
  const scored: { h: Hit; s: number }[] = []
  for (const [title, shelf] of index) {
    const t = norm(title)
    const at = t.indexOf(q)
    if (at < 0) continue
    const s = (at === 0 ? 0 : t[at - 1] === ' ' || t[at - 1] === '(' ? 1 : 2) * 1000 + t.length
    scored.push({ h: { title, shelf }, s })
  }
  scored.sort((a, b) => a.s - b.s)
  return scored.slice(0, limit).map((x) => x.h)
}

const rowMaps = new WeakMap<ShelfData, Map<string, { row: Row; sub: string }>>()

/** title → row (and its sub-shelf) for one loaded shelf; built once. */
export function rowIndex(d: ShelfData) {
  let m = rowMaps.get(d)
  if (!m) {
    m = new Map()
    for (const s of d.subs) for (const row of s.rows) m.set(row[0], { row, sub: s.title })
    rowMaps.set(d, m)
  }
  return m
}

/** `#lib=Olympus_Mons` → "Olympus Mons" (and `#lib` alone → ''), else null. */
export function libraryFromHash(hash: string): string | null {
  const m = hash.match(/^#lib(?:=(.*))?$/)
  if (!m) return null
  try {
    return decodeURIComponent(m[1] ?? '').replace(/_/g, ' ')
  } catch {
    return ''
  }
}
