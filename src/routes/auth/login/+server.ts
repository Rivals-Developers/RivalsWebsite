import { redirect } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { generateCodeVerifier, generateCodeChallenge, generateState } from '#lib/auth/pkce.ts'
import { env } from '$env/dynamic/public'
import { isSandbox } from '#lib/server/auth/sandbox.ts'
import { toSameSitePath } from '#lib/server/same-site-path.ts'

export const GET: RequestHandler = async ({ url, cookies }) => {
  const returnTo = toSameSitePath(url.searchParams.get('returnTo')) ?? '/'
  if (isSandbox() && !url.searchParams.has('discord'))
    redirect(303, `/auth/dev?returnTo=${encodeURIComponent(returnTo)}`)

  const verifier = generateCodeVerifier()
  const challenge = generateCodeChallenge(verifier)
  const state = generateState()

  // Store PKCE verifier and return URL in cookies
  cookies.set('pkce_verifier', verifier, {
    httpOnly: true,
    sameSite: 'lax',
    secure: true,
    path: '/',
    maxAge: 60 * 10, // 10 minutes
  })

  cookies.set('auth_state', state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: true,
    path: '/',
    maxAge: 60 * 10,
  })

  cookies.set('auth_return_to', returnTo, {
    httpOnly: true,
    sameSite: 'lax',
    secure: true,
    path: '/',
    maxAge: 60 * 10,
  })

  const authUrl = new URL(`https://${env.PUBLIC_AUTH0_DOMAIN}/authorize`)
  authUrl.searchParams.set('response_type', 'code')
  authUrl.searchParams.set('client_id', env.PUBLIC_AUTH0_CLIENT_ID!)
  authUrl.searchParams.set('redirect_uri', `${url.origin}/auth/callback`)
  authUrl.searchParams.set('scope', 'openid profile')
  authUrl.searchParams.set('code_challenge', challenge)
  authUrl.searchParams.set('code_challenge_method', 'S256')
  authUrl.searchParams.set('state', state)
  authUrl.searchParams.set('connection', 'discord') // Force Discord login only

  redirect(303, authUrl, { external: [authUrl.origin] })
}
