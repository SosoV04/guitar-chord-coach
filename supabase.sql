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

-- ---------- videos ----------
-- A private storage bucket for your uploaded videos (50 MB per file, the free plan's limit).
-- Each person's videos go in a folder named after their user id, and only they can reach it.
insert into storage.buckets (id, name, public, file_size_limit)
values ('videos', 'videos', false, 52428800)
on conflict (id) do nothing;

create policy "Read own videos" on storage.objects for select
  using (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Upload own videos" on storage.objects for insert
  with check (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Replace own videos" on storage.objects for update
  using (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Delete own videos" on storage.objects for delete
  using (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text);
