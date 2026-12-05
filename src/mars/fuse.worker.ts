import { render, setup, type Placed } from './fuse'
import type { FuseReply, WireJob, WireTile } from './fusePool'

// One fusion worker: its own WebGL2 context, one tile at a time. It reports
// first whether WebGL2 works off the main thread here; if not, the pool
// falls back to fusing on the main thread.
//
// It keeps the coarse tiles it has been sent. The pool mirrors this cache
// and decides every insertion and eviction, so this side only follows.

let ok = true
try {
  setup()
} catch {
  ok = false
}
postMessage({ ready: ok } satisfies FuseReply)

const held = new Map<string, ImageBitmap>()

/** Store a job's new tiles first (the same tile can appear twice where a window wraps the antimeridian). */
function store(tiles: WireTile[]) {
  for (const { key, img } of tiles) if (img) held.set(key, img)
}

function resolve(tiles: WireTile[]): Placed {
  return tiles.map(({ key, dx, dy }) => {
    const have = held.get(key)
    if (!have) throw new Error(`fuse worker: coarse tile not held: ${key}`)
    return { key, dx, dy, img: have }
  })
}

onmessage = (e: MessageEvent<WireJob>) => {
  const job = e.data
  for (const key of job.evict) {
    held.get(key)?.close()
    held.delete(key)
  }
  store(job.cTiles)
  if (job.low) store(job.low.tiles)
  try {
    const cTiles = resolve(job.cTiles)
    const low = job.low && { win: job.low.win, tiles: resolve(job.low.tiles) }
    const img = render(job.mode, job.p, job.cWin, cTiles, low)
    postMessage({ id: job.id, img } satisfies FuseReply, { transfer: [img] })
  } catch (err) {
    job.p?.close()
    postMessage({ id: job.id, error: String(err) } satisfies FuseReply)
  }
}
