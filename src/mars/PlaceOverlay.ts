import { Cartesian2, Cartesian3, Cartographic, EllipsoidalOccluder, type Ellipsoid } from '@cesium/core'
import { PerspectiveFrustum, SceneTransforms, type CesiumWidget } from '@cesium/engine'
import { CATEGORIES, extentKm, type Category, type MarsPlace } from '../places/data'

/**
 * Map labels for the gazetteer, drawn as HTML on top of the canvas rather than
 * as Cesium labels: CSS styling, hover and click for free, and we decide
 * ourselves which ones fit.
 *
 * Every frame Cesium renders (requestRenderMode, so only when something moves):
 *   1. drop places behind the camera or below the horizon
 *   2. keep those whose extent covers enough pixels at this distance
 *   3. place them in rank order; a label that would overlap one already
 *      placed becomes a bare dot, and a dot that would overlap is dropped
 * Rover traverses (Wikidata coordinates with dates) are drawn as SVG lines.
 */

const MAX_LABELS = 140
const MAX_DOTS = 320
const LABEL_H = 18
const DOT = 7
/** How long a sampled ground height is trusted, ms. Tiles keep refining under us. */
const HEIGHT_TTL = 700
/** Spacecraft are tiny but are what people look for: let them show from further away. */
const REACH: Partial<Record<Category, number>> = { spacecraft: 14, rock: 6 }

interface Anchor {
  carto: Cartographic
  surface: Cartesian3
  normal: Cartesian3
  /** sampled ground height (exaggerated, as the globe draws it), metres */
  h: number
  t: number
}

interface Candidate {
  p: MarsPlace
  i: number
  x: number
  y: number
  prio: number
  px: number
}

export interface OverlayHandlers {
  onSelect(p: MarsPlace): void
  onHover(p: MarsPlace | null, at?: { x: number; y: number }): void
}

export class PlaceOverlay {
  private readonly widget: CesiumWidget
  private readonly ellipsoid: Ellipsoid
  private readonly root: HTMLDivElement
  private readonly svg: SVGSVGElement
  private readonly pinLayer: HTMLDivElement
  private readonly handlers: OverlayHandlers
  private places: MarsPlace[] = []
  private anchors: Anchor[] = []
  private tracks = new Map<string, Anchor[]>()
  private pins = new Map<string, HTMLDivElement>()
  private shown = new Set<string>()
  private byId = new Map<string, number>()
  private cats = new Set<Category>(Object.keys(CATEGORIES) as Category[])
  private threshold = 32
  private selected: string | null = null
  private hovered: string | null = null
  private visible = true
  private readonly occluder: EllipsoidalOccluder
  private readonly removeListener: () => void
  private readonly scratch = new Cartesian3()
  private readonly scratch2 = new Cartesian2()
  private readonly toPoint = new Cartesian3()

  constructor(widget: CesiumWidget, ellipsoid: Ellipsoid, parent: HTMLElement, handlers: OverlayHandlers) {
    this.widget = widget
    this.ellipsoid = ellipsoid
    this.handlers = handlers
    this.occluder = new EllipsoidalOccluder(ellipsoid, Cartesian3.ZERO)

    this.root = document.createElement('div')
    this.root.className = 'place-overlay'
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    this.svg.classList.add('tracks')
    this.pinLayer = document.createElement('div')
    this.root.append(this.svg, this.pinLayer)
    parent.append(this.root)

    this.root.addEventListener('click', this.onClick)
    this.root.addEventListener('pointerover', this.onOver)
    this.root.addEventListener('pointerout', this.onOut)
    // labels sit over the canvas: let the wheel through so zooming isn't blocked
    this.root.addEventListener('wheel', this.onWheel, { passive: false })

    this.removeListener = widget.scene.postRender.addEventListener(() => this.update())
  }

  destroy() {
    this.removeListener()
    this.root.remove()
  }

  setPlaces(places: MarsPlace[]) {
    this.places = places
    this.byId = new Map(places.map((p, i) => [p.id, i]))
    this.anchors = places.map((p) => this.anchor(p.lat, p.lon))
    this.tracks = new Map(
      places.filter((p) => p.track).map((p) => [p.id, p.track!.map(([lat, lon]) => this.anchor(lat, lon))]),
    )
    this.redraw()
  }

  setCategories(cats: Set<Category>) {
    this.cats = cats
    this.redraw()
  }

  /** 0 = only the biggest names, 1 = everything that fits */
  setDensity(d: number) {
    this.threshold = 90 * Math.pow(0.06, d) // 90 px … ~5 px
    this.redraw()
  }

  setSelected(id: string | null) {
    this.selected = id
    this.redraw()
  }

  setVisible(on: boolean) {
    this.visible = on
    this.root.style.display = on ? '' : 'none'
    this.redraw()
  }

  /** Exaggeration changed: every cached ground height is stale. */
  invalidateHeights() {
    for (const a of this.anchors) a.t = 0
    for (const t of this.tracks.values()) for (const a of t) a.t = 0
    this.redraw()
  }

  private redraw() {
    this.widget.scene.requestRender()
  }

