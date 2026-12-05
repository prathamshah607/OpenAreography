import {
  Cartesian3,
  Color,
  DistanceDisplayCondition,
  EllipsoidGeometry,
  GeometryInstance,
  JulianDate,
  Matrix3,
  Matrix4,
  VertexFormat,
} from '@cesium/core'
import { Material, MaterialAppearance, PointPrimitiveCollection, Primitive, type CesiumWidget, type PointPrimitive } from '@cesium/engine'
import { icrfToMarsFixed } from './marsFrames'
import { MOONS, moonState, type MoonElements } from './marsMoonsOrbit'

/**
 * Phobos and Deimos in the scene. Each is a triaxial body of its true size,
 * tidally locked (long axis toward Mars), lit by the scene light like the
 * terrain. Far away they are under a pixel (from the ground Deimos is 0.03°
 * across, a bright star), so a point marks them past that, dimmed by phase.
 */
export class MarsMoons {
  private readonly widget: CesiumWidget
  private readonly bodies: { m: MoonElements; prim: Primitive; point: PointPrimitive }[] = []
  private readonly points: PointPrimitiveCollection
  private readonly off: () => void
  private show = true
  private readonly sky: () => { toSun: Cartesian3; dark: boolean }

  /** sky: the Sun's direction (Mars-fixed unit vector) and whether the sky at the camera is dark */
  constructor(widget: CesiumWidget, sky: () => { toSun: Cartesian3; dark: boolean }) {
    this.widget = widget
    this.sky = sky
    const { scene } = widget
    this.points = scene.primitives.add(new PointPrimitiveCollection())
    for (const m of MOONS) {
      const prim = scene.primitives.add(
        new Primitive({
          geometryInstances: new GeometryInstance({
            geometry: new EllipsoidGeometry({
              radii: new Cartesian3(...m.radii),
              vertexFormat: VertexFormat.POSITION_NORMAL_AND_ST,
              stackPartitions: 48,
              slicePartitions: 48,
            }),
          }),
          appearance: new MaterialAppearance({
            material: Material.fromType('Image', { image: regolith(m.name), repeat: { x: 1, y: 1 } }),
            closed: true,
            fragmentShaderSource: AIRLESS_FS,
          }),
          asynchronous: false,
          modelMatrix: Matrix4.clone(Matrix4.IDENTITY),
        }),
      ) as Primitive
      // A dot once the body is under ~3 px: distance where its width spans 3 px at a 60° view.
      const dotFrom = (2 * m.radii[1]) / 3 / (2 * Math.tan(Math.PI / 6) / 900)
      const point = this.points.add({
        pixelSize: m.name === 'Phobos' ? 3 : 2.2,
        color: Color.WHITE,
        distanceDisplayCondition: new DistanceDisplayCondition(dotFrom, Number.MAX_VALUE),
      })
      this.bodies.push({ m, prim, point })
    }
    this.off = scene.preUpdate.addEventListener((_s, time) => this.update(time))
  }

  setShow(on: boolean) {
    this.show = on
    for (const b of this.bodies) {
      b.prim.show = on
      b.point.show = on
    }
    this.widget.scene.requestRender()
  }

  private update(time: JulianDate) {
    if (!this.show) return
    const d = time.dayNumber - 2451545 + (time.secondsOfDay + 32.184) / 86400
    icrfToMarsFixed(time, toFixed)
    const cam = this.widget.camera.positionWC
    const { toSun, dark } = this.sky()

    for (const { m, prim, point } of this.bodies) {
      const s = moonState(m, d)
      Matrix3.multiplyByVector(toFixed, Cartesian3.fromArray(s.pos, 0, pos), pos)
      Matrix3.multiplyByVector(toFixed, Cartesian3.fromArray(s.normal, 0, nrm), nrm)

      // Tidally locked: long axis toward Mars, short axis along the orbit pole.
      const x = Cartesian3.normalize(Cartesian3.negate(pos, ax), ax)
      const z = Cartesian3.normalize(nrm, az)
      const y = Cartesian3.normalize(Cartesian3.cross(z, x, ay), ay)
      Cartesian3.cross(x, y, z)
      Matrix3.setColumn(rot, 0, x, rot)
      Matrix3.setColumn(rot, 1, y, rot)
      Matrix3.setColumn(rot, 2, z, rot)
      prim.modelMatrix = Matrix4.fromRotationTranslation(rot, pos, prim.modelMatrix)

      // Phase as seen from the camera: lit fraction of the disc. In Mars's
      // shadow (Phobos is, on most passes near local midnight) it all but vanishes.
      const toCam = Cartesian3.normalize(Cartesian3.subtract(cam, pos, tmp), tmp)
      const lit = (1 + Cartesian3.dot(toCam, toSun)) / 2
      const along = Cartesian3.dot(pos, toSun)
      const offAxis = Cartesian3.magnitude(Cartesian3.subtract(pos, Cartesian3.multiplyByScalar(toSun, along, tmp2), tmp2))
      const eclipsed = along < 0 && offAxis < MARS_RADIUS
      const alpha = eclipsed ? 0.06 : Math.min(1, 0.15 + 0.85 * lit) * (dark ? 1 : 0.35)
      // on the near face, so the body itself does not hide the dot
      point.position = Cartesian3.add(pos, Cartesian3.multiplyByScalar(toCam, m.radii[0] * 1.5, tmp), dotPos)
      point.color = Color.fromBytes(236, 226, 212, Math.round(alpha * 255), point.color)
    }
  }

