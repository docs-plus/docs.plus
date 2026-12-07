import { UserProfileDialog } from '@components/ui/dialogs/UserProfileDialog'
import { userProfileDialogOpenConfig } from '@components/ui/dialogs/userProfileDialogOpenConfig'
import { Tooltip } from '@components/ui/Tooltip'
import Config from '@config'
import { Placement } from '@floating-ui/react'
import { type IconName, Icons } from '@icons'
import { useStore } from '@stores'
import type { PresenceActivity } from '@types'
import { type FaceSource, resolveFace } from '@utils/avatarFace'
import {
  type AvatarEdge,
  avatarEdgeClass,
  type AvatarSize,
  SIZE_CLASSES
} from '@utils/avatarStackGeometry'
import { trustedAvatarUrl } from '@utils/trustedAvatarUrl'
import { twMerge } from '@utils/twMerge'
import { forwardRef, type Ref, useCallback, useEffect, useMemo, useState } from 'react'

/** Which candidate the `<img>` points at; steps forward on load failure. */
type AvatarImageSource = 'bucket' | 'remote' | 'fallback'

const FALLBACK_SEED = 'avatar'

const ACTIVITY_ICONS: Record<PresenceActivity, IconName> = {
  choosingEmoji: 'emoji',
  recordingVoice: 'mic'
}

type FallbackAvatarRenderer = (seed: string) => string

let cachedFallbackRenderer: FallbackAvatarRenderer | null = null
let fallbackLoaderPromise: Promise<FallbackAvatarRenderer | null> | null = null

function loadDicebearRenderer(): Promise<FallbackAvatarRenderer | null> {
  return Promise.all([import('@dicebear/core'), import('@dicebear/styles/lorelei.json')])
    .then(([{ Avatar: DicebearAvatar, Style }, loreleiModule]) => {
      const lorelei = 'default' in loreleiModule ? loreleiModule.default : loreleiModule
      // Style validates and clones the definition; reuse it so each seed skips a re-parse.
      const loreleiStyle = new Style(lorelei)
      cachedFallbackRenderer = (seed: string) => {
        const svg = new DicebearAvatar(loreleiStyle, { seed }).toString()
        return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
      }
      return cachedFallbackRenderer
    })
    .catch(() => {
      // Failed chunk load must not poison the cache so a later render can retry.
      fallbackLoaderPromise = null
      return null
    })
}

function loadFallbackRendererOnIdle(): Promise<FallbackAvatarRenderer | null> {
  if (cachedFallbackRenderer) return Promise.resolve(cachedFallbackRenderer)
  if (fallbackLoaderPromise) return fallbackLoaderPromise

  fallbackLoaderPromise = new Promise((resolve) => {
    const run = () => {
      void loadDicebearRenderer().then(resolve)
    }
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      window.requestIdleCallback(run, { timeout: 2000 })
    } else {
      setTimeout(run, 1)
    }
  })

  return fallbackLoaderPromise
}

export type AvatarActivity = PresenceActivity | 'typing'

export interface AvatarProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
  /** The one identity input — profile, RPC row, or caret shape (`utils/avatarFace`). */
  face?: FaceSource | null
  /** Overrides the display name resolved from `face`. */
  alt?: string | null
  size?: AvatarSize
  /** Default `ring`. Stacks pass `paper`/`well`; gallery uses `none`. */
  edge?: AvatarEdge
  /** Opt-in presence dot; omit to render none. */
  presence?: 'online' | 'offline'
  /** One per face: `typing` bounces the face, an activity adds a corner chip. */
  activity?: AvatarActivity
  /** Renders a button that opens the profile dialog. Needs a `face` id to activate. */
  clickable?: boolean
  tooltip?: string
  tooltipPlacement?: Placement
}

