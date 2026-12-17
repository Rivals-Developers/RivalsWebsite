-- Drop unused `updated` column superseded by `updated_at` (used by set_updated_at trigger).
alter table public.scrim_requests
  drop column if exists updated;
