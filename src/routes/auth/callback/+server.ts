import { redirect } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { setSessionCookie, SESSION_TTL_SECONDS } from '#lib/server/auth/session.ts'
import { createClient } from '@supabase/supabase-js'
import { env as publicEnv } from '$env/dynamic/public'
import { env } from '$env/dynamic/private'
import { runInBackground } from '#lib/server/background.ts'
import { claimRelinkAfterProfileUpdate } from '#lib/server/players/claim-relink.ts'
import { saveLoginUsername } from '#lib/server/players/discord-names.ts'
import { hasLinkedRiotAccount } from '#lib/server/players/riot-accounts.ts'
import { toSameSitePath } from '#lib/server/same-site-path.ts'

export const GET: RequestHandler = async ({ url, cookies }) => {
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const error = url.searchParams.get('error')

  if (error) {
    console.error('Auth0 error:', error, url.searchParams.get('error_description'))
    redirect(303, '/?error=auth_failed')
  }

  const storedState = cookies.get('auth_state')
  const verifier = cookies.get('pkce_verifier')
  const returnTo = toSameSitePath(cookies.get('auth_return_to')) ?? '/'

  // Clean up auth cookies
  cookies.delete('auth_state', { path: '/' })
  cookies.delete('pkce_verifier', { path: '/' })
  cookies.delete('auth_return_to', { path: '/' })

  if (!code || !state || state !== storedState || !verifier) {
    redirect(303, '/?error=invalid_state')
  }

  // Exchange code for tokens
  let tokenResponse: Response
  try {
    tokenResponse = await fetch(`https://${publicEnv.PUBLIC_AUTH0_DOMAIN}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: publicEnv.PUBLIC_AUTH0_CLIENT_ID,
        client_secret: env.AUTH0_CLIENT_SECRET,
        code,
        redirect_uri: `${url.origin}/auth/callback`,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(8_000),
    })
  } catch (err) {
    console.error('Token exchange failed:', err)
    redirect(303, '/?error=token_exchange_failed')
  }

  if (!tokenResponse.ok) {
    console.error('Token exchange failed:', await tokenResponse.text())
    redirect(303, '/?error=token_exchange_failed')
  }

  const tokens = await tokenResponse.json()

  // Get user info from Auth0
  let userInfoResponse: Response
  try {
    userInfoResponse = await fetch(`https://${publicEnv.PUBLIC_AUTH0_DOMAIN}/userinfo`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(8_000),
    })
  } catch (err) {
    console.error('User info failed:', err)
    redirect(303, '/?error=userinfo_failed')
  }

  if (!userInfoResponse.ok) {
    console.error('User info failed:', await userInfoResponse.text())
    redirect(303, '/?error=userinfo_failed')
  }

  const userInfo = await userInfoResponse.json()

  // Auth0 namespaces the connection in the subject, e.g. "oauth2|discord|123".
  // When the user signed in through Discord, their Discord username is the
  // nickname claim — carry it so forms can pre-fill it.
  const isDiscordLogin = String(userInfo.sub ?? '')
    .toLowerCase()
    .includes('discord')
  const discordUsername = isDiscordLogin
    ? ((userInfo.nickname || userInfo.preferred_username || userInfo.name) ?? undefined)
    : undefined
  // The Discord user id is the last segment of the subject.
  const discordId = isDiscordLogin
    ? String(userInfo.sub).split('|').pop()?.trim() || undefined
    : undefined
  // Discord identity lives on the profile, so lookups by Discord never depend
  // on the session. The username of an existing profile is refreshed below.
  const discordFields = isDiscordLogin ? { discord_id: discordId ?? null } : {}

  // Set session cookie — Auth0 tokens are only used during login above, so
  // keep them out of the cookie to stay well below the 4 KB browser limit.
  await setSessionCookie(cookies, {
    sub: userInfo.sub,
    name: userInfo.name || userInfo.nickname,
    picture: userInfo.picture,
    discord_username: discordUsername,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  })

  // Sync profile to Supabase using service role (bypasses RLS)
  const supabaseAdmin = createClient(publicEnv.PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!)

  // Never overwrite display_name on login: it is the player's chosen site
  // name (defaulting to their Riot name), not the Discord username. Only the
  // insert below seeds it from Discord for brand-new profiles.
  const { data: existing, error: updateError } = await supabaseAdmin
    .from('profiles')
    .update({
      avatar_url: userInfo.picture ?? null,
      ...discordFields,
    })
    .eq('auth0_sub', userInfo.sub)
    .select('id')
    .maybeSingle()

  let profileId = existing?.id as string | undefined
  if (updateError) {
    // The refresh failed, but the profile is probably there: find it as it is.
    console.error('Failed to update profile during login:', updateError)
    const { data } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('auth0_sub', userInfo.sub)
      .maybeSingle()
    profileId = data?.id
  } else if (!profileId) {
    const { data: created, error: insertError } = await supabaseAdmin
      .from('profiles')
      .insert({
        auth0_sub: userInfo.sub,
        display_name: userInfo.name ?? userInfo.nickname ?? null,
        avatar_url: userInfo.picture ?? null,
        ...discordFields,
        ...(discordUsername ? { discord_username: discordUsername } : {}),
      })
      .select('id')
      .maybeSingle()
    if (insertError) console.error('Failed to create profile during login:', insertError)
    profileId = created?.id
  }

  if (profileId) {
    const id = profileId
    // A renamed player's signups follow the new name.
    if (existing && discordUsername)
      runInBackground('Saving Discord username during login', () =>
        saveLoginUsername(id, discordUsername)
      )

    // Links roster spots and match stats to the player. It rebuilds every match
    // they played, so the login redirect must not wait for it.
    runInBackground('Relinking player during login', () => claimRelinkAfterProfileUpdate(id))

    // No PUUID-linked Riot account yet: ask for the full Riot ID first, then
    // carry on to wherever they were headed.
    let linked = true
    try {
      linked = await hasLinkedRiotAccount(id)
    } catch (err) {
      console.warn('Failed to check Riot account link during login:', err)
    }
    if (!linked) redirect(303, `/account?returnTo=${encodeURIComponent(returnTo)}`)
  }

  redirect(303, returnTo)
}
