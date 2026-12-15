import { CARD_FACE_IDS } from '@memory-game/game'
import { describe, expect, it } from 'vitest'
import { translations } from './translations'

describe('translations', () => {
  it('provides localized win messages with singular and plural move counts', () => {
    expect(translations.es.winMessage(1)).toBe('¡Lo lograste en 1 movimiento!')
    expect(translations.es.winMessage(3)).toBe('¡Lo lograste en 3 movimientos!')
    expect(translations.en.winMessage(1)).toBe('You won in 1 move!')
    expect(translations.en.winMessage(3)).toBe('You won in 3 moves!')
  })

  it('provides localized best results with singular and plural move counts', () => {
    expect(translations.es.bestResult(1)).toBe('Tu mejor partida: 1 movimiento')
    expect(translations.es.bestResult(12)).toBe('Tu mejor partida: 12 movimientos')
    expect(translations.en.bestResult(1)).toBe('Your best game: 1 move')
    expect(translations.en.bestResult(12)).toBe('Your best game: 12 moves')
  })

  it('names every card face in both languages (ADR-0013)', () => {
    for (const language of ['es', 'en'] as const) {
      for (const id of CARD_FACE_IDS) expect(translations[language].cardNames[id], `${language} ${id}`).toBeTruthy()
      expect(Object.keys(translations[language].cardNames)).toHaveLength(CARD_FACE_IDS.length)
    }
  })

  it('labels a revealed card with its name', () => {
    expect(translations.es.revealedCard('Zorro')).toBe('Carta descubierta: Zorro')
    expect(translations.en.revealedCard('Fox')).toBe('Revealed card: Fox')
  })

  it('provides the stat labels and status messages in both languages', () => {
    expect(translations.es).toMatchObject({ pairsLabel: 'Parejas', timeLabel: 'Tiempo', matchMessage: '¡Pareja!', mismatchMessage: 'No coinciden.' })
    expect(translations.en).toMatchObject({ pairsLabel: 'Pairs', timeLabel: 'Time', matchMessage: 'A pair!', mismatchMessage: 'No match.' })
  })

  it('uses the intro as the initial hint', () => {
    expect(translations.es.intro).toBe('Encuentra todas las parejas con el menor número de movimientos.')
    expect(translations.en.intro).toBe('Find every pair in as few moves as you can.')
  })
})
