-- When the bot posted "your scrim starts soon" in a booked scrim's thread. The minute sync sets
-- it before posting, so two runs can't both ping. A column on an existing table: no new grants
-- needed.
alter table public.scrim_offers
  add column if not exists reminded_at timestamptz;
