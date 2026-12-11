import { describe, expect, it } from 'vitest'
import { resolveVersion, versionFile } from './versionFile'

const SHA = 'b'.repeat(39) + '2'

describe('resolveVersion', () => {
  it('returns a valid Vercel commit SHA', () => {
    expect(resolveVersion({ VERCEL_GIT_COMMIT_SHA: SHA })).toBe(SHA)
  })

  it('returns "dev" when the variable is missing', () => {
    expect(resolveVersion({})).toBe('dev')
  })

  it.each(['abc123', 'B'.repeat(40), SHA + '0', ''])('returns "dev" for the invalid value "%s"', sha => {
    expect(resolveVersion({ VERCEL_GIT_COMMIT_SHA: sha })).toBe('dev')
  })
})

describe('versionFile plugin', () => {
  it('emits version.json as an asset', () => {
    const emitted: unknown[] = []
    const plugin = versionFile({ VERCEL_GIT_COMMIT_SHA: SHA })
    const hook = plugin.generateBundle as (this: { emitFile: (file: unknown) => void }) => void

    hook.call({ emitFile: file => emitted.push(file) })

    expect(emitted).toEqual([{ type: 'asset', fileName: 'version.json', source: `{"version":"${SHA}"}\n` }])
  })
})
