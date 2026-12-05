import { PERF } from './perf'

/**
 * The main thread draws the camera. Any loading work that has to run there
 * (finishing a DEM tile, fusing a tile where workers can't) waits in this
 * queue and runs after a frame has been drawn, within a small time budget per
 * frame: tight while the camera moves, roomier while it rests. At least one
 * job runs per frame, so loading never stalls, it only spreads out.
 *
 * FrameGovernor reports whether the camera is moving.
 */
type Job = () => void

const queue: Job[] = []
let scheduled = false
let moving = false

export function setCameraMoving(m: boolean) {
  moving = m
}

export function cameraMoving() {
  return moving
}

/** Run `fn` on the main thread when the frame budget allows. */
export function onMainThread<T>(fn: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push(() => {
      try {
        resolve(fn())
      } catch (e) {
        reject(e)
      }
    })
    schedule()
  })
}

function schedule() {
  if (scheduled) return
  scheduled = true
  // rAF, then a macrotask: runs just after this frame is drawn, not before it
  requestAnimationFrame(() => setTimeout(drain, 0))
}

function drain() {
  scheduled = false
  const budget = moving ? PERF.mainSliceMoving : PERF.mainSliceIdle
  const end = performance.now() + budget
  do queue.shift()!()
  while (queue.length && performance.now() < end)
  if (queue.length) schedule()
}
