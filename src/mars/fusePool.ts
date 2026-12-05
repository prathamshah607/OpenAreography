import { render, type Placed, type Win } from './fuse'

/** Everything one output tile needs, already fetched. */
export interface FuseJob {
  mode: number
  p: ImageBitmap | null
  cWin: Win
  cTiles: Placed
  low: { win: Win; tiles: Placed } | null
}

/** A coarse tile as sent to a worker: the bitmap only if that worker doesn't hold it yet. */
export type WireTile = { key: string; dx: number; dy: number; img?: ImageBitmap }

/** What a worker receives. `evict` is applied before the job is read. */
export interface WireJob {
  id: number
  evict: string[]
  mode: number
  p: ImageBitmap | null
  cWin: Win
  cTiles: WireTile[]
  low: { win: Win; tiles: WireTile[] } | null
}

export type FuseReply = { ready: boolean } | { id: number; img: ImageBitmap } | { id: number; error: string }

/**
 * A small pool of fusion workers, so several tiles fuse in parallel and none
 * of it blocks the main thread. Cesium's request scheduler still drives all
 * fetching on the main thread (priorities, cancellation), and the pool only
 * takes over once a tile's sources have arrived.
 *
 * The tile's own CTX bitmap is transferred to the worker. The coarse tiles
 * (Viking, CTX at 232 m) are shared by many neighbouring tiles. Each worker
 * keeps its own copy of the ones it has been sent, so a coarse tile crosses
 * to a worker once, not once per output tile. The main thread keeps an exact
 * mirror of every worker's cache: it alone decides what to send and what to
 * evict, and messages arrive in order, so the two never disagree. Jobs go to
 * the least busy worker, and among equally busy ones to the worker that
 * already holds the most of the job's coarse tiles.
 *
 * Without WebGL2 in workers (OffscreenCanvas), everything runs on the main
 * thread as before.
 */
const SIZE = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1))
/** Decoded bytes of coarse tiles each worker keeps: ~48 Viking tiles + ~24 CTX-232 m tiles. */
const WORKER_CACHE_BYTES = 40 * 2 ** 20

interface Slot {
  worker: Worker
  pending: Map<number, { resolve: (b: ImageBitmap) => void; reject: (e: Error) => void }>
  /** mirror of the worker's cache: key → decoded bytes, oldest use first */
  held: Map<string, number>
  bytes: number
}

let slots: Slot[] = []
let nextId = 0
let ready: Promise<void> | undefined

function start(): Promise<void> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return Promise.resolve()
  const starting = Array.from({ length: SIZE }, () => {
    const worker = new Worker(new URL('./fuse.worker.ts', import.meta.url), { type: 'module', name: 'fuse' })
    const slot: Slot = { worker, pending: new Map(), held: new Map(), bytes: 0 }
    return new Promise<Slot | null>((resolve) => {
      worker.onmessage = (e: MessageEvent<FuseReply>) => {
        const m = e.data
        if ('ready' in m) return resolve(m.ready ? slot : (worker.terminate(), null))
        const job = slot.pending.get(m.id)
        slot.pending.delete(m.id)
        if ('img' in m) job?.resolve(m.img)
        else job?.reject(new Error(m.error))
      }
      // A worker that dies takes its jobs with it (Cesium retries them) and leaves the pool.
      worker.onerror = (e) => {
        e.preventDefault()
        worker.terminate()
        slots = slots.filter((s) => s !== slot)
        for (const j of slot.pending.values()) j.reject(new Error(`fuse worker: ${e.message}`))
        slot.pending.clear()
        resolve(null)
      }
    })
  })
  return Promise.all(starting).then((s) => {
    slots = s.filter((v) => v !== null)
  })
}

function pick(tiles: Placed[]): Slot {
  const least = Math.min(...slots.map((s) => s.pending.size))
  let best = slots[0]
  let bestHits = -1
  for (const s of slots) {
    if (s.pending.size > least) continue
    let hits = 0
    for (const list of tiles) for (const t of list) if (s.held.has(t.key)) hits++
    if (hits > bestHits) [best, bestHits] = [s, hits]
  }
  return best
}

/** Mark the job's coarse tiles as held by `slot`, and say which ones it must make room by dropping. */
function prepare(slot: Slot, lists: Placed[]): { wire: WireTile[][]; evict: string[] } {
  const needed = new Set<string>()
  const wire = lists.map((list) =>
    list.map(({ key, dx, dy, img }) => {
      needed.add(key)
      const had = slot.held.get(key)
      slot.held.delete(key) // re-insert: most recently used
      if (had !== undefined) {
        slot.held.set(key, had)
        return { key, dx, dy }
      }
      const bytes = img.width * img.height * 4
      slot.held.set(key, bytes)
      slot.bytes += bytes
      return { key, dx, dy, img }
    }),
  )
  const evict: string[] = []
  for (const [key, bytes] of slot.held) {
    if (slot.bytes <= WORKER_CACHE_BYTES) break
    if (needed.has(key)) continue // one huge job may overshoot rather than lose its own tiles
    slot.held.delete(key)
    slot.bytes -= bytes
    evict.push(key)
  }
  return { wire, evict }
}

export async function fuse(job: FuseJob): Promise<ImageBitmap> {
  await (ready ??= start())
  if (slots.length === 0) return render(job.mode, job.p, job.cWin, job.cTiles, job.low)
  const lists = job.low ? [job.cTiles, job.low.tiles] : [job.cTiles]
  const slot = pick(lists)
  const { wire, evict } = prepare(slot, lists)
  const id = nextId++
  const msg: WireJob = {
    id,
    evict,
    mode: job.mode,
    p: job.p,
    cWin: job.cWin,
    cTiles: wire[0],
    low: job.low && { win: job.low.win, tiles: wire[1] },
  }
  return new Promise((resolve, reject) => {
    slot.pending.set(id, { resolve, reject })
    // The coarse bitmaps are copied (the provider's cache keeps them); P is handed over.
    slot.worker.postMessage(msg, job.p ? [job.p] : [])
  })
}
