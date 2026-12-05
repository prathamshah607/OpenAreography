import { CTX, DEM_TILES, type TileSource } from './sources'

/**
 * The per-tile fusion itself (see FusedImageryProvider for the method). Kept
 * free of DOM globals so it runs the same in a worker (fuse.worker.ts) and,
 * as a fallback, on the main thread. Each realm gets its own WebGL2 context.
 */

export const T = CTX.tileSize // output tile edge, px (512)
const MARS_RADIUS = 3396190 // m, the Mars 2000 sphere the tiles are on

/** A rectangle of a source's pixel grid that covers one output tile plus a resampling margin. */
export interface Win {
  src: TileSource
  level: number
  /** top-left of the window in the source's global pixel grid */
  x0: number
  y0: number
  w: number
  h: number
  /** where the output tile's top-left corner falls inside the window, window px */
  ox: number
  oy: number
  /** source px per output px (≤ 1: never minify) */
  f: number
}

/** Source tiles placed in a window. key: the tile's URL, which names it in the workers' caches. */
export type Placed = { img: ImageBitmap; dx: number; dy: number; key: string }[]

// ───────── contrast gain (CPU, on the small 232 m window) ─────────

/** Octave low-pass σ (px at 232 m) and the neighbourhood σ the energies are averaged over (~4 km). */
const BAND_SIGMA = 2
const STATS_SIGMA = 16
/** Three box passes approximate a Gaussian. Their total reach is the margin the windows need. */
const boxRadius = (sigma: number) => Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2)
export const STATS_MARGIN = 3 * (boxRadius(BAND_SIGMA) + boxRadius(STATS_SIGMA))

/** In-place separable box blur, zero outside the window: running sums, O(n) per pass. */
function box(a: Float32Array, w: number, h: number, r: number, tmp: Float32Array) {
  for (let y = 0; y < h; y++) {
    const o = y * w
    let acc = 0
    for (let x = 0; x < Math.min(r, w); x++) acc += a[o + x]
    for (let x = 0; x < w; x++) {
      if (x + r < w) acc += a[o + x + r]
      tmp[o + x] = acc
      if (x - r >= 0) acc -= a[o + x - r]
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let y = 0; y < Math.min(r, h); y++) acc += tmp[y * w + x]
    for (let y = 0; y < h; y++) {
      if (y + r < h) acc += tmp[(y + r) * w + x]
      a[y * w + x] = acc
      if (y - r >= 0) acc -= tmp[(y - r) * w + x]
    }
  }
}

function gauss(a: Float32Array, w: number, h: number, sigma: number, tmp: Float32Array) {
  const r = boxRadius(sigma)
  for (let i = 0; i < 3; i++) box(a, w, h, r, tmp)
}

/**
 * Normalised convolution: blur(x·m) / blur(m), so no-data doesn't drag values
 * down. Box-sum scale factors cancel in the ratio.
 */
function normBlur(x: Float32Array, m: Float32Array, w: number, h: number, sigma: number, tmp: Float32Array) {
  const xm = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) xm[i] = x[i] * m[i]
  const mm = m.slice()
  gauss(xm, w, h, sigma, tmp)
  gauss(mm, w, h, sigma, tmp)
  for (let i = 0; i < x.length; i++) xm[i] = mm[i] > 1e-6 ? xm[i] / mm[i] : 0
  return { v: xm, weight: mm }
}

/**
 * g = sqrt(E[b_V²] / E[b_P̃²]) on the 232 m window. V is the part of Viking
 * that matches CTX's 500–800 nm band: mostly Viking's red filter, some of its
 * green, none of its violet.
 */
