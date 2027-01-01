-- The site reads and writes through the server's service_role, so the Data API roles
-- (anon, authenticated) never need to write, and never need comments at all.

drop policy if exists "insert own profile" on public.profiles;
drop policy if exists "update own profile" on public.profiles;
drop policy if exists "comments_select" on public.comments;
drop policy if exists "comment_votes_select" on public.comment_votes;

-- RLS does not cover TRUNCATE, so dropping policies alone is not enough.
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from anon, authenticated;

revoke all on public.comments, public.comment_votes from anon, authenticated;
