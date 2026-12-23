import type { AdminMatch, AdminSeason, AdminUser, TeamQueueEntry } from './types'

type DashboardUsersResult = { users: AdminUser[] }
type DashboardSeasonsResult = { seasons: AdminSeason[] }
type DashboardTeamsResult = { queue: TeamQueueEntry[]; approved: TeamQueueEntry[] }
type DashboardMatchesResult = { matches: AdminMatch[] }

type JsonRequestOptions = {
  method?: string
  body?: unknown
  headers?: HeadersInit
  fallbackMessage: string
  includeHttpStatusInError?: boolean
}

type FormRequestOptions = {
  method: string
  body: FormData
  fallbackMessage: string
  includeHttpStatusInError?: boolean
}

function messageFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const candidate = (payload as { message?: unknown }).message
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null
}

async function parsePayload(response: Response): Promise<unknown> {
  try {
    return await response.clone().json()
  } catch {
    const text = await response.text().catch(() => '')
    return text ? { message: text } : {}
  }
}

function fallbackErrorMessage(
  payload: unknown,
  response: Response,
  fallbackMessage: string,
  includeHttpStatusInError: boolean
): string {
  const responseMessage = messageFromPayload(payload)
  if (responseMessage) return responseMessage
  if (includeHttpStatusInError) return `${fallbackMessage} (HTTP ${response.status})`
  return fallbackMessage
}

/** A failed admin request, carrying the HTTP status and response body. */
export class AdminRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload: unknown
  ) {
    super(message)
    this.name = 'AdminRequestError'
  }
}

export async function adminJsonRequest<T>(
  input: string,
  {
    method = 'GET',
    body,
    headers,
    fallbackMessage,
    includeHttpStatusInError = false,
  }: JsonRequestOptions
): Promise<T> {
  const requestHeaders =
    body === undefined ? headers : { 'Content-Type': 'application/json', ...(headers ?? {}) }
  const response = await globalThis.fetch(input, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = await parsePayload(response)

  if (!response.ok) {
    throw new AdminRequestError(
      fallbackErrorMessage(payload, response, fallbackMessage, includeHttpStatusInError),
      response.status,
      payload
    )
  }

  return payload as T
}

export async function adminFormRequest<T>(
  input: string,
  { method, body, fallbackMessage, includeHttpStatusInError = false }: FormRequestOptions
): Promise<T> {
  const response = await globalThis.fetch(input, {
    method,
    body,
  })
  const payload = await parsePayload(response)

  if (!response.ok) {
    throw new Error(
      fallbackErrorMessage(payload, response, fallbackMessage, includeHttpStatusInError)
    )
  }

  return payload as T
}

export async function fetchAdminDashboardData(options?: {
  seasonId?: string | null
  /** False skips the user list, for when no tab that needs it has been opened. */
  includeUsers?: boolean
}): Promise<{
  /** Null when skipped. */
  users: AdminUser[] | null
  seasons: AdminSeason[]
  queue: TeamQueueEntry[]
  approved: TeamQueueEntry[]
  seasonTeams: TeamQueueEntry[]
  matches: AdminMatch[]
}> {
  const matchesUrl = options?.seasonId
    ? `/api/admin/matches?seasonId=${encodeURIComponent(options.seasonId)}`
    : '/api/admin/matches'

  const teamsUrl = options?.seasonId
    ? `/api/admin/teams?seasonId=${encodeURIComponent(options.seasonId)}`
    : '/api/admin/teams'

  // The Seasons tab's per-season pickers need every approved team, not just the
  // selected season's. Unscoped already returns all of them, so the extra
  // request only goes out when a season filter is actually applied.
  const allTeamsRequest = options?.seasonId
    ? adminJsonRequest<DashboardTeamsResult>('/api/admin/teams', {
        fallbackMessage: 'Failed to fetch teams',
      })
    : null

  const [usersResult, seasonsResult, teamsResult, matchesResult, allTeamsResult] =
    await Promise.all([
      options?.includeUsers === false
        ? null
        : adminJsonRequest<DashboardUsersResult>('/api/admin/users', {
            fallbackMessage: 'Failed to fetch users',
          }),
      adminJsonRequest<DashboardSeasonsResult>('/api/admin/seasons', {
        fallbackMessage: 'Failed to fetch seasons',
      }),
      adminJsonRequest<DashboardTeamsResult>(teamsUrl, {
        fallbackMessage: 'Failed to fetch teams',
      }),
      adminJsonRequest<DashboardMatchesResult>(matchesUrl, {
        fallbackMessage: 'Failed to fetch matches',
      }),
      allTeamsRequest,
    ])

  return {
    users: usersResult?.users ?? null,
    seasons: seasonsResult.seasons,
    queue: teamsResult.queue,
    approved: teamsResult.approved,
    seasonTeams: (allTeamsResult ?? teamsResult).approved,
    matches: matchesResult.matches,
  }
}

export const adminDashboardFetchAdapter = {
  json: adminJsonRequest,
  form: adminFormRequest,
  fetchDashboardData: fetchAdminDashboardData,
}
