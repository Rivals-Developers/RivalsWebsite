alter table public.scrim_offers
  add column block_count smallint check (block_count between 1 and 5);
