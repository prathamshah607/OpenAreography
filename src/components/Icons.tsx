// 16 px line icons, 1.6 stroke, currentColor. One place so they stay consistent.

type P = { size?: number; className?: string }

function Svg({ size = 16, className, children }: P & { children: React.ReactNode }) {
  return (
    <svg
      className={`ico ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  )
}

export const IconSearch = (p: P) => (
  <Svg {...p}>
    <circle cx="7" cy="7" r="4.6" />
    <path d="m13.5 13.5-3.2-3.2" />
  </Svg>
)
export const IconClose = (p: P) => (
  <Svg {...p}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Svg>
)
export const IconChevron = (p: P & { dir?: 'left' | 'right' | 'up' | 'down' }) => {
  const r = { right: 0, down: 90, left: 180, up: 270 }[p.dir ?? 'right']
  return (
    <Svg {...p}>
      <path d="m6 3.5 4.5 4.5L6 12.5" transform={`rotate(${r} 8 8)`} />
    </Svg>
  )
}
export const IconExternal = (p: P) => (
  <Svg {...p}>
    <path d="M9.5 3H13v3.5M13 3 7.5 8.5M11.5 9.5V13H3V4.5h3.5" />
  </Svg>
)
export const IconLink = (p: P) => (
  <Svg {...p}>
    <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.8.8M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.8-.8" />
  </Svg>
)
export const IconCheck = (p: P) => (
  <Svg {...p}>
    <path d="m3.5 8.5 3 3 6-7" />
  </Svg>
)
export const IconFly = (p: P) => (
  <Svg {...p}>
    <path d="M8 1.8v2.4M8 11.8v2.4M1.8 8h2.4M11.8 8h2.4" />
    <circle cx="8" cy="8" r="3.6" />
    <circle cx="8" cy="8" r=".6" fill="currentColor" />
  </Svg>
)
export const IconPlus = (p: P) => (
  <Svg {...p}>
    <path d="M8 3v10M3 8h10" />
  </Svg>
)
export const IconMinus = (p: P) => (
  <Svg {...p}>
    <path d="M3 8h10" />
  </Svg>
)
export const IconGlobe = (p: P) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="5.8" />
    <path d="M2.2 8h11.6M8 2.2c1.6 1.7 2.4 3.6 2.4 5.8S9.6 12.1 8 13.8C6.4 12.1 5.6 10.2 5.6 8S6.4 3.9 8 2.2Z" />
  </Svg>
)
export const IconSliders = (p: P) => (
  <Svg {...p}>
    <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
    <circle cx="10" cy="4.5" r="1.5" />
    <circle cx="6" cy="11.5" r="1.5" />
  </Svg>
)
export const IconPlay = (p: P) => (
  <Svg {...p}>
    <path d="M5 3.5v9l7-4.5z" fill="currentColor" stroke="none" />
  </Svg>
)
export const IconPause = (p: P) => (
  <Svg {...p}>
    <path d="M5.5 3.5v9M10.5 3.5v9" strokeWidth="2.2" />
  </Svg>
)
export const IconExpand = (p: P) => (
  <Svg {...p}>
    <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />
  </Svg>
)
export const IconCollapse = (p: P) => (
  <Svg {...p}>
    <path d="M13 7H9V3M3 9h4v4M9 7l4.5-4.5M7 9l-4.5 4.5" />
  </Svg>
)
export const IconPanel = (p: P) => (
  <Svg {...p}>
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="M6 2.5v11" />
  </Svg>
)
export const IconImage = (p: P) => (
  <Svg {...p}>
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <circle cx="6" cy="6.5" r="1.2" />
    <path d="m2.5 12 3.8-3.8 2.7 2.6 1.6-1.6 3 3" />
  </Svg>
)
export const IconLayers = (p: P) => (
  <Svg {...p}>
    <path d="m8 2 6 3.2-6 3.2-6-3.2z" />
    <path d="m2 8.2 6 3.2 6-3.2M2 11l6 3.2 6-3.2" />
  </Svg>
)
/** six wheels and a mast */
export const IconRover = (p: P) => (
  <Svg {...p}>
    <path d="M3 9.5h10M4.5 9.5V7.5h6v2M10.5 7.5V3.5M9.5 3.5h2" />
    <circle cx="3.5" cy="12" r="1.4" />
    <circle cx="8" cy="12" r="1.4" />
    <circle cx="12.5" cy="12" r="1.4" />
  </Svg>
)
export const IconBook = (p: P) => (
  <Svg {...p}>
    <path d="M3 2.8h6.2a2 2 0 0 1 2 2v8.4a1.6 1.6 0 0 0-1.6-1.6H3z" />
    <path d="M3 2.8v8.8M11.2 4.8h1.8v8.4H9.6" />
  </Svg>
)

export const IconSun = (p: P) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="2.8" />
    <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" />
  </Svg>
)
export const IconMoon = (p: P) => (
  <Svg {...p}>
    <path d="M13 9.6A5.4 5.4 0 0 1 6.4 3 5.4 5.4 0 1 0 13 9.6Z" />
  </Svg>
)
export const IconPin = (p: P) => (
  <Svg {...p}>
    <path d="M8 14.2s4.6-4 4.6-7.6a4.6 4.6 0 0 0-9.2 0c0 3.6 4.6 7.6 4.6 7.6Z" />
    <circle cx="8" cy="6.5" r="1.6" />
  </Svg>
)
export const IconGear = (p: P) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="2.1" />
    <path d="M8 1.6v1.7M8 12.7v1.7M1.6 8h1.7M12.7 8h1.7M3.5 3.5l1.2 1.2M11.3 11.3l1.2 1.2M3.5 12.5l1.2-1.2M11.3 4.7l1.2-1.2" />
  </Svg>
)
