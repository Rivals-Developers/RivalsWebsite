alter table public.scrim_requests
  add column if not exists updated_at timestamptz not null default now();