function contrastGain(viking: ImageData, ctxLow: ImageData): Float32Array {
  const { width: w, height: h } = viking
  const n = w * h
  const V = new Float32Array(n)
  const Q = new Float32Array(n)
  const M = new Float32Array(n)
  const cv = viking.data
  const cq = ctxLow.data
  for (let i = 0, k = 0; i < n; i++, k += 4) {
    V[i] = 0.65 * cv[k] + 0.35 * cv[k + 1]
    Q[i] = cq[k]
    M[i] = cv[k + 3] > 0 && cq[k + 3] > 0 && Q[i] > 0 && V[i] > 0 ? 1 : 0
  }
  const tmp = new Float32Array(n)
  const band = (X: Float32Array) => {
    const lo = normBlur(X, M, w, h, BAND_SIGMA, tmp).v
    const e = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const b = M[i] && lo[i] > 1 ? (X[i] - lo[i]) / lo[i] : 0
      e[i] = b * b
    }
    return normBlur(e, M, w, h, STATS_SIGMA, tmp)
  }
  const eV = band(V)
  const eQ = band(Q)
  const g = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    // not enough valid data nearby, or a featureless CTX patch: plain SFIM
    const ok = eQ.weight[i] > 1e-3 && eQ.v[i] > 1e-7
    g[i] = ok ? Math.min(6, Math.max(0.25, Math.sqrt(eV.v[i] / eQ.v[i]))) : 1
  }
  return g
}

// ───────── GPU ─────────

const VS = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const FS = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uP;   // CTX at output resolution, 1:1
uniform sampler2D uC;   // Viking window (MOLA heights in mode 3)
uniform sampler2D uL;   // CTX-at-232 m window
uniform sampler2D uG;   // contrast gain g on the same grid as uL (R32F)
uniform vec3 uCMap;     // (ox, oy, f): output px -> window px
uniform vec3 uLMap;
uniform bool uHasP;
uniform bool uHasL;
uniform int uMode;      // 0 fused, 1 Viking, 2 CTX, 3 elevation
uniform vec2 uHeight;   // mode 3: metres at DN 0 and DN 255
uniform vec3 uGeo;      // mode 3: (north edge lat, lat per output px, metres per output px N-S), radians
out vec4 outColor;

// Pure black is CTX's (and Viking's) no-data; transparent is "no tile here".
float valid(vec4 v) {
  return (v.a > 0.5 && max(v.r, max(v.g, v.b)) > 0.5 / 255.0) ? 1.0 : 0.0;
}

vec4 bspline(float a) {
  float a2 = a * a, a3 = a2 * a;
  float b = 1.0 - a;
  return vec4(b * b * b, 3.0 * a3 - 6.0 * a2 + 4.0, -3.0 * a3 + 3.0 * a2 + 3.0 * a + 1.0, a3) / 6.0;
}

// Resample a window at output pixel q (top-down px, centres at k + 0.5).
// Magnifying: cubic B-spline, normalised over valid texels. 1:1: the texel.
// .a = share of the kernel that hit valid data.
vec4 resample(sampler2D t, vec3 m, vec2 q) {
  vec2 s = m.xy + q * m.z;
  ivec2 size = textureSize(t, 0);
  if (m.z >= 1.0) {
    vec4 v = texelFetch(t, clamp(ivec2(floor(s)), ivec2(0), size - 1), 0);
    return vec4(v.rgb, valid(v));
  }
  vec2 g = s - 0.5;
  vec2 b = floor(g);
  vec2 a = g - b;
  vec4 wx = bspline(a.x), wy = bspline(a.y);
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      ivec2 k = ivec2(b) + ivec2(i - 1, j - 1);
      if (any(lessThan(k, ivec2(0))) || any(greaterThanEqual(k, size))) continue;
      vec4 v = texelFetch(t, k, 0);
      float w = wx[i] * wy[j] * valid(v);
      sum += w * v.rgb;
      wsum += w;
    }
  }
  return vec4(wsum > 1e-4 ? sum / wsum : vec3(0.0), wsum);
}

