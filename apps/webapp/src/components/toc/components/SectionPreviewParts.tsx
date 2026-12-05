import { MEDIA_INSERT_REGISTRY } from '@components/TipTap/mediaPopovers/mediaInsert'
import type { PreviewMedia } from '@components/toc/utils/sectionPreviewClone'
import { twMerge } from '@utils/twMerge'
import { useLayoutEffect, useRef } from 'react'

/** Shows cloned DOM. `inert` keeps cloned links and controls out of reach; the host names the heading. */
export function CloneHost({
  node,
  fallback,
  className
}: {
  node: HTMLElement | null
  fallback?: string
  className: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = ref.current
    if (!host) return
    if (node) host.replaceChildren(node)
    else host.textContent = fallback ?? ''
    return () => host.replaceChildren()
  }, [fallback, node])
  return <div ref={ref} inert aria-hidden className={className} />
}

export function SectionPreviewHeading({
  node,
  fallback,
  className
}: {
  node: HTMLElement | null
  fallback?: string
  className?: string
}) {
  return (
    <CloneHost
      node={node}
      fallback={fallback}
      className={twMerge(
        'tiptap ProseMirror text-base-content [&_a]:text-primary [&_:is(h1,h2,h3,h4,h5,h6)]:text-base-content! line-clamp-2 min-w-0 text-sm leading-snug font-semibold [overflow-wrap:anywhere] [&_:is(h1,h2,h3,h4,h5,h6)]:m-0! [&_:is(h1,h2,h3,h4,h5,h6)]:pr-0! [&_:is(h1,h2,h3,h4,h5,h6)]:text-sm! [&_:is(h1,h2,h3,h4,h5,h6)]:leading-snug! [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold!',
        className
      )}
    />
  )
}

export function SectionPreviewBody({
  node,
  className
}: {
  node: HTMLElement | null
  className?: string
}) {
  return (
    <CloneHost
      node={node}
      className={twMerge(
        'tiptap ProseMirror text-base-content/70 [&_a]:text-primary line-clamp-3 min-h-0 text-xs leading-relaxed [overflow-wrap:anywhere] [&_:is(h1,h2,h3,h4,h5,h6)]:m-0! [&_:is(h1,h2,h3,h4,h5,h6)]:pr-0! [&_:is(h1,h2,h3,h4,h5,h6)]:text-sm! [&_:is(h1,h2,h3,h4,h5,h6)]:leading-snug! [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold! [&_hr]:hidden [&_ol]:my-0.5 [&_p]:my-0! [&_pre]:p-1.5 [&_pre]:text-[10px] [&_ul]:my-0.5',
        className
      )}
    />
  )
}

export function SectionPreviewMediaWell({
  media,
  imageHeightClassName = 'h-24'
}: {
  media: PreviewMedia
  imageHeightClassName?: string
}) {
  if (media.kind === 'image') {
    return (
      <CloneHost
        node={media.el}
        className={twMerge('bg-base-200 w-full overflow-hidden', imageHeightClassName)}
      />
    )
  }
  const { Icon } = MEDIA_INSERT_REGISTRY[media.type ?? 'video']
  return (
    <div
      aria-hidden
      data-toc-preview-tile={media.type ?? ''}
      className={twMerge(
        'bg-base-200 text-base-content/50 flex w-full items-center justify-center',
        imageHeightClassName
      )}>
      <Icon size={24} />
    </div>
  )
}
