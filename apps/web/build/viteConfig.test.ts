import { describe, expect, it } from 'vitest'
import config from '../vite.config'

describe('vite.config', () => {
  it('registers the version-file plugin so the build publishes version.json', () => {
    const names = (config.plugins ?? []).flat().map(plugin => (plugin as { name?: string } | null)?.name)

    expect(names).toContain('version-file')
  })
})
