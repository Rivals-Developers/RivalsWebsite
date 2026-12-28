import { dev } from '$app/env'
import { env } from '#lib/env-public.ts'

export const scrimsEnabled = () => dev || env.PUBLIC_SCRIMS_ENABLED === 'true'
