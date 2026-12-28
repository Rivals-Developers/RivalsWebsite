-- Invented data for a local sandbox. No real players. Sign in as anyone here at /auth/dev.
-- Runs after every migration, so a migration that changes these tables may need a change here.

-- Fixed ids, so links to seeded pages survive a reset. Kinds: 1 profile, 2 team, 3 match, 4 map, 5 other.
create function pg_temp.sid(kind int, n int) returns uuid language sql immutable as
$$ select format('00000000-000%s-4000-8000-%s', kind, lpad(n::text, 12, '0'))::uuid $$;

-- 1-20 are rostered, five to a team, captains first. 21-24 have no team.
insert into profiles (id, auth0_sub, display_name, role, discord_id, discord_username)
select pg_temp.sid(1, n), 'sandbox|' || n, name, role, (900000000000000000 + n)::text, 'sandbox_' || lower(name)
from (
  select n::int, name,
    case name when 'Admin' then 'admin' when 'Writer' then 'writer' else 'user' end as role
  from unnest(array[
    'Ash', 'Birch', 'Cedar', 'Dogwood', 'Elm',
    'Falcon', 'Goshawk', 'Heron', 'Ibis', 'Jay',
    'Kelvin', 'Lumen', 'Meter', 'Newton', 'Ohm',
    'Poppy', 'Quince', 'Rose', 'Sage', 'Thistle',
    'Admin', 'Writer', 'Rookie', 'Newcomer'
  ]) with ordinality as names (name, n)
) people;

-- Newcomer has no Riot account, so the linking flow can be tested.
insert into riot_accounts (profile_id, riot_name, riot_tag, puuid, is_primary, verified_at, rank)
select id, display_name, 'SBX', 'sandbox-puuid-' || id, true, now(), 'Diamond 2'
from profiles where display_name <> 'Newcomer';

insert into seasons (id, code, name, starts_on, ends_on, is_active, signups_open, calculator_opens_at, metadata)
values (
  pg_temp.sid(5, 1), 'sandbox', 'Sandbox Season', current_date - 28, current_date + 28, true, true, now(),
  jsonb_build_object(
    'map_pool', jsonb_build_array('Ascent', 'Bind', 'Haven', 'Icebox', 'Lotus', 'Split', 'Sunset'),
    'map_pool_mode', 'custom',
    'groups', jsonb_build_array('Group A'),
    'schedule', jsonb_build_object(
      'weekEndDay', 0,
      'stages', jsonb_build_object(
        'regular', jsonb_build_object('startsOn', current_date - 28, 'endsOn', current_date + 13),
        'playoffs', jsonb_build_object('startsOn', current_date + 14, 'endsOn', current_date + 28)
      )
    )
  )
);

insert into teams (id, name, tag, status, approval_status, approved_at, season_id, metadata)
select pg_temp.sid(2, n::int), name, tag, 'active', 'approved', now(), pg_temp.sid(5, 1),
  jsonb_build_object('group', 'Group A')
from unnest(array['Timber', 'Raptors', 'Units', 'Garden'], array['TMB', 'RAP', 'UNT', 'GDN'])
  with ordinality as t (name, tag, n);

insert into team_memberships (team_id, profile_id, player_name, puuid, role, joined_at)
select pg_temp.sid(2, (n - 1) / 5 + 1), p.id, p.display_name, 'sandbox-puuid-' || p.id,
  case when n % 5 = 1 then 'captain' else 'player' end, current_date - 28
from generate_series(1, 20) n
join profiles p on p.id = pg_temp.sid(1, n);

-- Announced in Discord: once a season starts, public pages hide teams that are not.
insert into team_roster_announcements (team_id, kind) select id, 'initial' from teams;

-- Four played matches (the lower-numbered team wins 2-1), one tomorrow, one next week.
-- All at 8 PM Central, a normal match night, whatever time the sandbox was built.
insert into matches (
  id, season_id, stage, status, approval_status, approved_at, best_of, scheduled_at, started_at,
  ended_at, team_a_id, team_b_id, winner_team_id, team_a_score, team_b_score
)
select pg_temp.sid(3, n), pg_temp.sid(5, 1), 'regular',
  case when played then 'completed' else 'scheduled' end, 'approved', now(), 3, at,
  case when played then at end, case when played then at + interval '2 hours' end,
  pg_temp.sid(2, a), pg_temp.sid(2, b), case when played then pg_temp.sid(2, a) end,
  case when played then 2 else 0 end, case when played then 1 else 0 end
from (
  select n, a, b, days < 0 as played,
    ((now() at time zone 'America/Chicago')::date + days + time '20:00') at time zone 'America/Chicago' as at
  from (values (1, 1, 2, -21), (2, 3, 4, -20), (3, 1, 3, -14), (4, 2, 4, -13), (5, 1, 4, 1), (6, 2, 3, 7))
    as v (n, a, b, days)
) m;

