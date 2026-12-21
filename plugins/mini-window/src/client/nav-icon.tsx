/**
 * Settings nav glyph, drawn like the shell's own: a 24px outline in
 * `currentColor`, scaled to the size the nav row asks for.
 */
import type { ReactNode } from 'react'

export function NavIcon({ size }: { size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <rect x="12" y="12" width="7" height="5" rx="1" />
    </svg>
  )
}
