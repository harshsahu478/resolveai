import { createBrowserRouter, type RouteObject } from 'react-router'
import { HomePage, NotFoundPage, PortalPage, RootLayout, StaffWorkspacePage } from './pages.tsx'

/**
 * The route model of ARCHITECTURE §5.2: staff under `/app/:orgSlug`, customers under
 * `/portal/:orgSlug`. Everything else is a 404 page. Only the placeholders exist so far.
 */
export const routes: RouteObject[] = [
  {
    path: '/',
    element: <RootLayout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'app/:orgSlug', element: <StaffWorkspacePage /> },
      { path: 'portal/:orgSlug', element: <PortalPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]

export const createAppRouter = () => createBrowserRouter(routes)
