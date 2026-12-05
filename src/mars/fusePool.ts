import { buildMesh, decode, type DemJob, type MeshParts } from './demMesh'
import { render, type Placed, type Win } from './fuse'
import { cameraMoving, onMainThread } from './mainBudget'
import { PERF } from './perf'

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
export type WireJob =
  | {
      kind: 'fuse'
      id: number
      evict: string[]
      mode: number
      p: ImageBitmap | null
      cWin: Win
      cTiles: WireTile[]
      low: { win: Win; tiles: WireTile[] } | null
    }
  | ({ kind: 'dem'; id: number } & DemJob)

export type FuseReply =
  | { ready: boolean; gl: boolean }
  | { id: number; img: ImageBitmap }
  | { id: number; mesh: MeshParts }
  | { id: number; error: string }

/**
 * A small pool of workers for the loading work: fusing imagery tiles
 * (fuse.ts, WebGL2 in an OffscreenCanvas) and decoding and meshing DEM tiles
 * (demMesh.ts). Cesium's request scheduler still drives all fetching on the
 * main thread (priorities, cancellation), and the pool only takes over once a
 * tile's sources have arrived.
 *
 * Threads: PERF.workers, which leaves one core free for the main thread (the
 * camera) after Cesium's own workers. Jobs wait here, on the main side, and
 * each worker gets at most two at a time. So a burst of tiles never queues
 * deep inside a worker, terrain jobs (cheap, and they decide where the ground
 * is) overtake imagery, and on low-end devices only one job is out at a time
 * while the camera moves, so the workers' GPU work doesn't compete with drawing.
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
 * Without workers, or without WebGL2 in them, that work runs on the main
 * thread, but only in the frame budget mainBudget.ts allows.
 */
const DEPTH = 2

interface Slot {
  worker: Worker
  /** WebGL2 works in this worker: it can fuse */
  gl: boolean
  pending: Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>
  /** mirror of the worker's cache: key → decoded bytes, oldest use first */
  held: Map<string, number>
  bytes: number
}

type Queued =
  | { kind: 'fuse'; job: FuseJob; resolve: (b: ImageBitmap) => void; reject: (e: Error) => void }
  | { kind: 'dem'; job: DemJob; resolve: (m: MeshParts) => void; reject: (e: Error) => void }

let slots: Slot[] = []
let nextId = 0
let ready: Promise<void> | undefined
const demQueue: Queued[] = []
const fuseQueue: Queued[] = []

function start(): Promise<void> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return Promise.resolve()
  const starting = Array.from({ length: PERF.workers }, () => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./fuse.worker.ts', import.meta.url), { type: 'module', name: 'fuse' })
    } catch {
      return Promise.resolve(null)
    }
    const slot: Slot = { worker, gl: false, pending: new Map(), held: new Map(), bytes: 0 }
    return new Promise<Slot | null>((resolve) => {
      worker.onmessage = (e: MessageEvent<FuseReply>) => {
        const m = e.data
        if ('ready' in m) {
          slot.gl = m.gl
          return resolve(m.ready ? slot : (worker.terminate(), null))
        }
        const job = slot.pending.get(m.id)
        slot.pending.delete(m.id)
        if ('img' in m) job?.resolve(m.img as never)
        else if ('mesh' in m) job?.resolve(m.mesh as never)
        else job?.reject(new Error(m.error))
        pump()
      }
      // A worker that dies takes its jobs with it (Cesium retries them) and leaves the pool.
      worker.onerror = (e) => {
        e.preventDefault()
        worker.terminate()
        slots = slots.filter((s) => s !== slot)
        for (const j of slot.pending.values()) j.reject(new Error(`fuse worker: ${e.message}`))
        slot.pending.clear()
        resolve(null)
        pump()
      }
    })
  })
  return Promise.all(starting).then((s) => {
    slots = s.filter((v) => v !== null)
  })
}

function inFlight() {
  let n = 0
  for (const s of slots) n += s.pending.size
  return n
}

/** Hand queued jobs to workers while there is room. */
function pump() {
  const cap = PERF.tier === 'low' && cameraMoving() ? 1 : slots.length * DEPTH
  while (inFlight() < cap) {
    const q = demQueue[0] ?? fuseQueue[0]
    if (!q) return
    const slot = pick(q)
    if (!slot) {
      // no worker can take this kind: run it on the main thread, in budget
      ;(q.kind === 'dem' ? demQueue : fuseQueue).shift()
      runOnMain(q)
      continue
    }
    if (slot.pending.size >= DEPTH) return
    ;(q.kind === 'dem' ? demQueue : fuseQueue).shift()
    send(slot, q)
  }
}

function runOnMain(q: Queued) {
  if (q.kind === 'fuse') {
    const { mode, p, cWin, cTiles, low } = q.job
    onMainThread(() => render(mode, p, cWin, cTiles, low)).then(q.resolve, q.reject)
  } else {
    demOnMain(q.job).then(q.resolve, q.reject)
  }
}

/** Decoding is async browser work; only the meshing loop needs the frame budget. */
async function demOnMain(job: DemJob) {
  const h = await decode(job.blob, job.encoding)
  return onMainThread(() => buildMesh(h, job))
}

function pick(q: Queued): Slot | undefined {
  const able = q.kind === 'fuse' ? slots.filter((s) => s.gl) : slots
  if (able.length === 0) return undefined
  const least = Math.min(...able.map((s) => s.pending.size))
  if (q.kind === 'dem') return able.find((s) => s.pending.size === least)
  const lists = q.job.low ? [q.job.cTiles, q.job.low.tiles] : [q.job.cTiles]
  let best = able[0]
  let bestHits = -1
  for (const s of able) {
    if (s.pending.size > least) continue
    let hits = 0
    for (const list of lists) for (const t of list) if (s.held.has(t.key)) hits++
    if (hits > bestHits) [best, bestHits] = [s, hits]
  }
  return best
}

function send(slot: Slot, q: Queued) {
  const id = nextId++
  slot.pending.set(id, { resolve: q.resolve as (v: never) => void, reject: q.reject })
  if (q.kind === 'dem') {
    slot.worker.postMessage({ kind: 'dem', id, ...q.job } satisfies WireJob)
    return
  }
  const job = q.job
  const lists = job.low ? [job.cTiles, job.low.tiles] : [job.cTiles]
  const { wire, evict } = prepare(slot, lists)
  const msg: WireJob = {
    kind: 'fuse',
    id,
    evict,
    mode: job.mode,
    p: job.p,
    cWin: job.cWin,
    cTiles: wire[0],
    low: job.low && { win: job.low.win, tiles: wire[1] },
  }
  // The coarse bitmaps are copied (the provider's cache keeps them); P is handed over.
  slot.worker.postMessage(msg, job.p ? [job.p] : [])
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
    if (slot.bytes <= PERF.workerCacheBytes) break
    if (needed.has(key)) continue // one huge job may overshoot rather than lose its own tiles
    slot.held.delete(key)
    slot.bytes -= bytes
    evict.push(key)
  }
  return { wire, evict }
}

export async function fuse(job: FuseJob): Promise<ImageBitmap> {
  await (ready ??= start())
  return new Promise((resolve, reject) => {
    fuseQueue.push({ kind: 'fuse', job, resolve, reject })
    pump()
  })
}

/** A DEM tile's mesh arrays, built off the main thread where possible. */
export async function meshDem(job: DemJob): Promise<MeshParts> {
  await (ready ??= start())
  if (slots.length === 0) return demOnMain(job)
  return new Promise((resolve, reject) => {
    demQueue.push({ kind: 'dem', job, resolve, reject })
    pump()
  })
}