export const Avatar = forwardRef<HTMLElement, AvatarProps>(function Avatar(
  {
    face,
    alt,
    size = 'md',
    edge = 'ring',
    presence,
    activity,
    clickable = true,
    tooltip,
    tooltipPlacement,
    className,
    ...restProps
  },
  ref
) {
  const openDialog = useStore((state) => state.openDialog)
  const [imageSource, setImageSource] = useState<AvatarImageSource>('bucket')
  const [dicebearReady, setDicebearReady] = useState(() => cachedFallbackRenderer !== null)

  const { id, src, avatarUpdatedAt, displayName } = resolveFace(face)
  const label = alt ?? displayName ?? 'User avatar'

  const bucketSrc = useMemo(() => {
    if (!id || !avatarUpdatedAt || !process.env.NEXT_PUBLIC_SUPABASE_URL) return null
    return trustedAvatarUrl(
      Config.app.profile.getAvatarURL(id, String(avatarUpdatedAt)),
      process.env.NEXT_PUBLIC_SUPABASE_URL
    )
  }, [id, avatarUpdatedAt])

  const remoteSrc = useMemo(
    () => trustedAvatarUrl(src, process.env.NEXT_PUBLIC_SUPABASE_URL),
    [src]
  )

  useEffect(() => {
    setImageSource('bucket')
  }, [id, bucketSrc, remoteSrc])

  const photoSrc =
    imageSource === 'bucket' && bucketSrc
      ? bucketSrc
      : imageSource !== 'fallback' && remoteSrc
        ? remoteSrc
        : null

  const needsFallback = photoSrc === null
  const fallbackSeed = id || alt || displayName || FALLBACK_SEED

  // Load DiceBear on idle only when no real photo is available or the photo failed.
  useEffect(() => {
    if (!needsFallback || dicebearReady) return
    let cancelled = false
    void loadFallbackRendererOnIdle().then((renderer) => {
      if (!cancelled && renderer) setDicebearReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [needsFallback, dicebearReady])

  const imgSrc = useMemo(() => {
    if (photoSrc) return photoSrc
    if (!dicebearReady || !cachedFallbackRenderer) return null
    return cachedFallbackRenderer(fallbackSeed)
  }, [photoSrc, dicebearReady, fallbackSeed])

  const handleError = useCallback(() => {
    setImageSource((current) =>
      current === 'bucket' && bucketSrc && remoteSrc && remoteSrc !== bucketSrc
        ? 'remote'
        : 'fallback'
    )
  }, [bucketSrc, remoteSrc])

  const interactive = clickable && Boolean(id)

  const openProfile = useCallback(() => {
    if (!id) return
    openDialog(<UserProfileDialog userId={id} />, userProfileDialogOpenConfig)
  }, [id, openDialog])

  const rootClassName = twMerge(
    'avatar rounded-full bg-base-200',
    SIZE_CLASSES[size],
    avatarEdgeClass(edge),
    // daisyUI clips `.avatar`; the presence dot and stack cutout paint outside the circle.
    '!overflow-visible',
    presence && (presence === 'online' ? 'avatar-online' : 'avatar-offline'),
    activity === 'typing' && 'avatar-typing',
    interactive
      ? 'focus-visible:ring-primary cursor-pointer focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:outline-none'
      : 'cursor-default',
    className
  )

  const image = imgSrc ? (
    <img
      alt={label}
      src={imgSrc}
      onError={handleError}
      className={twMerge(
        'size-full rounded-full object-cover',
        edge === 'ring' &&
          'shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--color-base-content)_6%,transparent)]'
      )}
    />
  ) : (
    <span aria-hidden className="skeleton block size-full rounded-full" />
  )

  const ActivityIcon = activity && activity !== 'typing' ? Icons[ACTIVITY_ICONS[activity]] : null
  const chip = ActivityIcon && (
    <span
      aria-hidden
      className="avatar-activity bg-secondary text-secondary-content pointer-events-none absolute -top-0.5 -right-0.5 grid size-3.5 place-items-center rounded-full ring-2 ring-[var(--avatar-stack-edge,var(--color-base-100))]">
      <ActivityIcon size={10} strokeWidth={2.5} />
    </span>
  )

  const root = interactive ? (
    <button
      {...restProps}
      ref={ref as Ref<HTMLButtonElement>}
      type="button"
      aria-label={displayName ? `Open ${displayName}'s profile` : 'Open profile'}
      onClick={openProfile}
      className={rootClassName}>
      {image}
      {chip}
    </button>
  ) : (
    <div {...restProps} ref={ref as Ref<HTMLDivElement>} className={rootClassName}>
      {image}
      {chip}
    </div>
  )

  if (!tooltip) return root

  return (
    <Tooltip title={tooltip} placement={tooltipPlacement}>
      {root}
    </Tooltip>
  )
})