insert into match_maps (id, match_id, map_order, map_name, team_a_rounds, team_b_rounds)
select pg_temp.sid(4, m * 10 + o), pg_temp.sid(3, m), o, (array['Ascent', 'Bind', 'Haven'])[o],
  case o when 2 then 6 + m else 13 end, case o when 2 then 13 else 4 + m end
from generate_series(1, 4) m, generate_series(1, 3) o;

insert into player_match_map_stats (
  match_map_id, match_id, profile_id, team_id, player_name, puuid, agents, games, games_won,
  games_lost, rounds, rounds_won, rounds_lost, kills, deaths, assists, acs, kd, adr, kast_pct,
  hs_pct, fk, fd, plants, defuses, mk_2k, mk_3k, mk_4k, mk_5k, clutches_won, clutches_attempted
)
select map_id, match_id, profile_id, team_id, player_name, puuid, agent, 1, won::int, (not won)::int,
  own + other, own, other, k, d, k / 3, 120 + k * 6, round(k::numeric / d, 2), 80 + k * 3, 65 + k,
  18 + k % 12, k % 5, d % 4, k % 3, d % 2, k / 5, k / 9, k / 16, 0, k % 2, 1 + k % 2
from (
  select mm.id as map_id, m.id as match_id, tm.profile_id, tm.team_id, tm.player_name, tm.puuid,
    (array['Jett', 'Sova', 'Omen', 'Killjoy', 'Raze'])[(tm.id % 5 + 1)::int] as agent,
    s.own, s.other, s.own > s.other as won,
    (9 + (tm.id * 7 + mm.map_order * 5) % 14)::int as k,
    (10 + (tm.id * 3 + mm.map_order) % 8)::int as d
  from match_maps mm
  join matches m on m.id = mm.match_id
  join team_memberships tm on tm.team_id in (m.team_a_id, m.team_b_id)
  cross join lateral (
    select case when tm.team_id = m.team_a_id then mm.team_a_rounds else mm.team_b_rounds end::int as own,
      case when tm.team_id = m.team_a_id then mm.team_b_rounds else mm.team_a_rounds end::int as other
  ) s
) line;

-- The /stats page reads batches. This one refills itself when a match is imported.
insert into stat_import_batches (
  id, uploaded_by_profile_id, approved_by_profile_id, approved_at, season_id, source_filename,
  display_name, import_kind, section, status, dry_run, row_count, accepted_count, metadata
)
values (
  pg_temp.sid(5, 2), pg_temp.sid(1, 21), pg_temp.sid(1, 21), now(), pg_temp.sid(5, 1),
  'generated-from-matches', 'Sandbox Regular Season', 'aggregate', 'regular', 'applied', false, 20, 20,
  jsonb_build_object(
    'import_type', 'rivals_group_stats', 'display_name', 'Sandbox Regular Season',
    'generated_from_matches', true, 'auto_refresh', true, 'source_season_id', pg_temp.sid(5, 1),
    'source_stages', jsonb_build_array('regular'),
    'source_match_ids', (select jsonb_agg(id) from matches where status = 'completed')
  )
);
update seasons set metadata = metadata || jsonb_build_object('stat_batches', jsonb_build_array(pg_temp.sid(5, 2)));

insert into rivals_group_stats (
  import_batch_id, imported_by_profile_id, profile_id, player_name, agents, games, games_won,
  games_lost, rounds, rounds_won, rounds_lost, kills, deaths, assists, acs, kd, adr, kast_pct, hs_pct,
  fk, fd, plants, defuses, kpg, dpg, apg, kpr, dpr, apr, fkpg, fdpg, plants_per_game,
  defuses_per_game, mk_2k, mk_3k, mk_4k, mk_5k, clutches_won, clutches_attempted
)
select pg_temp.sid(5, 2), pg_temp.sid(1, 21), profile_id, player_name, min(agents), count(*), sum(games_won),
  sum(games_lost), sum(rounds), sum(rounds_won), sum(rounds_lost), sum(kills), sum(deaths), sum(assists),
  avg(acs), sum(kills)::float / sum(deaths), avg(adr), avg(kast_pct), avg(hs_pct),
  sum(fk), sum(fd), sum(plants), sum(defuses), avg(kills), avg(deaths), avg(assists),
  sum(kills)::float / sum(rounds), sum(deaths)::float / sum(rounds), sum(assists)::float / sum(rounds),
  avg(fk), avg(fd), avg(plants), avg(defuses), sum(mk_2k), sum(mk_3k), sum(mk_4k), sum(mk_5k),
  sum(clutches_won), sum(clutches_attempted)
from player_match_map_stats group by profile_id, player_name;

