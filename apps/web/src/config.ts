/** Base URL of the API (`VITE_API_URL`), without a trailing slash, or `null` when it is not configured (solo only). */
export function getApiBaseUrl(env: { VITE_API_URL?: string } = import.meta.env): string | null {
  const value = env.VITE_API_URL?.trim()
  if (!value) return null
  return value.replace(/\/+$/, '')
}
