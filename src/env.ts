import { defineEnvVars } from '@sveltejs/kit/env'

/** Every variable is optional here; the code that needs one reports it when it is missing. */
const optional = { schema: (value: string | undefined) => value }
const optionalPublic = { ...optional, public: true }

/**
 * Every environment variable the app reads. SvelteKit leaves anything not listed here out of
 * `$env/dynamic/*`, so add new variables here as well as in `.env.example`.
 */
export const variables = defineEnvVars({
  PUBLIC_SUPABASE_URL: optionalPublic,
  PUBLIC_SUPABASE_ANON_KEY: optionalPublic,
  PUBLIC_AUTH0_DOMAIN: optionalPublic,
  PUBLIC_AUTH0_CLIENT_ID: optionalPublic,
  PUBLIC_SCRIMS_ENABLED: optionalPublic,

  SUPABASE_URL: optional,
  SUPABASE_SERVICE_ROLE_KEY: optional,
  AUTH0_CLIENT_SECRET: optional,
  AUTH_SESSION_SECRET: optional,
  SITE_URL: optional,
  VERCEL_PROJECT_PRODUCTION_URL: optional,
  CRON_SECRET: optional,
  SANDBOX: optional,
  HENRIKDEV_API_KEY: optional,
  HENRIKDEV_RATE_LIMIT: optional,

  DISCORD_BOT_TOKEN: optional,
  DISCORD_PUBLIC_KEY: optional,
  DISCORD_GUILD_ID: optional,
  DISCORD_SYNC_SECRET: optional,
  DISCORD_SCHEDULING_FORUM_ID: optional,
  DISCORD_SCRIMS_CHANNEL_ID: optional,
  DISCORD_SCRIMS_MOD_ROLE_IDS: optional,
  LOCAL_SCRIM_TEST_TOKEN: optional,
  LOCAL_SCRIM_TEST_GUILD: optional,
  LOCAL_SCRIM_TEST_CHANNEL: optional,

  // Read by name in src/lib/server/discord/config.ts, with or without the DISCORD_ prefix.
  DISCORD_DRY_RUN: optional,
  DISCORD_STREAM_PING_ROLE_ID: optional,
  DISCORD_ANNOUNCEMENTS_PING_ROLE_ID: optional,
  DISCORD_WEBHOOK_RESULTS: optional,
  DISCORD_WEBHOOK_SCHEDULING: optional,
  DISCORD_WEBHOOK_VODS: optional,
  DISCORD_WEBHOOK_TEAM_LOGOS: optional,
  DISCORD_WEBHOOK_TEAM_CREATION: optional,
  DISCORD_WEBHOOK_TEAM_UPDATES: optional,
  DISCORD_WEBHOOK_STREAMS: optional,
  DISCORD_WEBHOOK_PROD: optional,
  DISCORD_WEBHOOK_ANNOUNCEMENTS: optional,
  DISCORD_WEBHOOK_RATINGS: optional,
  DISCORD_WEBHOOK_CHANGELOG: optional,
  DISCORD_WEBHOOK_ARTICLES: optional,
  DISCORD_WEBHOOK_ADMIN: optional,
  DISCORD_WEBHOOK_ALERTS: optional,
  DRY_RUN: optional,
  STREAM_PING_ROLE_ID: optional,
  ANNOUNCEMENTS_PING_ROLE_ID: optional,
  WEBHOOK_RESULTS: optional,
  WEBHOOK_SCHEDULING: optional,
  WEBHOOK_VODS: optional,
  WEBHOOK_TEAM_LOGOS: optional,
  WEBHOOK_TEAM_CREATION: optional,
  WEBHOOK_TEAM_UPDATES: optional,
  WEBHOOK_STREAMS: optional,
  WEBHOOK_PROD: optional,
  WEBHOOK_ANNOUNCEMENTS: optional,
  WEBHOOK_RATINGS: optional,
  WEBHOOK_CHANGELOG: optional,
  WEBHOOK_ARTICLES: optional,
  WEBHOOK_ADMIN: optional,
  WEBHOOK_ALERTS: optional,
})
