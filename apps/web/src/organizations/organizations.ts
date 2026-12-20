// The caller's organizations and the calls that change them (FE-4; PRD TEN-8, J1, CUS-1).
//
// Cache rules: the list is `['organizations']`; everything about one organization is under
// `['org', slug, …]`, so no tenant data is ever shown under another slug. Sign-out already removes
// every query but the session (`endSession`). Creating or joining invalidates the list, so the
// chooser never shows a stale one. Nothing here touches browser storage.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  CreatedOrganizationResponse,
  CreateOrganizationRequest,
  MembershipEntry,
  PortalRegistrationResponse,
  TenantContextResponse,
} from '@resolveai/validation'
import { useOutletContext } from 'react-router'
import { useApi } from '../api/api-context.ts'

export const ORGANIZATIONS_KEY = ['organizations'] as const

export type TenantKind = 'staff' | 'customer'

const AREA: Record<TenantKind, 'app' | 'portal'> = { staff: 'app', customer: 'portal' }

/** The route prefix for a kind of membership: staff work under `/app`, customers under `/portal`. */
export const tenantPath = (kind: TenantKind, slug: string): string => `/${AREA[kind]}/${slug}`

export const tenantContextKey = (kind: TenantKind, slug: string) => ['org', slug, kind, 'context'] as const

export function useOrganizations() {
  const api = useApi()
  return useQuery({
    queryKey: ORGANIZATIONS_KEY,
    queryFn: ({ signal }) => api.get<MembershipEntry[]>('/organizations', { signal }),
  })
}

export function useCreateOrganization() {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: CreateOrganizationRequest) => api.post<CreatedOrganizationResponse>('/organizations', body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_KEY }),
  })
}

export function useJoinOrganization() {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (slug: string) =>
      api.post<PortalRegistrationResponse>(`/portal/${encodeURIComponent(slug)}/registration`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_KEY }),
  })
}

/** `GET /app/:slug/context` or `/portal/:slug/context`: proves the membership and names the organization. */
export function useTenantContext(kind: TenantKind, slug: string) {
  const api = useApi()
  return useQuery({
    queryKey: tenantContextKey(kind, slug),
    queryFn: ({ signal }) =>
      api.get<TenantContextResponse>(`${tenantPath(kind, encodeURIComponent(slug))}/context`, { signal }),
  })
}

/** The verified organization and role, for a page below `RequireMembership`. */
export const useTenant = () => useOutletContext<TenantContextResponse>()