  private anchor(lat: number, lon: number): Anchor {
    const carto = Cartographic.fromDegrees(lon, lat, 0)
    const surface = this.ellipsoid.cartographicToCartesian(carto)
    const normal = this.ellipsoid.geodeticSurfaceNormal(surface)
    return { carto, surface, normal, h: 0, t: 0 }
  }

  /**
   * Horizon test for a point at height h. The plain ellipsoid occluder breaks
   * below the datum: Valles Marineris and Hellas floors are kilometres under it,
   * and a camera inside the ellipsoid hides everything below eye level. So test
   * against the ellipsoid shrunk to the lower of the point and the camera.
   */
  private aboveHorizon(point: Cartesian3, h: number): boolean {
    const camH = this.widget.camera.positionCartographic.height
    const shrink = Math.min(h, camH, 0) - 100
    if (shrink >= -100) return this.occluder.isPointVisible(point)
    const r = this.ellipsoid.radii
    const cam = this.widget.camera.positionWC
    const cx = cam.x / (r.x + shrink), cy = cam.y / (r.y + shrink), cz = cam.z / (r.z + shrink)
    const vx = point.x / (r.x + shrink) - cx, vy = point.y / (r.y + shrink) - cy, vz = point.z / (r.z + shrink) - cz
    const vh2 = cx * cx + cy * cy + cz * cz - 1
    const vtDotVc = -(vx * cx + vy * cy + vz * cz)
    const occluded = vh2 < 0 ? vtDotVc > 0 : vtDotVc > vh2 && (vtDotVc * vtDotVc) / (vx * vx + vy * vy + vz * vz) > vh2
    return !occluded
  }

  /** World position of an anchor on the (exaggerated) terrain; refreshes the height now and then. */
  private position(a: Anchor, now: number, result: Cartesian3): { pos: Cartesian3; changed: boolean } {
    let changed = false
    if (now - a.t > HEIGHT_TTL) {
      const h = this.widget.scene.globe.getHeight(a.carto)
      a.t = now
      if (h !== undefined && Math.abs(h - a.h) > 1) {
        a.h = h
        changed = true
      }
    }
    Cartesian3.multiplyByScalar(a.normal, a.h, result)
    Cartesian3.add(a.surface, result, result)
    return { pos: result, changed }
  }

  private update() {
    if (!this.visible || this.places.length === 0) return
    const { scene, camera, canvas } = this.widget
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    const camPos = camera.positionWC
    const dir = camera.directionWC
    this.occluder.cameraPosition = camPos
    const fovy = (camera.frustum instanceof PerspectiveFrustum ? camera.frustum.fovy : undefined) ?? 1
    const focal = h / (2 * Math.tan(fovy / 2))
    const now = performance.now()
    let heightsChanged = false

    // ── 1–2: what could be labelled ──
    const cands: Candidate[] = []
    for (let i = 0; i < this.places.length; i++) {
      const p = this.places[i]
      const sel = p.id === this.selected
      if (!sel && !this.cats.has(p.cat)) continue
      const a = this.anchors[i]
      // cheap tests on the cached position first; refresh height only for survivors
      Cartesian3.multiplyByScalar(a.normal, a.h, this.scratch)
      Cartesian3.add(a.surface, this.scratch, this.scratch)
      Cartesian3.subtract(this.scratch, camPos, this.toPoint)
      if (Cartesian3.dot(this.toPoint, dir) <= 0) continue
      if (!this.aboveHorizon(this.scratch, a.h)) continue
      const dist = Cartesian3.magnitude(this.toPoint)
      const px = ((extentKm(p) * 1000) / dist) * focal
      const reach = REACH[p.cat] ?? 1
      // no upper bound: a place stays labelled however far you zoom into it
      if (!sel && px * reach < this.threshold) continue
      const { pos, changed } = this.position(a, now, this.scratch)
      heightsChanged ||= changed
      const s = SceneTransforms.worldToWindowCoordinates(scene, pos, this.scratch2)
      if (!s || s.x < -40 || s.y < -20 || s.x > w + 20 || s.y > h + 20) continue
      // rank, plus a nudge for things that fill more of the view
      const prio = (sel ? 1000 : 0) + p.rank + Math.log2(Math.max(px * reach, 1)) * 0.5
      cands.push({ p, i, x: s.x, y: s.y, prio, px })
    }
    cands.sort((a, b) => b.prio - a.prio)

    // ── 3: declutter ──
    const boxes: number[] = [] // x0, y0, x1, y1, …
    const hits = (x0: number, y0: number, x1: number, y1: number) => {
      for (let k = 0; k < boxes.length; k += 4) {
        if (x0 < boxes[k + 2] && x1 > boxes[k] && y0 < boxes[k + 3] && y1 > boxes[k + 1]) return true
      }
      return false
    }
    const used = new Set<string>()
    let labels = 0
    let dots = 0
    for (const c of cands) {
      const { p, x, y } = c
      const sel = p.id === this.selected
      const big = extentKm(p) >= 600 && p.cat !== 'spacecraft'
      const tier = sel ? 1 : c.prio > 9 ? 1 : c.prio > 6.5 ? 2 : 3
      const charW = big ? 8.2 : tier === 1 ? 7.4 : tier === 2 ? 6.9 : 6.4
      const lw = 16 + p.name.length * charW
      let mode: 'label' | 'dot' | null = null
      if (labels < MAX_LABELS && (sel || !hits(x - 6, y - LABEL_H / 2, x + lw, y + LABEL_H / 2))) {
        mode = 'label'
        labels++
        boxes.push(x - 6, y - LABEL_H / 2, x + lw, y + LABEL_H / 2)
      } else if (dots < MAX_DOTS && !hits(x - DOT / 2, y - DOT / 2, x + DOT / 2, y + DOT / 2)) {
        mode = 'dot'
        dots++
        boxes.push(x - DOT / 2, y - DOT / 2, x + DOT / 2, y + DOT / 2)
      }
      if (!mode) continue
      used.add(p.id)
      const el = this.pin(p)
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
      const cls = `pin cat-${p.cat} tier-${tier}${big ? ' big' : ''}${mode === 'dot' ? ' bare' : ''}${sel ? ' sel' : ''}${p.id === this.hovered ? ' hov' : ''}`
      if (el.className !== cls) el.className = cls
      if (!this.shown.has(p.id)) {
        el.style.display = ''
        this.shown.add(p.id)
      }
    }
    for (const id of this.shown) {
      if (!used.has(id)) {
        this.pins.get(id)!.style.display = 'none'
        this.shown.delete(id)
      }
    }

    this.drawTracks(used, now, w, h)
    if (heightsChanged) requestAnimationFrame(() => scene.requestRender())
  }

