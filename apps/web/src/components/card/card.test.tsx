import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import coverImage from '../../assets/cards/cover.webp'
import { images } from '../../utils/images'
import Card from './card'

const card = {
  id: 'card-1-0',
  pairId: 1,
  isFaceUp: false,
  isMatched: false,
}

describe('Card', () => {
  it('selects its card through the provided callback', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()

    render(<Card card={card} disabled={false} hiddenLabel='Hidden card' revealedLabel='Revealed card: Caribou' onSelect={onSelect} />)

    await user.click(screen.getByRole('button', { name: 'Hidden card' }))

    expect(onSelect).toHaveBeenCalledWith('card-1-0')
  })

  it('does not allow interaction while the board is resolving a turn', () => {
    render(<Card card={card} disabled hiddenLabel='Hidden card' revealedLabel='Revealed card: Caribou' onSelect={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Hidden card' })).toBeDisabled()
  })

  it('shows the cover and the face for its pair, keeps both mounted, and flips when the card is revealed or covered again', () => {
    const labels = { hidden: 'Hidden card', revealed: 'Revealed card: Caribou' }
    const { container, rerender } = render(<Card card={card} disabled={false} hiddenLabel={labels.hidden} revealedLabel={labels.revealed} onSelect={vi.fn()} />)
    const inner = container.querySelector('.card-inner')
    const imageSources = () => Array.from(container.querySelectorAll('img')).map(image => image.getAttribute('src'))

    expect(inner).toHaveAttribute('data-face-up', 'false')
    expect(imageSources()).toEqual([coverImage, images[1]])

    rerender(<Card card={{ ...card, isFaceUp: true }} disabled={false} hiddenLabel={labels.hidden} revealedLabel={labels.revealed} onSelect={vi.fn()} />)
    expect(inner).toHaveAttribute('data-face-up', 'true')
    expect(screen.getByRole('button', { name: 'Revealed card: Caribou' })).toBeInTheDocument()

    rerender(<Card card={card} disabled={false} hiddenLabel={labels.hidden} revealedLabel={labels.revealed} onSelect={vi.fn()} />)
    expect(inner).toHaveAttribute('data-face-up', 'false')
    expect(imageSources()).toEqual([coverImage, images[1]])
  })

  it('stays face up once matched', () => {
    const { container } = render(
      <Card card={{ ...card, isMatched: true }} disabled={false} hiddenLabel='Hidden card' revealedLabel='Revealed card: Caribou' onSelect={vi.fn()} />,
    )

    expect(container.querySelector('.card-inner')).toHaveAttribute('data-face-up', 'true')
    expect(screen.getByRole('button', { name: 'Revealed card: Caribou' })).toBeDisabled()
  })
})
