import { useCallback, useEffect, useMemo, useState } from 'react'

import { userLabel } from '@/utils/format'
import { trustedAvatarUrl } from '@/utils/trustedAvatarUrl'
import { twMerge } from '@/utils/twMerge'

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: 'w-6 h-6 text-xs',
  sm: 'w-7 h-7 text-xs',
  md: 'w-8 h-8 text-sm',
  lg: 'w-10 h-10 text-base',
  xl: 'w-12 h-12 text-lg'
}

const AVATAR_COLORS = [
  'bg-primary text-primary-content',
  'bg-secondary text-secondary-content',
  'bg-accent text-accent-content',
  'bg-neutral text-neutral-content',
  'bg-success text-success-content',
  'bg-warning text-warning-content'
]

function getColorFromString(str: string): string {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash)
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]
}

function getInitial(name: string | null | undefined): string {
  if (!name) return '?'
  return name.charAt(0).toUpperCase()
}

function buildStorageUrl(userId: string, avatarUpdatedAt: string | number): string | null {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!supabaseUrl) return null

  const timestamp =
    typeof avatarUpdatedAt === 'string' ? new Date(avatarUpdatedAt).getTime() : avatarUpdatedAt
  return `${supabaseUrl}/storage/v1/object/public/user_avatars/${encodeURIComponent(userId)}/avatar.png?${timestamp}`
}

export interface AvatarProps {
  userId?: string | null
  avatarUpdatedAt?: string | number | null
  src?: string | null
  name?: string | null
  email?: string | null
  alt?: string
  size?: AvatarSize
  className?: string
}

export function Avatar({
  userId,
  avatarUpdatedAt,
  src,
  name,
  email,
  alt,
  size = 'sm',
  className
}: AvatarProps) {
  const [failedSources, setFailedSources] = useState(0)

  const displayName = userLabel(name, email)
  const initial = getInitial(displayName)
  const colorClass = getColorFromString(userId || displayName || 'default')
  const sizeClass = SIZE_CLASSES[size]

  const imageSources = useMemo(() => {
    const sources: string[] = []
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    if (userId && avatarUpdatedAt) {
      const storageUrl = trustedAvatarUrl(buildStorageUrl(userId, avatarUpdatedAt), supabaseUrl)
      if (storageUrl) sources.push(storageUrl)
    }
    const safeSrc = trustedAvatarUrl(src, supabaseUrl)
    if (safeSrc && !sources.includes(safeSrc)) sources.push(safeSrc)
    return sources
  }, [userId, avatarUpdatedAt, src])

  const sourcesKey = imageSources.join('|')
  useEffect(() => {
    setFailedSources(0)
  }, [sourcesKey])

  const currentSrc = imageSources[failedSources] || null

  const handleError = useCallback(() => {
    setFailedSources((prev) => prev + 1)
  }, [])

  const containerClass = twMerge(
    'rounded-full flex items-center justify-center font-semibold shrink-0',
    sizeClass,
    className
  )

  if (currentSrc) {
    return (
      <img
        src={currentSrc}
        alt={alt || displayName || 'Avatar'}
        className={twMerge(containerClass, 'object-cover')}
        onError={handleError}
        referrerPolicy="no-referrer"
      />
    )
  }

  return <div className={twMerge(containerClass, colorClass)}>{initial}</div>
}
