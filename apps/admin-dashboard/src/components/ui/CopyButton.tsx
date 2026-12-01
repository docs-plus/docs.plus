import { useState } from 'react'
import toast from 'react-hot-toast'
import { LuCheck, LuCopy } from 'react-icons/lu'

import { Tooltip } from './Tooltip'

interface CopyButtonProps {
  value: string
  label?: string
  className?: string
}

export function CopyButton({ value, label = 'Copy', className = '' }: CopyButtonProps) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Copy failed. Select the text and copy it manually.')
    }
  }

  return (
    <Tooltip title={copied ? 'Copied' : label}>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={label}
        className={`btn btn-ghost btn-xs btn-square ${className}`}>
        {copied ? (
          <LuCheck className="h-3.5 w-3.5 text-[var(--success-ink)]" aria-hidden />
        ) : (
          <LuCopy className="text-base-content/60 h-3.5 w-3.5" aria-hidden />
        )}
      </button>
    </Tooltip>
  )
}
