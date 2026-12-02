import { useAuthStore } from '@stores'
import { closeChannelOSNotifications } from '@utils/push-notifications'
import { supabaseClient } from '@utils/supabase'
import { useCallback, useEffect, useRef } from 'react'

/**
 * Debounced advance_read_cursor. Anon no-ops; skips `status !== 'sent'`.
 * Reads uid from the auth store so we skip an extra `/auth/v1/user` call.
 * Flushes pending advances on unmount / `pagehide` and rolls back `lastAdvancedRef` on error.
 */
export const useReadCursor = (channelId: string) => {
  const lastAdvancedRef = useRef<number>(0)
  const confirmedSeqRef = useRef<number>(0)
  const pendingSeqRef = useRef<number | null>(null)
  const debounceTimerRef = useRef<number | null>(null)
  const channelIdRef = useRef<string>(channelId)
  channelIdRef.current = channelId

  const dispatchAdvance = useCallback((targetChannelId: string, upToSeq: number) => {
    if (!targetChannelId || upToSeq <= 0) return
    const uid = (useAuthStore.getState().profile as { id?: string } | null)?.id ?? null
    if (!uid) return

    // The Supabase JS builder is lazy: the request is only dispatched
    // when awaited or `.then()`'d.
    void supabaseClient
      .rpc('advance_read_cursor', {
        p_channel_id: targetChannelId,
        p_up_to_seq: upToSeq
      })
      .then(
        (res) => {
          if (res.error) {
            console.warn('[chatroom] advance_read_cursor error:', res.error)
            if (channelIdRef.current === targetChannelId && lastAdvancedRef.current === upToSeq) {
              lastAdvancedRef.current = confirmedSeqRef.current
            }
            return
          }
          if (channelIdRef.current === targetChannelId) {
            confirmedSeqRef.current = Math.max(confirmedSeqRef.current, upToSeq)
          }
          void closeChannelOSNotifications(targetChannelId)
        },
        (err) => {
          console.warn('[chatroom] advance_read_cursor failed:', err)
          if (channelIdRef.current === targetChannelId && lastAdvancedRef.current === upToSeq) {
            lastAdvancedRef.current = confirmedSeqRef.current
          }
        }
      )
  }, [])

  const flushForChannel = useCallback(
    (targetChannelId: string) => {
      if (debounceTimerRef.current != null) {
        window.clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      const pending = pendingSeqRef.current
      if (pending == null) return
      pendingSeqRef.current = null
      dispatchAdvance(targetChannelId, pending)
    },
    [dispatchAdvance]
  )

  useEffect(() => {
    lastAdvancedRef.current = 0
    confirmedSeqRef.current = 0
    pendingSeqRef.current = null

    const onPageHide = () => flushForChannel(channelId)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      flushForChannel(channelId)
    }
  }, [channelId, flushForChannel])

  const advance = useCallback(
    (upToSeq: number, status: string | undefined | null) => {
      const uid = (useAuthStore.getState().profile as { id?: string } | null)?.id ?? null
      if (!uid || !channelId) return
      if (!(status === 'sent' || !status)) return
      if (upToSeq <= lastAdvancedRef.current) return
      lastAdvancedRef.current = upToSeq
      pendingSeqRef.current = upToSeq
      if (debounceTimerRef.current != null) window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null
        const seq = pendingSeqRef.current
        if (seq == null) return
        pendingSeqRef.current = null
        dispatchAdvance(channelId, seq)
      }, 1000)
    },
    [channelId, dispatchAdvance]
  )

  return { advance }
}
