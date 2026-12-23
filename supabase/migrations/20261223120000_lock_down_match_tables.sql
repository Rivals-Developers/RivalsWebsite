-- These tables had RLS off while anon and authenticated held full rights, so the public key
-- could change match results. Only the server reads or writes them, through service_role.
alter table public.match_maps enable row level security;
alter table public.match_streams enable row level security;
alter table public.player_match_map_stats enable row level security;

revoke all on table public.match_maps, public.match_streams, public.player_match_map_stats
  from anon, authenticated;
revoke all on sequence public.player_match_map_stats_id_seq from anon, authenticated;
