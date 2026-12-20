import { useState } from 'react'
import { RouterProvider } from 'react-router/dom'
import { createAppApi } from './api/instance.ts'
import { createQueryClient } from './api/query-client.ts'
import { AppProviders } from './app-providers.tsx'
import { createAppRouter } from './routes/routes.tsx'

export default function App() {
  // Created once per mount: a client or router built during render would be replaced on every render.
  const [queryClient] = useState(createQueryClient)
  const [api] = useState(() => createAppApi(queryClient))
  const [router] = useState(createAppRouter)
  return (
    <AppProviders api={api} queryClient={queryClient}>
      <RouterProvider router={router} />
    </AppProviders>
  )
}