// g varies over kilometres: bilinear is plenty (R32F isn't filterable everywhere, so by hand)
float gainAt(vec2 q) {
  vec2 s = uLMap.xy + q * uLMap.z - 0.5;
  vec2 b = floor(s);
  vec2 a = s - b;
  ivec2 hi = textureSize(uG, 0) - 1;
  ivec2 i = ivec2(b);
  float g00 = texelFetch(uG, clamp(i, ivec2(0), hi), 0).r;
  float g10 = texelFetch(uG, clamp(i + ivec2(1, 0), ivec2(0), hi), 0).r;
  float g01 = texelFetch(uG, clamp(i + ivec2(0, 1), ivec2(0), hi), 0).r;
  float g11 = texelFetch(uG, clamp(i + ivec2(1, 1), ivec2(0), hi), 0).r;
  return mix(mix(g00, g10, a.x), mix(g01, g11, a.x), a.y);
}

// Hypsometric tint, metres -> colour: the usual MOLA ramp, purple deeps to white Tharsis peaks.
vec3 hypso(float h) {
  float hs[9] = float[](-8000.0, -5000.0, -3000.0, -1000.0, 1000.0, 3000.0, 6000.0, 10000.0, 18000.0);
  vec3 cs[9] = vec3[](
    vec3(0.20, 0.06, 0.38), vec3(0.12, 0.26, 0.68), vec3(0.14, 0.58, 0.80),
    vec3(0.24, 0.70, 0.38), vec3(0.86, 0.84, 0.36), vec3(0.91, 0.55, 0.20),
    vec3(0.76, 0.26, 0.15), vec3(0.56, 0.36, 0.26), vec3(0.97, 0.97, 0.97));
  if (h <= hs[0]) return cs[0];
  for (int i = 1; i < 9; i++)
    if (h < hs[i]) return mix(cs[i - 1], cs[i], (h - hs[i - 1]) / (hs[i] - hs[i - 1]));
  return cs[8];
}

float heightAt(vec2 q) {
  return mix(uHeight.x, uHeight.y, resample(uC, uCMap, q).r);
}

// Hillshade from the smoothed DEM: light from the north-west, 45° up, flat ground = 1.
float hillshade(vec2 q) {
  // 1.5 DEM texels: the tiles are 8-bit (~115 m a step), and a shorter baseline shades the steps as terraces
  float d = max(1.0, 1.5 / uCMap.z);
  float lat = uGeo.x - q.y * uGeo.y;
  float my = uGeo.z;
  float mx = my * max(cos(lat), 0.05);
  float dzE = (heightAt(q + vec2(d, 0.0)) - heightAt(q - vec2(d, 0.0))) / (2.0 * d * mx);
  float dzN = (heightAt(q - vec2(0.0, d)) - heightAt(q + vec2(0.0, d))) / (2.0 * d * my);
  // Mars is mostly gentle: exaggerate more as pixels grow, so the globe view still shows relief.
  float z = clamp(my / 400.0, 2.0, 20.0);
  vec3 n = normalize(vec3(-z * dzE, -z * dzN, 1.0));
  vec3 L = normalize(vec3(-1.0, 1.0, 1.4142));
  return dot(n, L) / L.z;
}

