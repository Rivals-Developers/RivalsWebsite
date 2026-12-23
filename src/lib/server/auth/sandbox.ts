import { dev } from '$app/environment'
import { env } from '$env/dynamic/private'

/** True only under `npm run sandbox`. `dev` is false in every build, so this can't be on in production. */
export const isSandbox = () => dev && env.SANDBOX === 'true'
