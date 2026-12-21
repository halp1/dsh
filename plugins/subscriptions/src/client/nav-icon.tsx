/**
 * Settings nav glyph, drawn like the shell's own: a 24px outline in
 * `currentColor`, scaled to the size the nav row asks for.
 */
import type { ReactNode } from 'react'

export function NavIcon({ size }: { size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M2 10h20" />
      <path d="M6 15h4" />
    </svg>
  )
}
