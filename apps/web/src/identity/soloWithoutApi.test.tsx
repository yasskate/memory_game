import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './../App'
import { getApiBaseUrl } from '../config'

describe('solo play without an API', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('renders the board and never calls the network when VITE_API_URL is not set', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(getApiBaseUrl({})).toBeNull()
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Jugar solo' }))
    expect(screen.getByRole('region', { name: /tablero|board/i })).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
