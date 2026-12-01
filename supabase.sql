-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run.
-- One row per song per person. Row-level security means each signed-in person only sees their own songs.
create table if not exists public.songs (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id text not null,
  data jsonb not null,
  updated_at bigint not null,
  deleted boolean not null default false,
  primary key (user_id, id)
);

alter table public.songs enable row level security;

create policy "Each person manages their own songs" on public.songs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- live updates when your other device changes a song
alter publication supabase_realtime add table public.songs;
