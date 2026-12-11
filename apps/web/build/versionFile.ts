import type { Plugin } from 'vite'

const FULL_SHA = /^[0-9a-f]{40}$/

/** The commit Vercel is building if it is a full lowercase SHA, otherwise "dev". */
export const resolveVersion = (env: Record<string, string | undefined>): string => {
  const sha = env.VERCEL_GIT_COMMIT_SHA
  return sha !== undefined && FULL_SHA.test(sha) ? sha : 'dev'
}

/** Emits `version.json` at the root of the build output so a release can verify the deployed commit. */
export const versionFile = (env: Record<string, string | undefined> = process.env): Plugin => ({
  name: 'version-file',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ version: resolveVersion(env) }) + '\n',
    })
  },
})
