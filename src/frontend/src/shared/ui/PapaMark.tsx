interface PapaMarkProps {
  size?: number
  className?: string
  title?: string
}

/**
 * Geometric Compass-Spark "P" Monogram in an Atelier Emerald squircle.
 * Zero external image requests (~1.2 KB inline SVG).
 */
export function PapaMark({ size = 32, className, title }: PapaMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      <rect width="64" height="64" rx="16" fill="#0E6B52" />
      <rect
        x="1.5"
        y="1.5"
        width="61"
        height="61"
        rx="14.5"
        stroke="#F7F5F0"
        strokeOpacity="0.16"
        strokeWidth="1.5"
      />
      {/* Monogram "P" stem and crisp geometric bowl */}
      <path
        d="M21 48V18H34C40.0751 18 45 22.4772 45 28C45 33.5228 40.0751 38 34 38H21"
        stroke="#F7F5F0"
        strokeWidth="5.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Compass-Spark four-point star */}
      <path
        d="M44 12L45.85 16.15L50 18L45.85 19.85L44 24L42.15 19.85L38 18L42.15 16.15L44 12Z"
        fill="#F59E0B"
      />
      {/* Subtle anchor dot completing the compass rhythm */}
      <circle cx="34" cy="28" r="3" fill="#34D399" />
    </svg>
  )
}
