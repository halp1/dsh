/**
 * Settings nav glyph, drawn like the shell's own: a 24px outline in
 * `currentColor`, scaled to the size the nav row asks for.
 */
import type { ReactNode } from 'react'

export function NavIcon({ size }: { size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="m16.24 7.76-1.8 5.41a2 2 0 0 1-1.27 1.27L7.76 16.24l1.8-5.41a2 2 0 0 1 1.27-1.27z" />
    </svg>
  )
}
