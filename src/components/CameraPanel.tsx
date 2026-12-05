import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { CameraState, CameraTarget, MarsScene } from '../mars/createMarsScene'
import { SPEED_EXP_MAX, SPEED_EXP_MIN, type ControlSettings } from '../mars/CameraControls'
import { useStored } from './hooks'
import { IconClose } from './Icons'

/** Mars mean radius, metres; turns metre steps into degrees of latitude/longitude. */
const R = 3_389_500
const D = 180 / Math.PI

const DIST_STEPS = [0.001, 0.01, 0.1, 1, 10, 100, 1000, 10_000, 100_000]
const ANGLE_STEPS = [0.0001, 0.001, 0.01, 0.1, 1, 5, 15, 45, 90]

type Field = 'lat' | 'lon' | 'agl' | 'heading' | 'pitch' | 'roll'

const FIELDS: { key: Field; label: string; unit: string; dp: number; kind: 'dist' | 'angle' }[] = [
  { key: 'lat', label: 'Lat', unit: '°', dp: 9, kind: 'dist' },
  { key: 'lon', label: 'Lon', unit: '°', dp: 9, kind: 'dist' },
  { key: 'agl', label: 'Alt', unit: 'm', dp: 4, kind: 'dist' },
  { key: 'heading', label: 'Head', unit: '°', dp: 5, kind: 'angle' },
  { key: 'pitch', label: 'Pitch', unit: '°', dp: 5, kind: 'angle' },
  { key: 'roll', label: 'Roll', unit: '°', dp: 5, kind: 'angle' },
]

const fmtDist = (m: number) => (m >= 1000 ? `${m / 1000} km` : m >= 1 ? `${m} m` : m >= 0.01 ? `${m * 100} cm` : `${m * 1000} mm`)
const fmtSpeed = (exp: number) => {
  const x = 2 ** exp
  return x >= 1 ? `×${x}` : x >= 1 / 1024 ? `×1/${2 ** -exp}` : `×${x.toExponential(1)}`
}

