import { dev } from '$app/env'
import { env } from '$env/dynamic/public'

export const scrimsEnabled = () => dev || env.PUBLIC_SCRIMS_ENABLED === 'true'
