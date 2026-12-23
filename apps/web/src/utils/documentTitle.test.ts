import { beforeEach, describe, expect, it } from 'vitest'
import { clearTitleNotice, setNormalTitle, setTitleNotice } from './documentTitle'

beforeEach(() => {
  const token = setTitleNotice('x', 'Memo Clash')
  clearTitleNotice(token)
  setNormalTitle('Memo Clash')
})

describe('document title ownership', () => {
  it('shows the notice over the normal title and restores it when its owner clears it', () => {
    const token = setTitleNotice('Tu turno · Memo Clash', 'Memo Clash')
    expect(document.title).toBe('Tu turno · Memo Clash')
    setNormalTitle('Memo Clash (en)')
    expect(document.title).toBe('Tu turno · Memo Clash')
    clearTitleNotice(token)
    expect(document.title).toBe('Memo Clash (en)')
  })

  it('does not let an older owner clear a newer owner\'s notice', () => {
    const older = setTitleNotice('Primero', 'Memo Clash')
    const newer = setTitleNotice('Segundo', 'Memo Clash')
    clearTitleNotice(older)
    expect(document.title).toBe('Segundo')
    clearTitleNotice(newer)
    expect(document.title).toBe('Memo Clash')
  })

  it('forgets its notice without writing the DOM when the title is no longer its own', () => {
    const token = setTitleNotice('Aviso', 'Memo Clash')
    document.title = 'Otra pantalla'
    clearTitleNotice(token)
    expect(document.title).toBe('Otra pantalla')
    setNormalTitle('Memo Clash')
    expect(document.title).toBe('Memo Clash')
  })
})
