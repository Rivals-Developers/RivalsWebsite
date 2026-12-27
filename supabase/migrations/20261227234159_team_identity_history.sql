-- Team identity history: what a team was called and looked like before it rebranded.
--
-- A team row belongs to one season. Changes to a row are recorded by a trigger, so
-- every way of editing a team is covered. A returning team gets a new row each season;
-- `continues_team_id` says which earlier row it is the same team as. Null means new.

create table if not exists public.team_identity_changes (
  id bigint generated always as identity primary key,
  team_id uuid not null references public.teams (id) on delete cascade,
  field text not null check (field in ('name', 'tag', 'logo')),
  -- For a logo these are object paths in the team-logos bucket.
  old_value text,
  new_value text,
  -- A typo fix or mis-upload, left out of the public history by an admin.
  hidden boolean not null default false,
  changed_at timestamptz not null default now()
);

create index if not exists team_identity_changes_team_idx
  on public.team_identity_changes (team_id, changed_at desc);

-- Server-only: the team page leaves hidden rows out.
alter table public.team_identity_changes enable row level security;
revoke all on table public.team_identity_changes from anon, authenticated;
grant select, insert, update, delete on public.team_identity_changes to service_role;

-- Security definer: `authenticated` may update teams under RLS but can't write here.
create or replace function public.record_team_identity_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.team_identity_changes (team_id, field, old_value, new_value)
  select new.id, c.field, c.old_value, c.new_value
  from (values
    ('name', old.name, new.name),
    ('tag', old.tag, new.tag),
    ('logo', old.logo_path, new.logo_path)
  ) as c (field, old_value, new_value)
  where c.old_value is distinct from c.new_value;
  return null;
end;
$$;

revoke all on function public.record_team_identity_change() from public, anon, authenticated;

-- Only approved teams: edits to a pending submission are not a rebrand.
drop trigger if exists teams_record_identity_change on public.teams;
create trigger teams_record_identity_change
  after update of name, tag, logo_path on public.teams
  for each row
  when (old.approval_status = 'approved')
  execute function public.record_team_identity_change();

alter table public.teams
  add column if not exists continues_team_id uuid
    references public.teams (id) on delete set null
    check (continues_team_id <> id);

-- One row can be continued only once, so a team's seasons form a single line.
create unique index if not exists teams_continues_team_unique
  on public.teams (continues_team_id) where continues_team_id is not null;
