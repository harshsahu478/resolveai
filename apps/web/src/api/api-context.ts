import { createContext, useContext } from 'react'
import type { ApiClient } from './client.ts'

/**
 * The API client is provided through React context, not imported as a singleton, so a test can
 * give a screen a client wired to a fake `fetch`.
 */
export const ApiContext = createContext<ApiClient | null>(null)

export function useApi(): ApiClient {
  const api = useContext(ApiContext)
  if (!api) throw new Error('useApi must be used inside <AppProviders>')
  return api
}
