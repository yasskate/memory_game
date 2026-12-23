import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import WinDialog from './winDialog'

const renderWin = (props: Partial<React.ComponentProps<typeof WinDialog>> = {}) =>
  render(
    <WinDialog
      open
      title='Ganaste'
      message='12 movimientos'
      difficulty='Media'
      timeResult='Tiempo: 1:23'
      bestResult='Mejor: 10'
      newRecordLabel={null}
      playAgainLabel='Jugar de nuevo'
      viewBoardLabel='Ver tablero'
      onPlayAgain={() => {}}
      onClose={() => {}}
      {...props}
    />,
  )

describe('WinDialog', () => {
  it('is labelled by its title and focuses the main action', () => {
    renderWin()
    expect(screen.getByRole('dialog', { name: 'Ganaste' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Jugar de nuevo' })).toHaveFocus()
  })

  it('closes on Escape and reports it once', () => {
    const onClose = vi.fn()
    renderWin({ onClose })
    const dialog = screen.getByRole('dialog') as HTMLDialogElement
    const cancel = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(false)
    dialog.close()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
