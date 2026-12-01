import type { CSSProperties } from 'react'

import { twMerge } from '@/utils/twMerge'

interface LoadingProps {
  className?: string
  style?: CSSProperties
  label?: string
}

export function Loading({ className, style, label = 'Loading' }: LoadingProps) {
  return (
    <div
      role="status"
      aria-label={label}
      style={style}
      className={twMerge('flex items-center justify-center p-8', className)}>
      <span className="loading loading-spinner loading-md text-primary" />
    </div>
  )
}
