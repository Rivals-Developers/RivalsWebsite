-- An admin's say on whether a player counts toward the Immortal-level limit:
-- null follows the rule (peak or performance), true always counts, false never.

alter table public.player_signups
  add column if not exists high_cap_override boolean;
