/**
 * Minimal next/image stub for Vitest TSX component rendering tests.
 */
import React from 'react'

type ImageProps = {
  src: string
  alt: string
  width?: number
  height?: number
  className?: string
  [key: string]: unknown
}

const Image = ({ src, alt, width, height, className }: ImageProps) =>
  React.createElement('img', { src, alt, width, height, className })

export default Image
