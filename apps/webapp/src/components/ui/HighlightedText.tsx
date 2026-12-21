import { type MatchRange, sliceHighlightSegments } from '@utils/fuzzySearch'
import { Fragment, type ReactNode } from 'react'

export interface HighlightedTextProps {
  text: string
  ranges?: readonly MatchRange[]
  highlightClassName?: string
}

export function HighlightedText({
  text,
  ranges,
  highlightClassName = 'text-base-content font-semibold'
}: HighlightedTextProps): ReactNode {
  if (!ranges || ranges.length === 0) return text
  return sliceHighlightSegments(text, ranges).map((seg, i) =>
    seg.matched ? (
      <span key={i} className={highlightClassName}>
        {seg.text}
      </span>
    ) : (
      <Fragment key={i}>{seg.text}</Fragment>
    )
  )
}
