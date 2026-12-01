import type { ReactNode } from 'react'

import { twMerge } from '@/utils/twMerge'

interface SectionCardProps {
  children: ReactNode
  className?: string
}

export function SectionCard({ children, className }: SectionCardProps) {
  return (
    <section className={twMerge('bg-base-100 border-base-300 rounded-box border', className)}>
      {children}
    </section>
  )
}
