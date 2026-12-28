-- Stats tables keep a gapless 1, 2, 3… order. Giving one a number inserts it there and moves the
-- rest down; deleting one, or blanking its number, closes the gap. Unnumbered tables stay blank.

-- Close the gaps and ties there are now. Nothing changes places: same order as the admin list.
update public.stat_import_batches b
  set sort_order = ranked.position
  from (
    select id, row_number() over (order by sort_order, created_at desc, id) as position
    from public.stat_import_batches
    where sort_order is not null and metadata->>'import_type' = 'rivals_group_stats'
  ) ranked
  where b.id = ranked.id and b.sort_order <> ranked.position;

create function public.renumber_stat_batches()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_id uuid;
  v_target integer;
begin
  if tg_op = 'UPDATE' and new.sort_order is not distinct from old.sort_order then
    return null;
  end if;
  if tg_op = 'DELETE' then
    if old.sort_order is null or old.metadata->>'import_type' is distinct from 'rivals_group_stats' then
      return null;
    end if;
  else
    if new.metadata->>'import_type' is distinct from 'rivals_group_stats'
      or (tg_op = 'INSERT' and new.sort_order is null) then
      return null;
    end if;
    v_id := new.id;
    v_target := new.sort_order;
  end if;

  -- Two changes at once take turns, so they can't hand out the same number.
  perform pg_advisory_xact_lock(hashtext('stat_import_batches.sort_order'));

  if v_target is not null then
    select least(greatest(v_target, 1), count(*) + 1) into v_target
    from public.stat_import_batches
    where sort_order is not null
      and metadata->>'import_type' = 'rivals_group_stats'
      and id <> v_id;
  end if;

  update public.stat_import_batches b
    set sort_order = wanted.position
    from (
      select id, case when position >= v_target then position + 1 else position end as position
      from (
        select id, row_number() over (order by sort_order, created_at desc, id) as position
        from public.stat_import_batches
        where sort_order is not null
          and metadata->>'import_type' = 'rivals_group_stats'
          and id is distinct from v_id
      ) others
      union all
      select v_id, v_target where v_target is not null
    ) wanted
    where b.id = wanted.id and b.sort_order <> wanted.position;
  return null;
end;
$$;

revoke all on function public.renumber_stat_batches() from public, anon, authenticated;

-- The depth check stops the renumbering above from setting this off again.
create trigger trg_stat_import_batches_renumber
  after insert or delete or update of sort_order on public.stat_import_batches
  for each row when (pg_trigger_depth() = 0)
  execute function public.renumber_stat_batches();
