import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, type InitialEntry } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { createAppApi } from '../api/instance.ts'
import { createQueryClient } from '../api/query-client.ts'
import { AppProviders } from '../app-providers.tsx'
import { routes } from '../routes/routes.tsx'
import type { FakeApi } from './fake-api.ts'

/**
 * Renders the real route table with the same `RouterProvider` as the app (`react-router/dom`: only that one
 * honours the `flushSync` option that sign-out uses) and the real providers and a client wired to a fake `fetch`.
 * Queries do not retry, so an outage test does not wait for back-off.
 */
export function renderApp(entry: InitialEntry, fake: FakeApi) {
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ ...queryClient.getDefaultOptions(), queries: { retry: false, staleTime: 30_000 } })
  const api = createAppApi(queryClient, fake.fetch)
  const router = createMemoryRouter(routes, { initialEntries: [entry] })
  const user = userEvent.setup()
  const view = render(
    <AppProviders api={api} queryClient={queryClient}>
      <RouterProvider router={router} />
    </AppProviders>,
  )
  return { ...view, router, queryClient, api, user }
}
