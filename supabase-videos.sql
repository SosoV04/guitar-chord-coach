-- Run this once in Supabase (SQL Editor -> New query -> paste -> Run) to let videos sync.
-- You already ran the songs part earlier; this is only the new video part.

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