void main() {
  // Bottom-up on purpose. Cesium creates imagery textures with flipY, which
  // browsers ignore for ImageBitmaps, so it expects bitmaps decoded upside
  // down (Resource uses imageOrientation: 'flipY'). Canvas row 0 here is
  // gl_FragCoord.y ≈ 0, so making that the tile's top (north) edge gives
  // exactly that.
  vec2 q = gl_FragCoord.xy;
  vec4 C = resample(uC, uCMap, q);
  vec4 Pv = uHasP ? texelFetch(uP, ivec2(q), 0) : vec4(0.0);
  float pOk = uHasP ? valid(Pv) : 0.0;
  float P = Pv.r;

  vec3 col;
  if (C.a < 1e-3) {
    col = vec3(pOk * P); // no Viking here (shouldn't happen): grey or nothing
  } else if (uMode == 1) {
    col = C.rgb;
  } else if (uMode == 3) {
    vec3 tint = hypso(mix(uHeight.x, uHeight.y, C.r));
    float k = clamp(mix(1.0, hillshade(q), 0.75), 0.2, 1.6);
    if (uHasL && pOk > 0.0) {
      // CTX texture finer than MOLA, as a plain ratio (no Viking here to measure a gain against)
      vec4 L = resample(uL, uLMap, q);
      float trust = smoothstep(0.5, 0.9, L.a) * smoothstep(2.0 / 255.0, 6.0 / 255.0, L.r);
      k *= mix(1.0, clamp(P / max(L.r, 1.0 / 255.0), 0.5, 2.0), trust);
    }
    col = tint * k;
  } else if (uMode == 2) {
    col = pOk > 0.0 ? vec3(P) : vec3(dot(C.rgb, vec3(0.2126, 0.7152, 0.0722)));
  } else {
    float k = 1.0;
    if (uHasL && pOk > 0.0) {
      vec4 L = resample(uL, uLMap, q);
      // trust the ratio only where P̃ is mostly real data and not near black
      float trust = smoothstep(0.5, 0.9, L.a) * smoothstep(2.0 / 255.0, 6.0 / 255.0, L.r);
      float detail = P / max(L.r, 1.0 / 255.0) - 1.0;
      k = mix(1.0, clamp(1.0 + gainAt(q) * detail, 0.125, 8.0), trust);
    }
    col = C.rgb * k;
  }
  outColor = vec4(col, 1.0);
}`

interface GL {
  gl: WebGL2RenderingContext
  canvas: OffscreenCanvas
  tex: { P: WebGLTexture; C: WebGLTexture; L: WebGLTexture; G: WebGLTexture }
  u: Record<string, WebGLUniformLocation | null>
}

let state: GL | undefined
let scratch: OffscreenCanvas | undefined
let scratchCtx: OffscreenCanvasRenderingContext2D | undefined

export function setup(): GL {
  if (state && !state.gl.isContextLost()) return state
  const canvas = new OffscreenCanvas(T, T)
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
  })
  if (!gl) throw new Error('FusedImageryProvider: WebGL2 unavailable')

  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
    return s
  }
  const prog = gl.createProgram()
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS))
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS))
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link')
  gl.useProgram(prog)
  gl.bindVertexArray(gl.createVertexArray())
  gl.viewport(0, 0, T, T)

  // raw DNs in, untouched
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)

  const texture = (unit: number) => {
    const t = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t)
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST)
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    return t
  }
  const tex = { P: texture(0), C: texture(1), L: texture(2), G: texture(3) }
  const u: GL['u'] = {}
  for (const n of ['uP', 'uC', 'uL', 'uG', 'uCMap', 'uLMap', 'uHasP', 'uHasL', 'uMode', 'uHeight', 'uGeo'])
    u[n] = gl.getUniformLocation(prog, n)
  gl.uniform1i(u.uP, 0)
  gl.uniform1i(u.uC, 1)
  gl.uniform1i(u.uL, 2)
  gl.uniform1i(u.uG, 3)
  canvas.addEventListener('webglcontextlost', () => (state = undefined))
  return (state = { gl, canvas, tex, u })
}

/** Paint a window's tiles into a scratch canvas at native resolution; uncovered pixels stay transparent (= no data). */
function compose(win: Win, tiles: Placed) {
  if (!scratch || scratch.width !== win.w || scratch.height !== win.h) {
    scratch = new OffscreenCanvas(win.w, win.h)
    scratchCtx = scratch.getContext('2d', { willReadFrequently: true })!
  }
  const c = scratchCtx!
  c.imageSmoothingEnabled = false
  c.clearRect(0, 0, win.w, win.h)
  for (const t of tiles) c.drawImage(t.img, t.dx, t.dy)
  return c.getImageData(0, 0, win.w, win.h)
}

let pCanvas: OffscreenCanvas | undefined
let pCtx: OffscreenCanvasRenderingContext2D | undefined

function pixelsOf(img: ImageBitmap) {
  if (!pCanvas || pCanvas.width !== img.width || pCanvas.height !== img.height) {
    pCanvas = new OffscreenCanvas(img.width, img.height)
    pCtx = pCanvas.getContext('2d', { willReadFrequently: true })!
  }
  pCtx!.clearRect(0, 0, img.width, img.height)
  pCtx!.drawImage(img, 0, 0)
  return pCtx!.getImageData(0, 0, img.width, img.height)
}

/**
 * Overwrite the 232 m cells the output tile covers with the mean of P's valid
 * pixels in each cell. Tile edges fall on cell edges: same origin, power-of-two scales.
 */
function degradeInto(low: ImageData, p: ImageData, win: Win) {
  const n = Math.round(1 / win.f) // P pixels per cell edge
  const cells = Math.round(T * win.f)
  const ld = low.data
  const pd = p.data
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      let sum = 0
      let cnt = 0
      for (let y = cy * n; y < (cy + 1) * n; y++) {
        for (let x = cx * n, k = (y * T + x) * 4; x < (cx + 1) * n; x++, k += 4) {
          const v = pd[k]
          if (v > 0 && pd[k + 3] > 0) {
            sum += v
            cnt++
          }
        }
      }
      if (cnt * 2 < n * n) continue // mostly no data: keep the overview's value
      const k = ((cy + Math.round(win.oy)) * low.width + cx + Math.round(win.ox)) * 4
      const v = sum / cnt
      ld[k] = ld[k + 1] = ld[k + 2] = v
      ld[k + 3] = 255
    }
  }
}

function upload(g: GL, unit: number, t: WebGLTexture, src: TexImageSource | ImageData) {
  const { gl } = g
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
}

/** Synchronous from here on: one shared GL context, one tile at a time. */
export function render(
  mode: number,
  p: ImageBitmap | null,
  cWin: Win,
  cTiles: Placed,
  low: { win: Win; tiles: Placed } | null,
): ImageBitmap {
  const g = setup()
  const { gl, u, tex } = g
  let pPx: ImageData | undefined
  if (p) {
    pPx = pixelsOf(p)
    upload(g, 0, tex.P, pPx)
    p.close()
  }
  const cPx = compose(cWin, cTiles)
  upload(g, 1, tex.C, cPx)
  if (low) {
    const lPx = compose(low.win, low.tiles)
    if (pPx) degradeInto(lPx, pPx, low.win)
    upload(g, 2, tex.L, lPx)
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, tex.G)
    // the gain compares Viking with CTX; elevation mode has no Viking and doesn't use it
    if (mode !== 3)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, lPx.width, lPx.height, 0, gl.RED, gl.FLOAT, contrastGain(cPx, lPx))
  }
  if (mode === 3) {
    const { min, max } = DEM_TILES.encoding
    gl.uniform2f(u.uHeight, min, max)
    // source rows count from the north pole; one row spans π / (2^level · tileSize) of latitude
    const dLatSrc = Math.PI / (2 ** cWin.level * cWin.src.tileSize)
    const dLat = dLatSrc * cWin.f
    gl.uniform3f(u.uGeo, Math.PI / 2 - (cWin.y0 + cWin.oy) * dLatSrc, dLat, dLat * MARS_RADIUS)
  }

  gl.uniform3f(u.uCMap, cWin.ox, cWin.oy, cWin.f)
  if (low) gl.uniform3f(u.uLMap, low.win.ox, low.win.oy, low.win.f)
  gl.uniform1i(u.uHasP, p ? 1 : 0)
  gl.uniform1i(u.uHasL, low ? 1 : 0)
  gl.uniform1i(u.uMode, mode)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  return g.canvas.transferToImageBitmap()
}
