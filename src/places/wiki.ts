// On-demand encyclopedia data for one place, fetched from the browser when the
// place card opens: the full English Wikipedia article (sanitised HTML), the
// place's Wikidata identifiers (→ external links), and a Wikimedia Commons
// gallery. All three APIs allow anonymous CORS with `origin=*`. Results are
// memoised per id for the session.

import type { MarsPlace } from './data'

const WP = 'https://en.wikipedia.org'
const WP_API = `${WP}/w/api.php`
const WD_API = 'https://www.wikidata.org/w/api.php'
const COMMONS = 'https://commons.wikimedia.org'
const COMMONS_API = `${COMMONS}/w/api.php`

function api(base: string, params: Record<string, string | number>, signal?: AbortSignal) {
  const u = new URL(base)
  for (const [k, v] of Object.entries({ format: 'json', formatversion: 2, origin: '*', ...params })) u.searchParams.set(k, String(v))
  return fetch(u, { signal }).then((r) => {
    if (!r.ok) throw new Error(`${u.host}: HTTP ${r.status}`)
    return r.json()
  })
}

const memo = new Map<string, Promise<unknown>>()
function once<T>(key: string, f: () => Promise<T>): Promise<T> {
  let p = memo.get(key) as Promise<T> | undefined
  if (!p) {
    p = f()
    memo.set(key, p)
    p.catch(() => memo.delete(key)) // let a later open retry
  }
  return p
}

