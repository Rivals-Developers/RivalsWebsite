-- When each scheduled job last finished, so the site can tell that one has stopped.
create table public.job_runs (
  name text primary key,
  last_run_at timestamptz not null default now()
);

-- Server-only: read and written through the service role.
alter table public.job_runs enable row level security;
revoke all on table public.job_runs from anon, authenticated;
grant select, insert, update, delete on public.job_runs to service_role;

-- Counts from now, so a sync that has already stopped is noticed too.
insert into public.job_runs (name) values ('discord-sync');

-- Save an uploaded stats file: its batch, rows and unmatched-player notes, or nothing.
create function public.import_stat_batch(p_batch jsonb, p_rows jsonb, p_errors jsonb)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_batch public.stat_import_batches%rowtype :=
    jsonb_populate_record(null::public.stat_import_batches, p_batch);
begin
  perform public.replace_batch_stats(
    p_batch_id => v_batch.id, p_rows => p_rows, p_new_batch => p_batch
  );
  -- replace_batch_stats counts every row as accepted; an upload can have unmatched players.
  update public.stat_import_batches
    set accepted_count = v_batch.accepted_count,
        rejected_count = v_batch.rejected_count
    where id = v_batch.id;
  insert into public.stat_import_errors (
    batch_id, row_number, field_name, error_code, error_message, row_payload
  )
  select v_batch.id, r.row_number, r.field_name, r.error_code, r.error_message, r.row_payload
  from jsonb_populate_recordset(null::public.stat_import_errors, p_errors) as r;
end;
$$;

-- Delete a stat batch and its rows, which have no foreign key to it. Returns false if it is gone.
create function public.delete_stat_batch(p_batch_id uuid)
returns boolean
language plpgsql
set search_path = public
as $$
begin
  -- Waits for a rebuild of the same batch, so its new rows are deleted too.
  perform 1 from public.stat_import_batches where id = p_batch_id for update;
  if not found then
    return false;
  end if;
  delete from public.rivals_group_stats where import_batch_id = p_batch_id;
  delete from public.stat_import_batches where id = p_batch_id;
  return true;
end;
$$;

-- The site's server is the only caller.
revoke all on function public.import_stat_batch(jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.import_stat_batch(jsonb, jsonb, jsonb)
  to service_role;
revoke all on function public.delete_stat_batch(uuid)
  from public, anon, authenticated;
grant execute on function public.delete_stat_batch(uuid)
  to service_role;