  destroy() {
    this.off()
    const { scene } = this.widget
    if (scene.isDestroyed()) return
    for (const b of this.bodies) scene.primitives.remove(b.prim)
    scene.primitives.remove(this.points)
  }
}

/**
 * Lit only by the Sun, as an airless body is: Lambert, a black night side,
 * a hard terminator. (Cesium's default adds a headlight from the eye, which
 * would flatten the phases.)
 */
const AIRLESS_FS = `
in vec3 v_positionEC;
in vec3 v_normalEC;
in vec2 v_st;
void main() {
  vec3 normalEC = normalize(v_normalEC);
  czm_materialInput materialInput;
  materialInput.normalEC = normalEC;
  materialInput.positionToEyeEC = -v_positionEC;
  materialInput.st = v_st;
  czm_material material = czm_getMaterial(materialInput);
  float lambert = max(dot(normalEC, czm_lightDirectionEC), 0.0);
  out_FragColor = vec4(material.diffuse * (1.25 * lambert + 0.015), 1.0);
}
`

const toFixed = new Matrix3()
const rot = new Matrix3()
const pos = new Cartesian3()
const nrm = new Cartesian3()
const ax = new Cartesian3()
const ay = new Cartesian3()
const az = new Cartesian3()
const tmp = new Cartesian3()
const tmp2 = new Cartesian3()
const dotPos = new Cartesian3()
/** mean radius; the shadow is near enough a cylinder at the moons' distances */
const MARS_RADIUS = 3_389_500

/**
 * A stand-in surface: dark carbonaceous grey-brown (albedo ~0.07, among the
 * darkest bodies in the Solar System), pocked with craters; Phobos gets its
 * 9 km Stickney crater. Not a map of the real surface.
 */
function regolith(name: string) {
  const w = 512,
    h = 256
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!
  g.fillStyle = '#6b6058'
  g.fillRect(0, 0, w, h)
  let seed = name === 'Phobos' ? 7 : 13
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  // soft mottling, then craters: many small, few large, low contrast
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(${rnd() < 0.5 ? '40,34,30' : '140,128,116'},${0.04 + rnd() * 0.05})`
    g.beginPath()
    g.arc(rnd() * w, h * 0.18 + rnd() * h * 0.64, 2 + rnd() * 14, 0, Math.PI * 2)
    g.fill()
  }
  const crater = (x: number, y: number, r: number) => {
    const grd = g.createRadialGradient(x - r * 0.2, y - r * 0.2, 0, x, y, r)
    grd.addColorStop(0, 'rgba(45,38,33,0.32)')
    grd.addColorStop(0.7, 'rgba(60,52,46,0.18)')
    grd.addColorStop(0.9, 'rgba(150,138,126,0.25)')
    grd.addColorStop(1, 'rgba(150,138,126,0)')
    g.fillStyle = grd
    g.beginPath()
    g.arc(x, y, r, 0, Math.PI * 2)
    g.fill()
  }
  for (let i = 0; i < (name === 'Phobos' ? 420 : 160); i++) {
    const r = 1.5 + Math.pow(rnd(), 5) * (name === 'Phobos' ? 16 : 8)
    crater(rnd() * w, h * 0.2 + rnd() * h * 0.6, r) // clear of the poles, where the texture pinches
  }
  if (name === 'Phobos') crater(w * 0.36, h * 0.5, 30) // a Stickney-sized crater (9 km); not placed to match the real one
  return c.toDataURL()
}