/** Visible text of an HTML fragment (Commons metadata is HTML). */
export function htmlText(html: string | undefined) {
  if (!html) return ''
  return (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim()
}

const titleOf = (s: string) => decodeURIComponent(s).replace(/_/g, ' ')
export const wikiUrl = (title: string) => `${WP}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`

// ───────── article ─────────

export interface ArticleLink {
  url: string
  text: string
  host: string
}

export interface Article {
  title: string
  revid: number
  url: string
  /** sanitised, ready for innerHTML */
  html: string
  /** top-level sections, in order, for the contents strip */
  sections: { id: string; title: string }[]
  /** the article's own "External links" section, lifted out of the body */
  external: ArticleLink[]
}

const DROP = [
  'script',
  'style',
  'link',
  'meta',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'noscript',
  '.mw-editsection',
  '.navbox',
  '.navbox-styles',
  '.vertical-navbox',
  'table.sidebar',
  '.shortdescription',
  '.mw-jump-link',
  '.sistersitebox',
  '.side-box',
  '.portalbox',
  '.portal',
  '.ambox',
  '.ombox',
  '.metadata',
  '.mw-empty-elt',
  '#coordinates',
  '.noprint.Inline-Template',
  '.mw-authority-control',
  '.authority-control',
].join(',')

/** Sections whose content is apparatus rather than prose; shown collapsed. */
const APPARATUS = /^(references|notes|citations|sources|bibliography|further reading|footnotes|notes and references)$/i

export function loadArticle(title: string, resolve: (title: string) => string | undefined): Promise<Article> {
  return once(`wp:${title}`, async () => {
    const d = await api(WP_API, {
      action: 'parse',
      page: title,
      redirects: 1,
      prop: 'text|revid|displaytitle',
      disableeditsection: 1,
      disabletoc: 1,
    })
    if (d.error) throw new Error(d.error.info ?? d.error.code)
    return sanitise(d.parse.text as string, d.parse.title as string, d.parse.revid as number, resolve)
  })
}

function sanitise(html: string, title: string, revid: number, resolve: (title: string) => string | undefined): Article {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const root = doc.querySelector('.mw-parser-output') ?? doc.body

  root.querySelectorAll(DROP).forEach((n) => n.remove())

  // Sections. Current parser output wraps headings: <div class="mw-heading mw-heading2"><h2 id>…</h2></div>
  const headOf = (el: Element) => (el.matches('.mw-heading') ? el.querySelector('h2,h3,h4,h5,h6') : /^H[2-6]$/.test(el.tagName) ? el : null)
  const levelOf = (el: Element) => {
    const h = headOf(el)
    return h ? +h.tagName[1] : 0
  }

  const external: ArticleLink[] = []
  const sections: Article['sections'] = []
  for (const el of Array.from(root.children)) {
    if (!el.isConnected || levelOf(el) !== 2) continue
    const h = headOf(el)!
    const name = (h.textContent ?? '').trim()
    // everything up to the next h2
    const body: Element[] = []
    for (let n = el.nextElementSibling; n && levelOf(n) !== 2; n = n.nextElementSibling) body.push(n)

    if (/^external links$/i.test(name)) {
      for (const b of body)
        b.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
          const href = absolute(a.getAttribute('href')!)
          if (!/^https?:/.test(href) || href.startsWith(`${WP}/wiki/`)) return
          const text = (a.textContent ?? '').trim()
          if (text && !external.some((x) => x.url === href)) external.push({ url: href, text, host: hostOf(href) })
        })
      el.remove()
      body.forEach((b) => b.remove())
      continue
    }

    if (APPARATUS.test(name)) {
      // fold the section into a <details>
      const det = doc.createElement('details')
      det.className = 'apparatus'
      const sum = doc.createElement('summary')
      sum.textContent = name
      sum.id = h.id
      det.append(sum, ...body)
      el.replaceWith(det)
    }
    sections.push({ id: h.id, title: name })
  }

  for (const el of Array.from(root.querySelectorAll('*'))) {
    for (const a of Array.from(el.attributes)) {
      const n = a.name.toLowerCase()
      if (n.startsWith('on') || n === 'style' || n === 'bgcolor' || n === 'color' || n === 'align' || n === 'valign' || n === 'border')
        el.removeAttribute(a.name)
      else if ((n === 'href' || n === 'src') && /^\s*(javascript|data):/i.test(a.value)) el.removeAttribute(a.name)
    }
  }

  root.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src')
    if (src) img.setAttribute('src', absolute(src))
    const set = img.getAttribute('srcset')
    if (set) img.setAttribute('srcset', set.replace(/(^|,\s*)(\/\/|\/)/g, (_m, sep: string, pre: string) => sep + (pre === '//' ? 'https://' : `${WP}/`)))
    img.setAttribute('loading', 'lazy')
    img.setAttribute('decoding', 'async')
  })

  // Links: places we know open in-app, files open the lightbox, the rest go to Wikipedia in a new tab.
  root.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    const raw = a.getAttribute('href')!
    if (raw.startsWith('#')) {
      a.dataset.anchor = raw.slice(1)
      return
    }
    const wiki = raw.match(/^(?:\.\/|\/wiki\/|https?:\/\/en\.wikipedia\.org\/wiki\/)([^#?]+)/)
    if (wiki) {
      const t = titleOf(wiki[1])
      if (/^File:/i.test(t)) a.dataset.file = t
      else {
        if (!/^(Special|Talk|Category|Help|Wikipedia|Template|Portal):/i.test(t)) a.dataset.wiki = t
        const id = resolve(t)
        if (id) a.dataset.place = id
      }
    }
    a.setAttribute('href', absolute(raw))
    a.setAttribute('target', '_blank')
    a.setAttribute('rel', 'noreferrer noopener')
  })

  // Wide tables scroll sideways rather than blowing out the column
  root.querySelectorAll('table').forEach((t) => {
    if (t.closest('.infobox') && !t.matches('.infobox')) return
    const wrap = doc.createElement('div')
    wrap.className = t.matches('.infobox') ? 'infobox-wrap' : 'table-wrap'
    t.replaceWith(wrap)
    wrap.append(t)
  })

  return { title, revid, url: wikiUrl(title), html: root.innerHTML, sections, external }
}

function absolute(href: string) {
  if (href.startsWith('//')) return `https:${href}`
  if (href.startsWith('./')) return `${WP}/wiki/${href.slice(2)}`
  if (href.startsWith('/')) return `${WP}${href}`
  return href
}

export function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

