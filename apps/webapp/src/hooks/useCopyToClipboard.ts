import * as toast from '@components/toast'
import { copyToClipboard as copyToClipboardUtil } from '@utils/clipboard'
import { useCallback, useEffect, useRef, useState } from 'react'

export interface UseCopyToClipboardOptions {
  resetDelay?: number
  successMessage?: string | null
  errorMessage?: string | null
  onSuccess?: () => void
  onError?: (error: Error) => void
}

export interface UseCopyToClipboardReturn {
  copied: boolean
  copying: boolean
  copy: (text: string) => Promise<boolean>
  reset: () => void
}

export const useCopyToClipboard = (
  options: UseCopyToClipboardOptions = {}
): UseCopyToClipboardReturn => {
  const {
    resetDelay = 2000,
    successMessage = 'Copied to clipboard',
    errorMessage = 'Failed to copy',
    onSuccess,
    onError
  } = options

  const [copied, setCopied] = useState(false)
  const [copying, setCopying] = useState(false)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current)
        timeoutRef.current = null
      }
    }
  }, [])

  const reset = useCallback(() => {
    setCopied(false)
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current)
      timeoutRef.current = null
    }
  }, [])

  const copy = useCallback(
    async (text: string): Promise<boolean> => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current)
        timeoutRef.current = null
      }

      setCopying(true)

      try {
        const success = await copyToClipboardUtil(text)

        if (!success) {
          throw new Error('Copy to clipboard failed')
        }

        setCopied(true)
        setCopying(false)

        if (successMessage) {
          toast.Success(successMessage)
        }

        onSuccess?.()

        timeoutRef.current = setTimeout(() => {
          timeoutRef.current = null
          setCopied(false)
        }, resetDelay)

        return true
      } catch (err) {
        setCopying(false)
        setCopied(false)

        const error = err instanceof Error ? err : new Error('Unknown error')

        if (errorMessage) {
          toast.Error(errorMessage)
        }

        onError?.(error)
        console.error('Copy to clipboard failed:', error)

        return false
      }
    },
    [resetDelay, successMessage, errorMessage, onSuccess, onError]
  )

  return { copied, copying, copy, reset }
}

export default useCopyToClipboard
