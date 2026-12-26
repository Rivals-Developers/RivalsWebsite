import { error } from '@sveltejs/kit'
import { profileRoleCache } from '#lib/server/cache.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type AuthUser = {
  sub: string
  role?: string
}

export async function requireProfile(user: AuthUser | null) {
  if (!user) {
    throw error(401, 'You must be logged in')
  }

  const cached = profileRoleCache.get(user.sub)
  if (cached?.id && cached.display_name !== undefined) {
    return { id: cached.id, role: cached.role, display_name: cached.display_name }
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id, role, display_name')
    .eq('auth0_sub', user.sub)
    .single()

  if (profileError || !profile) {
    throw error(403, 'Profile not found')
  }

  const resolved = {
    id: profile.id as string,
    role: profile.role as string,
    display_name: (profile.display_name as string | null) ?? null,
  }
  profileRoleCache.set(user.sub, resolved)
  return resolved
}

export async function requireAdmin(user: AuthUser | null) {
  const profile = await requireProfile(user)
  if (profile.role !== 'admin') {
    throw error(403, 'Administrator privileges required')
  }
  return profile
}

/** Writers publish articles; admins can do everything a writer can. */
export function canWrite(role: string | null | undefined) {
  return role === 'writer' || role === 'admin'
}

export async function requireWriter(user: AuthUser | null) {
  const profile = await requireProfile(user)
  if (!canWrite(profile.role)) {
    throw error(403, 'Writer privileges required')
  }
  return profile
}

export function isRestrictedRole(role: string | null | undefined) {
  return role === 'restricted' || role === 'banned'
}

export function assertCanParticipate(profile: { role?: string | null }) {
  if (profile.role !== 'admin' && isRestrictedRole(profile.role)) {
    throw error(403, 'Your account is restricted and cannot participate.')
  }
}