// ───────── Wikidata → external links ─────────

export interface RefLink {
  label: string
  url: string
  note?: string
  /** library authority records are kept apart from reference works */
  authority?: boolean
}

export interface Identifiers {
  commonsCategory?: string
  links: RefLink[]
}

/** Wikidata properties worth a link, with their URL formatters. */
const ID_PROPS: { p: string; label: string; note?: string; authority?: boolean; url: (v: string) => string }[] = [
  {
    p: 'P2824',
    label: 'Gazetteer of Planetary Nomenclature',
    note: 'IAU / USGS official name record',
    url: (v) => `https://planetarynames.wr.usgs.gov/Feature/${v}`,
  },
  { p: 'P856', label: 'Official website', url: (v) => v },
  { p: 'P973', label: 'Described at', url: (v) => v },
  { p: 'P1417', label: 'Encyclopædia Britannica', url: (v) => `https://www.britannica.com/${v}` },
  { p: 'P2671', label: 'Google Knowledge Graph', authority: true, url: (v) => `https://www.google.com/search?kgmid=${encodeURIComponent(v)}` },
  { p: 'P8189', label: 'National Library of Israel', authority: true, url: (v) => `https://www.nli.org.il/en/authorities/${v}` },
  { p: 'P244', label: 'Library of Congress', authority: true, url: (v) => `https://id.loc.gov/authorities/${v}` },
  { p: 'P214', label: 'VIAF', authority: true, url: (v) => `https://viaf.org/viaf/${v}` },
  { p: 'P227', label: 'GND', authority: true, url: (v) => `https://d-nb.info/gnd/${v}` },
]

export function loadIdentifiers(id: string): Promise<Identifiers> {
  return once(`wd:${id}`, async () => {
    const d = await api(WD_API, { action: 'wbgetentities', ids: id, props: 'claims|sitelinks/urls' })
    const e = d.entities?.[id]
    const claims = (e?.claims ?? {}) as Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>
    const str = (p: string) =>
      (claims[p] ?? []).map((c) => c.mainsnak?.datavalue?.value).filter((v): v is string => typeof v === 'string')

    const links: RefLink[] = []
    for (const def of ID_PROPS) for (const v of str(def.p)) links.push({ label: def.label, url: def.url(v), note: def.note ?? hostOf(def.url(v)), authority: def.authority })

    const commonsCategory = str('P373')[0] ?? (e?.sitelinks?.commonswiki?.title as string | undefined)?.replace(/^Category:/, '')
    return { commonsCategory, links }
  })
}

// ───────── Commons gallery ─────────

export interface CommonsImage {
  title: string
  thumb: string
  w: number
  h: number
  page: string
  artist?: string
  license?: string
  description?: string
  date?: string
}

export interface Gallery {
  images: CommonsImage[]
  /** where the images came from */
  source: { kind: 'category' | 'search'; label: string; url: string }
  /** continuation for "load more", when there is more */
  more?: Record<string, string>
}

const RASTER = /^image\/(jpeg|png|gif|webp|tiff)$/
const IMG_PROPS = {
  prop: 'imageinfo',
  iiprop: 'url|size|mime|extmetadata',
  iiurlwidth: 480,
  iiextmetadatafilter: 'Artist|LicenseShortName|ImageDescription|DateTimeOriginal',
}

interface RawPage {
  title: string
  index?: number
  imageinfo?: {
    thumburl: string
    thumbwidth: number
    thumbheight: number
    descriptionurl: string
    mime: string
    width: number
    extmetadata?: Record<string, { value: string }>
  }[]
}

