import { createBrowserRouter, type RouteObject } from 'react-router'
import { RedirectIfSignedIn, RequireSession } from '../auth/require-session.tsx'
import { SignInPage } from '../auth/sign-in-page.tsx'
import { SignUpPage } from '../auth/sign-up-page.tsx'
import { VerifyEmailPage } from '../auth/verify-email-page.tsx'
import { HomePage, NotFoundPage, PortalPage, RootLayout, StaffWorkspacePage } from './pages.tsx'

/**
 * The route model of ARCHITECTURE §5.2: staff under `/app/:orgSlug`, customers under
 * `/portal/:orgSlug`, both behind the session guard. Sign-in and sign-up send a signed-in visitor
 * on. The email link lands on `/auth/verify-email` (see supabase/templates/confirmation.html).
 * Everything else is a 404 page.
 */
export const routes: RouteObject[] = [
  {
    path: '/',
    element: <RootLayout />,
    children: [
      { index: true, element: <HomePage /> },
      {
        element: <RedirectIfSignedIn />,
        children: [
          { path: 'sign-in', element: <SignInPage /> },
          { path: 'sign-up', element: <SignUpPage /> },
        ],
      },
      { path: 'auth/verify-email', element: <VerifyEmailPage /> },
      {
        element: <RequireSession />,
        children: [
          { path: 'app/:orgSlug', element: <StaffWorkspacePage /> },
          { path: 'portal/:orgSlug', element: <PortalPage /> },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]

export const createAppRouter = () => createBrowserRouter(routes)
