import { describe, expect, it } from 'vitest'
import { getApiBaseUrl } from './config'

describe('getApiBaseUrl', () => {
  it('returns null when the variable is missing or blank', () => {
    expect(getApiBaseUrl({})).toBeNull()
    expect(getApiBaseUrl({ VITE_API_URL: '  ' })).toBeNull()
  })

  it('trims and removes trailing slashes', () => {
    expect(getApiBaseUrl({ VITE_API_URL: ' https://api.example.com// ' })).toBe('https://api.example.com')
  })
})