/** Exact camera control: type any value, or step it by as little as a millimetre / 0.0001°. */
export function CameraPanel({ scene, cam, onClose }: { scene: MarsScene; cam: CameraState | null; onClose: () => void }) {
  const [ctl, setCtl] = useState<ControlSettings>(() => scene.getControls())
  const [distStep, setDistStep] = useStored('mx.cam.distStep', 1)
  const [angleStep, setAngleStep] = useStored('mx.cam.angleStep', 0.1)

  useEffect(() => scene.onControls(setCtl), [scene])

  const valueOf = (f: Field) => {
    if (!cam) return undefined
    return f === 'agl' ? cam.agl : cam[f]
  }

  /** Step a field by n steps. Lat/lon steps are metres on the ground. */
  const step = (f: Field, n: number) => {
    const v = valueOf(f)
    if (v === undefined || !cam) return
    let t: CameraTarget
    if (f === 'lat') t = { lat: v + ((n * distStep) / R) * D }
    else if (f === 'lon') t = { lon: v + ((n * distStep) / (R * Math.max(Math.cos(cam.lat / D), 1e-6))) * D }
    else if (f === 'agl') t = { agl: v + n * distStep }
    else t = { [f]: v + n * angleStep }
    scene.setCamera(t)
  }

  return (
    <div className="panel cam-panel">
      <header>
        <span>Camera</span>
        <button className="icon-btn" onClick={onClose} title="Close (P)">
          <IconClose size={14} />
        </button>
      </header>

      <div className="cam-row">
        <span className="dim">Flight</span>
        <div className="seg">
          <button className={ctl.mode === 'terrain' ? 'on' : ''} onClick={() => scene.setControls({ mode: 'terrain' })} title="Level flight that follows the ground (G)">
            Terrain
          </button>
          <button className={ctl.mode === 'free' ? 'on' : ''} onClick={() => scene.setControls({ mode: 'free' })} title="6-DOF: move along the view axes, no horizon lock (G)">
            Free 6-DOF
          </button>
        </div>
      </div>

      <div className="cam-row">
        <span className="dim">Speed</span>
        <input
          type="range"
          min={SPEED_EXP_MIN}
          max={SPEED_EXP_MAX}
          step={1}
          value={ctl.speedExp}
          style={{ '--p': `${((ctl.speedExp - SPEED_EXP_MIN) / (SPEED_EXP_MAX - SPEED_EXP_MIN)) * 100}%` } as React.CSSProperties}
          onChange={(e) => scene.setControls({ speedExp: +e.target.value })}
          title="[ slower · ] faster · \\ reset"
        />
        <button className="mono speed" onClick={() => scene.setControls({ speedExp: 0 })} title="Reset to ×1 (\\)">
          {fmtSpeed(ctl.speedExp)}
        </button>
      </div>

      <div className="cam-row">
        <label>
          <input type="checkbox" checked={ctl.inertia} onChange={(e) => scene.setControls({ inertia: e.target.checked })} /> Mouse inertia
        </label>
        <button className={`cam-toggle ${ctl.mouseLook ? 'on' : ''}`} onClick={() => scene.setControls({ mouseLook: !ctl.mouseLook })} title="Pointer-lock mouse look (F); Esc to leave">
          Mouse look
        </button>
      </div>

      <div className="cam-fields">
        {FIELDS.map((f) => (
          <NumField key={f.key} label={f.label} unit={f.unit} dp={f.dp} value={valueOf(f.key)} onSet={(v) => scene.setCamera({ [f.key]: v })} onStep={(n) => step(f.key, n)} />
        ))}
      </div>

      <div className="cam-row">
        <span className="dim">Step</span>
        <select value={distStep} onChange={(e) => setDistStep(+e.target.value)} title="Step for lat, lon (metres on the ground) and altitude">
          {DIST_STEPS.map((s) => (
            <option key={s} value={s}>
              {fmtDist(s)}
            </option>
          ))}
        </select>
        <select value={angleStep} onChange={(e) => setAngleStep(+e.target.value)} title="Step for heading, pitch, roll">
          {ANGLE_STEPS.map((s) => (
            <option key={s} value={s}>
              {s}°
            </option>
          ))}
        </select>
      </div>

      <details className="cam-help">
        <summary>Keys</summary>
        <dl>
          <dt>W A S D</dt><dd>move · Q/E down/up</dd>
          <dt>← → ↑ ↓</dt><dd>turn · tilt</dd>
          <dt>Z / C</dt><dd>roll · R levels</dd>
          <dt>[ ] \</dt><dd>slower · faster · reset</dd>
          <dt>Shift</dt><dd>×4</dd>
          <dt>G</dt><dd>terrain ↔ free 6-DOF</dd>
          <dt>F</dt><dd>mouse look</dd>
          <dt>Fields</dt><dd>↑/↓ step · Shift ×10 · Alt ×0.1 · Enter sets</dd>
        </dl>
      </details>
    </div>
  )
}

const mult = (e: { shiftKey: boolean; altKey: boolean }) => (e.shiftKey ? 10 : e.altKey ? 0.1 : 1)

function NumField({
  label,
  unit,
  dp,
  value,
  onSet,
  onStep,
}: {
  label: string
  unit: string
  dp: number
  value: number | undefined
  onSet: (v: number) => void
  onStep: (n: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const ref = useRef<HTMLInputElement>(null)
  const shown = draft ?? (value === undefined ? '' : value.toFixed(dp))

  const commit = () => {
    if (draft === null) return
    const v = Number(draft.replace(/[−–]/g, '-').replace(/[^\d.eE+-]/g, ''))
    if (draft.trim() !== '' && Number.isFinite(v)) onSet(v)
    setDraft(null)
  }

  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      commit()
      ref.current?.blur()
    } else if (e.key === 'Escape') {
      setDraft(null)
      ref.current?.blur()
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      setDraft(null)
      onStep((e.key === 'ArrowUp' ? 1 : -1) * mult(e))
    }
  }

  return (
    <div className="num-field">
      <span className="dim">{label}</span>
      <button onClick={(e) => onStep(-mult(e))} title="Step down (Shift ×10, Alt ×0.1)">
        −
      </button>
      <input
        ref={ref}
        className="mono"
        value={shown}
        disabled={value === undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={onKey}
        spellCheck={false}
      />
      <button onClick={(e) => onStep(mult(e))} title="Step up (Shift ×10, Alt ×0.1)">
        +
      </button>
      <span className="dim unit">{unit}</span>
    </div>
  )
}
