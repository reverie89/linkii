import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Copy, Check } from 'lucide-react'
import { copyText } from '../utils/clipboard'
import styles from './CopyActionButton.module.css'

type CopyStatus = 'idle' | 'copied' | 'failed'

/** How long the "Copied!" feedback stays visible before resetting to idle. */
const COPY_RESET_MS = 1500

interface CopyActionButtonProps {
  value: string
  className?: string
  label?: string
  testIdPrefix?: string
  stopPropagation?: boolean
}

function CopyIcon({ testId }: { testId: string }) {
  return (
    <Copy
      className={styles.icon}
      size={16}
      aria-label="Copy"
      data-testid={testId}
    />
  )
}

function CopiedIcon({ testId }: { testId: string }) {
  return (
    <Check
      className={styles.icon}
      size={16}
      aria-label="Copied"
      data-testid={testId}
    />
  )
}

export function CopyActionButton({
  value,
  className,
  label = 'Copy',
  testIdPrefix = 'copy-action',
  stopPropagation = false,
}: CopyActionButtonProps) {
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle')
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const tooltip =
    copyStatus === 'copied'
      ? 'Copied!'
      : copyStatus === 'failed'
        ? 'Copy failed'
        : label

  useEffect(() => {
    setCopyStatus('idle')
  }, [value])

  useEffect(() => {
    return () => {
      if (copyResetTimer.current) {
        clearTimeout(copyResetTimer.current)
      }
    }
  }, [])

  function scheduleReset() {
    if (copyResetTimer.current) {
      clearTimeout(copyResetTimer.current)
    }
    copyResetTimer.current = setTimeout(() => {
      setCopyStatus('idle')
      copyResetTimer.current = null
    }, COPY_RESET_MS)
  }

  async function handleCopyClick(e: MouseEvent<HTMLButtonElement>) {
    if (stopPropagation) {
      e.stopPropagation()
    }

    const copied = await copyText(value)
    setCopyStatus(copied ? 'copied' : 'failed')
    scheduleReset()
  }

  const buttonClassName = className
    ? `${styles.button} ${className}`
    : styles.button

  return (
    <button
      type="button"
      className={buttonClassName}
      onClick={handleCopyClick}
      title={tooltip}
      aria-label={tooltip}
      data-testid={`${testIdPrefix}-button`}
    >
      {copyStatus === 'copied' ? (
        <CopiedIcon testId={`${testIdPrefix}-copied-icon`} />
      ) : (
        <CopyIcon testId={`${testIdPrefix}-icon`} />
      )}
    </button>
  )
}
