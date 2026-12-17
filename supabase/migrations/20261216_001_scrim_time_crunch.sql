-- A poster's optional heads-up that part of the window is tight ("need to leave by 9:30").
alter table public.scrim_requests
  add column time_crunch text check (time_crunch is null or char_length(time_crunch) <= 200);
