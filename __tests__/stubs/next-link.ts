/**
 * Minimal next/link stub for Vitest TSX component rendering tests.
 *
 * The real next/link needs the Next.js App Router runtime. This stub renders
 * a plain <a> element so components that use <Link> can be rendered to static
 * markup in tests without the full Next.js environment.
 */
import React from 'react'

type LinkProps = {
  href: string
  children?: React.ReactNode
  className?: string
  onClick?: () => void
  [key: string]: unknown
}

const Link = ({ href, children, ...rest }: LinkProps) =>
  React.createElement('a', { href, ...rest }, children)

export default Link
