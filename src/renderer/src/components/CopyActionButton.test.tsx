import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CopyActionButton } from './CopyActionButton'

function setClipboardWriteText(mock: ReturnType<typeof vi.fn>): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: mock,
    },
  })
}

function setExecCommand(mock: ReturnType<typeof vi.fn>): void {
  // `execCommand` is deprecated and absent from the TS DOM lib, so cast to assign the mock.
  ;(document as any).execCommand = mock
}

describe('CopyActionButton', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('renders copy icon with the provided tooltip label', () => {
    render(<CopyActionButton value="https://example.com" label="Copy URL" testIdPrefix="copy-url" />)

    const button = screen.getByRole('button', { name: 'Copy URL' })
    expect(button.getAttribute('title')).toBe('Copy URL')
    expect(screen.getByTestId('copy-url-icon')).toBeTruthy()
  })

  it('copies using clipboard API and resets feedback after timeout', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboardWriteText(writeText)
    render(<CopyActionButton value="https://example.com" label="Copy URL" testIdPrefix="copy-url" />)

    const button = screen.getByRole('button', { name: 'Copy URL' })
    fireEvent.click(button)

    await act(async () => {
      await Promise.resolve()
    })

    expect(writeText).toHaveBeenCalledWith('https://example.com')
    expect(button.getAttribute('title')).toBe('Copied!')
    expect(screen.getByTestId('copy-url-copied-icon')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(button.getAttribute('title')).toBe('Copy URL')
    expect(screen.getByTestId('copy-url-icon')).toBeTruthy()
  })

  it('falls back to execCommand when clipboard API fails', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    const execCommand = vi.fn().mockReturnValue(true)
    setClipboardWriteText(writeText)
    setExecCommand(execCommand)
    render(<CopyActionButton value="https://example.com" label="Copy URL" testIdPrefix="copy-url" />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }))

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(writeText).toHaveBeenCalledWith('https://example.com')
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(screen.getByRole('button', { name: 'Copied!' })).toBeTruthy()
  })

  it('shows failed feedback when clipboard and fallback both fail', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    const execCommand = vi.fn().mockReturnValue(false)
    setClipboardWriteText(writeText)
    setExecCommand(execCommand)
    render(<CopyActionButton value="https://example.com" label="Copy URL" testIdPrefix="copy-url" />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }))

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    const failedButton = screen.getByRole('button', { name: 'Copy failed' })
    expect(failedButton.getAttribute('title')).toBe('Copy failed')

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(screen.getByRole('button', { name: 'Copy URL' })).toBeTruthy()
  })
})