/** One generator query, following imageinfo continuation until every page has its info. */
async function queryFiles(gen: Record<string, string | number>, signal?: AbortSignal) {
  const pages = new Map<string, RawPage>()
  let cont: Record<string, string> = {}
  let next: Record<string, string> | undefined
  for (let round = 0; round < 6; round++) {
    const d = await api(COMMONS_API, { action: 'query', ...gen, ...IMG_PROPS, ...cont }, signal)
    for (const p of (d.query?.pages ?? []) as RawPage[]) {
      const had = pages.get(p.title)
      if (!had) pages.set(p.title, p)
      else if (!had.imageinfo && p.imageinfo) had.imageinfo = p.imageinfo
    }
    const c = d.continue as Record<string, string> | undefined
    if (!c) break
    const { iicontinue, ...rest } = c
    if (!iicontinue) {
      next = rest // generator continuation: the next page of files
      break
    }
    cont = c
  }
  const list = [...pages.values()].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
  return { images: list.map(toImage).filter((x): x is CommonsImage => !!x), next }
}

function toImage(p: RawPage): CommonsImage | undefined {
  const ii = p.imageinfo?.[0]
  if (!ii || !RASTER.test(ii.mime) || ii.width < 120) return undefined
  const m = ii.extmetadata ?? {}
  return {
    title: p.title,
    thumb: ii.thumburl,
    w: ii.thumbwidth,
    h: ii.thumbheight,
    page: ii.descriptionurl,
    artist: htmlText(m.Artist?.value) || undefined,
    license: m.LicenseShortName?.value,
    description: htmlText(m.ImageDescription?.value) || undefined,
    date: htmlText(m.DateTimeOriginal?.value) || undefined,
  }
}

const PAGE = 40

export function loadGallery(p: MarsPlace, category: string | undefined): Promise<Gallery> {
  return once(`gal:${p.id}`, async () => {
    if (category) {
      const cat = `Category:${category}`
      const r = await queryFiles({ generator: 'categorymembers', gcmtitle: cat, gcmtype: 'file', gcmlimit: PAGE })
      if (r.images.length >= 4) {
        return {
          images: r.images,
          source: { kind: 'category' as const, label: cat, url: `${COMMONS}/wiki/${encodeURIComponent(cat.replace(/ /g, '_'))}` },
          more: r.next && { generator: 'categorymembers', gcmtitle: cat, gcmtype: 'file', gcmlimit: String(PAGE), ...r.next },
        }
      }
    }
    const q = `"${p.name}" Mars`
    const search = { generator: 'search', gsrsearch: `${q} filetype:bitmap`, gsrnamespace: '6', gsrlimit: String(PAGE) }
    const r = await queryFiles(search)
    return {
      images: r.images,
      source: { kind: 'search' as const, label: q, url: `${COMMONS}/w/index.php?search=${encodeURIComponent(q)}&title=Special:MediaSearch&type=image` },
      more: r.next && { ...search, ...r.next },
    }
  })
}

export async function loadMore(g: Gallery): Promise<Gallery> {
  if (!g.more) return g
  const r = await queryFiles(g.more)
  const seen = new Set(g.images.map((i) => i.title))
  const base = Object.fromEntries(Object.entries(g.more).filter(([k]) => !/continue$/.test(k)))
  return { ...g, images: [...g.images, ...r.images.filter((i) => !seen.has(i.title))], more: r.next && { ...base, ...r.next } }
}

/** One file, at a size for the lightbox. */
export function loadFile(title: string, width = 1600): Promise<CommonsImage & { large: string }> {
  return once(`file:${title}:${width}`, async () => {
    const d = await api(COMMONS_API, { action: 'query', titles: title, ...IMG_PROPS, iiurlwidth: width })
    const p = d.query?.pages?.[0] as RawPage | undefined
    const ii = p?.imageinfo?.[0]
    if (!p || !ii) throw new Error(`${title}: not on Commons`)
    const m = ii.extmetadata ?? {}
    return {
      title: p.title,
      thumb: ii.thumburl,
      large: ii.thumburl,
      w: ii.thumbwidth,
      h: ii.thumbheight,
      page: ii.descriptionurl,
      artist: htmlText(m.Artist?.value) || undefined,
      license: m.LicenseShortName?.value,
      description: htmlText(m.ImageDescription?.value) || undefined,
      date: htmlText(m.DateTimeOriginal?.value) || undefined,
    }
  })
}
