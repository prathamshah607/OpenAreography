import { useStored } from './hooks'
import { IconChevron, IconClose } from './Icons'

/** One line of camera basics under the Discover strip; folds down to a small chip. */
export function ControlsHint() {
  const [open, setOpen] = useStored('mx.hint', true)

  if (!open) {
    return (
      <button className="controls-hint min" onClick={() => setOpen(true)} title="Show camera controls">
        <IconChevron size={11} dir="up" /> Controls
      </button>
    )
  }
  return (
    <div className="controls-hint">
      <span className="items">
        <span>
          <b>Drag</b> pan
        </span>
        <span>
          <b>Right / Ctrl-drag</b> orbit
        </span>
        <span>
          <b>Shift-drag</b> look
        </span>
        <span>
          <b>Scroll</b> zoom
        </span>
        <span>
          <kbd>W</kbd>
          <kbd>A</kbd>
          <kbd>S</kbd>
          <kbd>D</kbd> fly · <kbd>Q</kbd>
          <kbd>E</kbd> down/up
        </span>
        <span>
          <kbd>[</kbd>
          <kbd>]</kbd> speed
        </span>
        <span>
          <kbd>P</kbd> camera panel
        </span>
      </span>
      <button onClick={() => setOpen(false)} title="Hide">
        <IconClose size={12} />
      </button>
    </div>
  )
}
