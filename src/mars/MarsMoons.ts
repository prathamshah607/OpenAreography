import {
  Cartesian3,
  Color,
  Math as CesiumMath,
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
            material: Material.fromType('Image', { image: MAPS[m.name], repeat: { x: 1, y: 1 }, color: TINT }),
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

  get shown() {
    return this.show
  }

  /** The moon's body frame this frame (x toward Mars, z along its orbit pole, origin at its centre). */
  frameOf(name: MoonElements['name'], result: Matrix4) {
    const b = this.bodies.find((x) => x.m.name === name)
    return b ? Matrix4.clone(b.prim.modelMatrix, result) : undefined
  }

  /** Longest radius, m. */
  radiusOf(name: MoonElements['name']) {
    return MOONS.find((m) => m.name === name)!.radii[0]
  }

  /** Unit vector toward the Sun, Mars-fixed. */
  sunDirection() {
    return this.sky().toSun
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
      // Behind Mars? Tested here, not left to the depth buffer: with the 1 cm
      // near plane the rover views need, a dot thousands of km off cannot be
      // depth-sorted against the ground reliably, and showed through the planet.
      const hidden = behindMars(cam, pos)
      point.show = prim.show = !hidden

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
 * Surface maps (public/moons, from scripts/moon_textures.py): greyscale,
 * longitude 0 (the point facing Mars) at the left edge, east to the right,
 * north up, which is how EllipsoidGeometry lays out texture coordinates. The
 * body frame puts longitude 0 toward Mars and the pole along the orbit
 * normal, so the maps land in the IAU positions (Stickney at ~49°W).
 */
const MAPS: Record<MoonElements['name'], string> = {
  Phobos: `${import.meta.env.BASE_URL}moons/phobos.jpg`,
  Deimos: `${import.meta.env.BASE_URL}moons/deimos.jpg`,
}
/** Both moons are dark, faintly reddish grey; one tint turns the greyscale maps that colour. */
const TINT = Color.fromCssColorString('#a8968a')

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
const closest = new Cartesian3()

/**
 * Whether the line of sight from the camera to a point crosses Mars. Mars is
 * taken as a sphere just under the camera's own level (or the polar radius,
 * if lower), so from the surface anything below the local horizon is hidden
 * too, even standing in a crater below datum. Hills and crater rims are
 * left to the depth test, which is fine at those distances.
 */
function behindMars(cam: Cartesian3, target: Cartesian3) {
  const r = Math.min(Cartesian3.magnitude(cam) - 30, MARS_POLAR_RADIUS)
  const v = Cartesian3.subtract(target, cam, closest)
  // nearest point to Mars's centre along the segment camera → target
  const t = CesiumMath.clamp(-Cartesian3.dot(cam, v) / Cartesian3.dot(v, v), 0, 1)
  Cartesian3.add(cam, Cartesian3.multiplyByScalar(v, t, closest), closest)
  return Cartesian3.magnitude(closest) < r
}
const dotPos = new Cartesian3()
/** mean radius; the shadow is near enough a cylinder at the moons' distances */
const MARS_RADIUS = 3_389_500
const MARS_POLAR_RADIUS = 3_376_200
