-- Double the scrim limits: up to 10 maps a request and 10 hours an offer (one map an hour).
-- The open-request cap (now 6) is passed to scrim_add_request by the server, so it needs no change here.
alter table public.scrim_requests
  drop constraint if exists scrim_requests_map_count_check,
  add constraint scrim_requests_map_count_check check (map_count between 1 and 10);

alter table public.scrim_offers
  drop constraint if exists scrim_offers_block_count_check,
  add constraint scrim_offers_block_count_check check (block_count between 1 and 10);
