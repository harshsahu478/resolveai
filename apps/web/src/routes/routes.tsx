import { createBrowserRouter, type RouteObject } from 'react-router'
import { RedirectIfSignedIn, RequireSession } from '../auth/require-session.tsx'
import { SignInPage } from '../auth/sign-in-page.tsx'
import { SignUpPage } from '../auth/sign-up-page.tsx'
import { VerifyEmailPage } from '../auth/verify-email-page.tsx'
import { CreateOrganizationPage } from '../organizations/create-organization-page.tsx'
import { JoinOrganizationPage } from '../organizations/join-organization-page.tsx'
import { NewTicketPage } from '../portal/new-ticket-page.tsx'
import { PortalTicketPage } from '../portal/portal-ticket-page.tsx'
import { TicketDetailPage } from '../tickets/ticket-detail-page.tsx'
import { RequireMembership } from '../organizations/require-membership.tsx'
import { HomePage, NotFoundPage, PortalPage, RootLayout, StaffWorkspacePage } from './pages.tsx'

/**
 * The route model of ARCHITECTURE §5.2: staff under `/app/:orgSlug`, customers under
 * `/portal/:orgSlug`, both behind the session guard and a membership check (`RequireMembership`).
 * The chooser is the home page; creating and joining an organization are under `/organizations`. Sign-in and sign-up send a signed-in visitor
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
          { path: 'organizations/new', element: <CreateOrganizationPage /> },
          { path: 'organizations/join', element: <JoinOrganizationPage /> },
          {
            path: 'app/:orgSlug',
            element: <RequireMembership kind="staff" />,
            children: [
              { index: true, element: <StaffWorkspacePage /> },
              { path: 'tickets/:ticketId', element: <TicketDetailPage /> },
            ],
          },
          {
            path: 'portal/:orgSlug',
            element: <RequireMembership kind="customer" />,
            children: [
              { index: true, element: <PortalPage /> },
              { path: 'tickets/new', element: <NewTicketPage /> },
              { path: 'tickets/:ticketId', element: <PortalTicketPage /> },
            ],
          },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]

export const createAppRouter = () => createBrowserRouter(routes)
