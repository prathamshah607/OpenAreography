// Persistent tile cache. The tile servers' content never changes, so tiles
// are served cache-first and kept across sessions. Everything else passes
// straight through to the network.
//
// The Cache API has no size limit of its own, so the oldest entries are
// trimmed once the cache passes MAX_ENTRIES (first in, first out). Bump
// VERSION to drop everything cached so far.

const VERSION = 1
const CACHE = `mars-tiles-v${VERSION}`
const MAX_ENTRIES = 6000 // ≈ 0.3–0.6 GB at 50–100 kB a tile
const TRIM_EVERY = 200 // puts between trims

const TILE_URLS = [
  /^https:\/\/trek\.nasa\.gov\/tiles\/Mars\//,
  /^https:\/\/astro\.arcgis\.com\/arcgis\/rest\/services\/OnMars\/[^/]+\/MapServer\/tile\//,
]

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith('mars-tiles-') && name !== CACHE) await caches.delete(name)
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET' || !TILE_URLS.some((re) => re.test(req.url))) return
  event.respondWith(cached(req, event))
})

async function cached(req, event) {
  const cache = await caches.open(CACHE)
  const hit = await cache.match(req, { ignoreVary: true })
  if (hit) return hit
  const res = await fetch(req)
  // 404 = the server has no such tile (no data): worth remembering too.
  // Opaque or partial responses are never stored.
  if ((res.ok || res.status === 404) && res.type !== 'opaque' && res.status !== 206) {
    event.waitUntil(cache.put(req, res.clone()).then(() => maybeTrim(cache)))
  }
  return res
}

let puts = 0
async function maybeTrim(cache) {
  if (++puts % TRIM_EVERY) return
  const keys = await cache.keys()
  for (let i = 0; i < keys.length - MAX_ENTRIES; i++) await cache.delete(keys[i])
}
