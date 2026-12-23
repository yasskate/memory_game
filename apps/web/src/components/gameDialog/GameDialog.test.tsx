import { StrictMode, useRef, type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import GameDialog from './GameDialog'

interface HarnessProps {
  open: boolean
  onCancel?: () => boolean
  onClose?: () => void
  descriptionId?: string
  children?: ReactNode
}

const Harness = ({ open, onCancel = () => true, onClose = () => {}, descriptionId, children }: HarnessProps) => {
  const focusRef = useRef<HTMLButtonElement>(null)
  return (
    <GameDialog
      open={open}
      titleId='t'
      descriptionId={descriptionId}
      initialFocusRef={focusRef}
      onCancel={onCancel}
      onClose={onClose}
    >
      <h2 id='t'>Title</h2>
      {descriptionId && <p id={descriptionId}>Description</p>}
      <button type='button'>First</button>
      <button type='button' ref={focusRef}>
        Main
      </button>
      {children}
    </GameDialog>
  )
}

describe('GameDialog', () => {
  it('opens with showModal and closes when open turns false', () => {
    const { rerender } = render(<Harness open={false} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    rerender(<Harness open />)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    rerender(<Harness open={false} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not report a close that the parent caused', () => {
    const onClose = vi.fn()
    const { rerender } = render(<Harness open onClose={onClose} />)
    rerender(<Harness open={false} onClose={onClose} />)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('focuses the initial focus element instead of the first button', () => {
    render(<Harness open />)
    expect(screen.getByRole('button', { name: 'Main' })).toHaveFocus()
  })

  it('links the title and the optional description', () => {
    render(<Harness open descriptionId='d' />)
    const dialog = screen.getByRole('dialog') as HTMLDialogElement
    expect(dialog).toHaveAttribute('aria-labelledby', 't')
    expect(dialog).toHaveAttribute('aria-describedby', 'd')
  })

  it('omits aria-describedby without a description', () => {
    render(<Harness open />)
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-describedby')
  })

  it('lets Escape close a dismissible dialog and reports it', () => {
    const onClose = vi.fn()
    render(<Harness open onCancel={() => true} onClose={onClose} />)
    const dialog = screen.getByRole('dialog') as HTMLDialogElement
    const cancel = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(false)
    dialog.close()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('prevents the native cancel of a non-dismissible dialog', () => {
    const onCancel = vi.fn(() => false)
    render(<Harness open onCancel={onCancel} />)
    const cancel = new Event('cancel', { cancelable: true })
    screen.getByRole('dialog').dispatchEvent(cancel)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(cancel.defaultPrevented).toBe(true)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('calls showModal once under StrictMode', () => {
    const spy = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    render(
      <StrictMode>
        <Harness open />
      </StrictMode>,
    )
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('closes the native dialog on unmount without reporting it', () => {
    const onClose = vi.fn()
    const closeSpy = vi.spyOn(HTMLDialogElement.prototype, 'close')
    const { unmount } = render(<Harness open onClose={onClose} />)
    unmount()
    expect(closeSpy).toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    closeSpy.mockRestore()
  })

  it('ignores the queued close event of a close the parent caused, even if it reopened meanwhile', () => {
    // Real browsers deliver the `close` event as a later task, not synchronously.
    const queued: Array<() => void> = []
    const closeSpy = vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) {
      if (!this.hasAttribute('open')) return
      this.removeAttribute('open')
      queued.push(() => this.dispatchEvent(new Event('close')))
    })
    const onClose = vi.fn()
    const { rerender } = render(<Harness open onClose={onClose} />)
    rerender(<Harness open={false} onClose={onClose} />)
    rerender(<Harness open onClose={onClose} />)
    queued.forEach((deliver) => deliver())
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    closeSpy.mockRestore()
  })

  it('does not let a stale queued close event dismiss a reopened dialog', () => {
    const queued: Array<() => void> = []
    const closeSpy = vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) {
      if (!this.hasAttribute('open')) return
      this.removeAttribute('open')
      queued.push(() => this.dispatchEvent(new Event('close')))
    })
    const onClose = vi.fn()
    const { rerender } = render(<Harness open onClose={onClose} />)
    // The player closes it (Escape): the event is queued while the parent still says open.
    ;(screen.getByRole('dialog') as HTMLDialogElement).close()
    rerender(<Harness open={false} onClose={onClose} />)
    rerender(<Harness open onClose={onClose} />)
    rerender(<Harness open={false} onClose={onClose} />)
    rerender(<Harness open onClose={onClose} />)
    queued.forEach((deliver) => deliver())
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    closeSpy.mockRestore()
  })
})
