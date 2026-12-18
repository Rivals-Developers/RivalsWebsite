import { dev } from '$app/environment'
import { error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { getValorantMapLookup, mapThumbFor } from '$lib/server/valorant/maps'

// Dev-only mockup of theme ideas (textures, banners, clipped corners, empty states).
export const load: PageServerLoad = async () => {
  if (!dev) error(404)
  const lookup = await getValorantMapLookup()
  return {
    banners: {
      scrims: mapThumbFor(lookup, 'Haven'),
      matches: mapThumbFor(lookup, 'Ascent'),
      leaderboard: mapThumbFor(lookup, 'Lotus'),
    },
  }
}
