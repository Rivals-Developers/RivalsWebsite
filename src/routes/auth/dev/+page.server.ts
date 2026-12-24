// Sign in as any profile in the local sandbox, without Discord.
import { error, redirect } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from './$types'
import { env } from '$env/dynamic/public'
import { isSandbox } from '#lib/server/auth/sandbox.ts'
import { SESSION_TTL_SECONDS, setSessionCookie } from '#lib/server/auth/session.ts'
import { toSameSitePath } from '#lib/server/same-site-path.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

export const load: PageServerLoad = async ({ url }) => {
  if (!isSandbox()) error(404)
  const { data, error: e } = await supabaseAdmin
    .from('profiles')
    .select('id, display_name, role, team_memberships(role, is_active, teams(name))')
    .order('role')
    .order('display_name')
  if (e) error(500, e.message)
  return {
    returnTo: toSameSitePath(url.searchParams.get('returnTo')) ?? '/',
    discordLogin: Boolean(env.PUBLIC_AUTH0_DOMAIN),
    profiles: data.map(({ id, display_name, role, team_memberships }) => {
      const active = team_memberships.find((m) => m.is_active)
      const team = active && [active.teams].flat()[0]?.name
      return {
        id,
        name: display_name ?? 'Unnamed',
        about: [role !== 'user' && role, active?.role, team].filter(Boolean).join(', '),
      }
    }),
  }
}

export const actions: Actions = {
  default: async ({ request, cookies }) => {
    if (!isSandbox()) error(404)
    const form = await request.formData()
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('auth0_sub, display_name, avatar_url, discord_username')
      .eq('id', String(form.get('id')))
      .maybeSingle()
    if (profileError) error(500, profileError.message)
    if (!profile) error(400, 'No such profile')
    await setSessionCookie(cookies, {
      sub: profile.auth0_sub,
      name: profile.display_name ?? undefined,
      picture: profile.avatar_url ?? undefined,
      discord_username: profile.discord_username ?? undefined,
      id_token: 'sandbox',
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
    })
    redirect(303, toSameSitePath(form.get('returnTo')) ?? '/')
  },
}