  private pin(p: MarsPlace) {
    let el = this.pins.get(p.id)
    if (!el) {
      el = document.createElement('div')
      el.dataset.id = p.id
      const dot = document.createElement('i')
      const label = document.createElement('span')
      label.textContent = p.name
      el.append(dot, label)
      el.style.setProperty('--c', CATEGORIES[p.cat].colour)
      this.pinLayer.append(el)
      this.pins.set(p.id, el)
    }
    return el
  }

  private drawTracks(shownIds: Set<string>, now: number, w: number, h: number) {
    const { scene, camera } = this.widget
    const parts: string[] = []
    for (const [id, anchors] of this.tracks) {
      if (!shownIds.has(id) && id !== this.selected) continue
      const sel = id === this.selected
      const pts: string[] = []
      const dots: string[] = []
      const flush = () => {
        if (pts.length > 1) parts.push(`<polyline class="${sel ? 'sel' : ''}" points="${pts.join(' ')}"/>`)
        pts.length = 0
      }
      const track = this.places[this.byId.get(id)!].track!
      anchors.forEach((a, k) => {
        const { pos } = this.position(a, now, this.scratch)
        Cartesian3.subtract(pos, camera.positionWC, this.toPoint)
        if (Cartesian3.dot(this.toPoint, camera.directionWC) <= 0 || !this.aboveHorizon(pos, a.h)) return flush()
        const s = SceneTransforms.worldToWindowCoordinates(scene, pos, this.scratch2)
        if (!s) return flush()
        pts.push(`${s.x.toFixed(1)},${s.y.toFixed(1)}`)
        if (sel && s.x > 0 && s.y > 0 && s.x < w && s.y < h) {
          const [, , sol, date] = track[k]
          const tip = sol != null ? `sol ${sol}${date ? ` · ${date}` : ''}` : (date ?? '')
          dots.push(`<circle cx="${s.x.toFixed(1)}" cy="${s.y.toFixed(1)}" r="3.5"><title>${tip}</title></circle>`)
          if (sol != null) dots.push(`<text x="${(s.x + 7).toFixed(1)}" y="${(s.y + 3.5).toFixed(1)}">${sol}</text>`)
        }
      })
      flush()
      parts.push(...dots)
    }
    const html = parts.join('')
    if (this.svg.innerHTML !== html) this.svg.innerHTML = html
  }

  // ───────── events ─────────

  private target(e: Event) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('.pin')
    const i = el?.dataset.id ? this.byId.get(el.dataset.id) : undefined
    return i === undefined ? undefined : { el: el!, p: this.places[i] }
  }

  private onClick = (e: MouseEvent) => {
    const t = this.target(e)
    if (t) this.handlers.onSelect(t.p)
  }

  private onOver = (e: PointerEvent) => {
    const t = this.target(e)
    if (!t) return
    this.hovered = t.p.id
    t.el.classList.add('hov')
    const r = t.el.getBoundingClientRect()
    this.handlers.onHover(t.p, { x: r.left, y: r.top })
  }

  private onOut = (e: PointerEvent) => {
    const t = this.target(e)
    if (!t || t.el.contains(e.relatedTarget as Node)) return
    this.hovered = null
    t.el.classList.remove('hov')
    this.handlers.onHover(null)
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault()
    this.widget.canvas.dispatchEvent(new WheelEvent('wheel', e))
  }
}
