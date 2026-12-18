-- Which layout a scrim thread's first message (the bot's prompt with its buttons) was last
-- written with. The minute sync re-edits any open thread whose prompt is behind, so a new
-- button (like "Call a mod") reaches threads that were already open. A column on an existing
-- table: no new grants needed.
alter table public.scrim_offers
  add column if not exists discord_prompt_version integer not null default 0;