-- The table on /leaderboard. The app recalculates it whenever a match result is saved.
insert into stat_import_batches (
  id, uploaded_by_profile_id, approved_by_profile_id, approved_at, season_id, source_filename,
  display_name, import_kind, status, dry_run, row_count, accepted_count, metadata
)
values (
  pg_temp.sid(5, 3), pg_temp.sid(1, 21), pg_temp.sid(1, 21), now(), pg_temp.sid(5, 1),
  'computed-from-matches', 'Standings', 'aggregate', 'applied', false, 4, 4,
  jsonb_build_object(
    'import_type', 'leaderboard_entries', 'source', 'computed_from_matches', 'display_name', 'Standings',
    'split', 'computed', 'as_of_date', current_date, 'season_name', 'Sandbox Season', 'match_count', 4
  )
);

insert into leaderboard_entries (
  season_id, split, team_id, import_batch_id, matches_played, wins, losses, map_wins, map_losses,
  round_wins, round_losses, round_diff, points, tiebreaker_score, rank, metadata
)
select pg_temp.sid(5, 1), 'computed', team_id, pg_temp.sid(5, 3), 2, wins, 2 - wins, maps, 6 - maps,
  won, lost, won - lost, wins, won - lost, rank() over (order by wins desc, won - lost desc),
  jsonb_build_object('source', 'computed_from_matches', 'group', 'Group A', 'points_exact', wins)
from (
  select team_id, (count(*) filter (where won > lost and map_order = 3))::int as wins,
    (count(*) filter (where won > lost))::int as maps, sum(won)::int as won, sum(lost)::int as lost
  from (
    select m.team_a_id as team_id, map_order, team_a_rounds as won, team_b_rounds as lost
    from match_maps mm join matches m on m.id = mm.match_id
    union all
    select m.team_b_id, map_order, team_b_rounds, team_a_rounds
    from match_maps mm join matches m on m.id = mm.match_id
  ) sides
  group by team_id
) totals;

insert into player_signups (profile_id, season_id, discord_handle, current_rank, peak_rank, computed_value, status)
values (pg_temp.sid(1, 23), pg_temp.sid(5, 1), 'sandbox_rookie', 'Diamond 2', 'Ascendant 1', 50, 'pending');

insert into articles (slug, title, summary, body, status, author_profile_id, published_at)
values
  ('week-one-recap', 'Week one recap', 'Timber and Units take the opening series.',
   'Both opening series went to three maps.', 'published', pg_temp.sid(1, 22), now() - interval '14 days'),
  ('playoff-preview', 'Playoff preview', 'An unpublished draft.', 'To be written.', 'draft', pg_temp.sid(1, 22), null);

insert into scrim_requests (team_id, created_by, window_start, window_end, map_count, maps, note)
select pg_temp.sid(2, 2), pg_temp.sid(1, 6), at, at + interval '3 hours', 2, array['Ascent', 'Bind'], 'Any server.'
from (select date_trunc('hour', now()) + interval '2 days' as at) t;

-- Rivalsdle needs 10 career maps to pick a player, which nobody here has. A run of days with
-- made-up clue values instead: each day's answer is the next rostered player.
insert into rivalsdle_puzzles (day, number, answer_id, players)
select (now() at time zone 'America/Chicago')::date - 5 + d, d + 1, pg_temp.sid(1, d % 20 + 1), pool.players
from generate_series(0, 90) d, (
  select jsonb_agg(jsonb_build_object(
    'id', p.id, 'name', p.display_name,
    'team', jsonb_build_object('name', t.name, 'tag', t.tag, 'logo', null),
    'teamIds', jsonb_build_array(t.id),
    'agents', jsonb_build_array(
      (array['Jett', 'Sova', 'Omen', 'Killjoy', 'Raze', 'Skye', 'Viper'])[n % 7 + 1],
      (array['Sova', 'Omen', 'Killjoy', 'Raze', 'Skye', 'Viper', 'Jett'])[n % 7 + 1]
    ),
    'rank', (array['Diamond 2', 'Ascendant 1', 'Ascendant 3', 'Immortal 1', 'Immortal 3', 'Radiant'])[n % 6 + 1],
    'season', n % 5 + 1, 'acs', 150 + n * 7 % 110, 'finish', n * 3 % 5 + 1
  )) as players
  from generate_series(1, 20) n
  join profiles p on p.id = pg_temp.sid(1, n)
  join teams t on t.id = pg_temp.sid(2, (n - 1) / 5 + 1)
) pool;

-- Ash has solved every day so far, Falcon missed one, Kelvin only played once.
insert into rivalsdle_games (day, profile_id, guesses, solved)
select z.day, player, case when solved then array[pg_temp.sid(1, 20), z.answer_id]
  else array(select pg_temp.sid(1, n) from generate_series(13, 18) n) end, solved
from rivalsdle_puzzles z
cross join (select (now() at time zone 'America/Chicago')::date as today) ct
join (values (0, 1, true), (1, 1, true), (2, 1, true), (3, 1, true), (4, 1, true),
  (1, 6, true), (2, 6, false), (3, 6, true), (2, 11, true)) as g (back, who, solved)
  on z.day = ct.today - 1 - g.back
cross join lateral (select pg_temp.sid(1, g.who) as player) p
where z.day < ct.today;
