-- Leftovers from an old scrim finder that no code uses. RLS was off while anon and authenticated
-- held full rights, so the public key could read and change them. service_role keeps its access.
do $$
declare
  tbl text;
begin
  foreach tbl in array array['public.scrim_slots', 'public.scrim_slot_claims'] loop
    -- Older local databases may lack these tables.
    if to_regclass(tbl) is not null then
      execute format('alter table %s enable row level security', tbl);
      execute format('revoke all on table %s from anon, authenticated', tbl);
    end if;
  end loop;
end $$;
