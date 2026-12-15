import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { clientKeyOf, resolveClientIp } from './clientIp'

const request = (ip: string, headers: Record<string, string | string[]> = {}) => ({ ip, headers })

describe('resolveClientIp', () => {
  it('uses the socket address when no proxy header is configured, ignoring spoofable headers', () => {
    expect(resolveClientIp(request('10.0.0.1', { 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' }))).toBe('10.0.0.1')
  })

  it('reads the configured header', () => {
    expect(resolveClientIp(request('10.0.0.1', { 'x-real-ip': '203.0.113.7' }), 'x-real-ip')).toBe('203.0.113.7')
    expect(resolveClientIp(request('10.0.0.1', { 'x-real-ip': '2001:db8::1' }), 'x-real-ip')).toBe('2001:db8::1')
  })

  it.each([['missing', {}], ['not an IP', { 'x-real-ip': 'bogus' }], ['a list', { 'x-real-ip': '1.2.3.4, 5.6.7.8' }], ['repeated', { 'x-real-ip': ['1.2.3.4', '5.6.7.8'] }]])(
    'falls back to the socket address when the header is %s',
    (_name, headers) => {
      expect(resolveClientIp(request('10.0.0.1', headers as never), 'x-real-ip')).toBe('10.0.0.1')
    },
  )
})

describe('clientKeyOf', () => {
  it('is a stable keyed hash: no raw IP, different per IP and per secret', () => {
    const a = clientKeyOf('203.0.113.7', 'secret-one')
    expect(a).toBe(clientKeyOf('203.0.113.7', 'secret-one'))
    expect(a).not.toContain('203.0.113.7')
    expect(a).not.toBe(clientKeyOf('203.0.113.8', 'secret-one'))
    expect(a).not.toBe(clientKeyOf('203.0.113.7', 'secret-two'))
  })

  it('does not use the auth secret directly as the HMAC key (domain separation)', () => {
    const direct = `ip:${createHmac('sha256', 'secret-one').update('203.0.113.7').digest('hex').slice(0, 32)}`
    expect(clientKeyOf('203.0.113.7', 'secret-one')).not.toBe(direct)
  })
})
