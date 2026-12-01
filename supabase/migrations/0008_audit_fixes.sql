-- Audit fixes: widen Pangasinan bounds, add Storage update/delete RLS,
-- tighten table grants, add lookup indexes, and validate photo_path constraint.

-- 1. Widen place_submissions coordinate bounds to cover all of Pangasinan.
alter table public.place_submissions
  drop constraint if exists place_submissions_lng_check,
  drop constraint if exists place_submissions_lat_check;

alter table public.place_submissions
  add constraint place_submissions_lng_check check (lng between 119.7 and 120.95),
  add constraint place_submissions_lat_check check (lat between 15.6 and 16.5);

-- 2. Allow authenticated users to update/delete only their own pending photos.
drop policy if exists "place-submissions update own" on storage.objects;
create policy "place-submissions update own" on storage.objects
  for update to authenticated
  using (bucket_id = 'place-submissions' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'place-submissions' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "place-submissions delete own" on storage.objects;
create policy "place-submissions delete own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'place-submissions' and (storage.foldername(name))[1] = auth.uid()::text);

-- 3. Explicit least-privilege grants on place_submissions.
revoke all on public.place_submissions from anon;
grant select, insert, delete on public.place_submissions to authenticated;

-- 4. Helpful indexes for common user and place lookups.
create index if not exists reviews_place_id_idx on public.reviews (place_id);
create index if not exists reviews_place_name_idx on public.reviews (place_name);
create index if not exists reviews_user_id_idx on public.reviews (user_id);
create index if not exists favorites_user_id_idx on public.favorites (user_id);
create index if not exists plans_user_id_idx on public.plans (user_id);
create index if not exists searches_user_id_idx on public.searches (user_id);

-- 5. Validate place_submissions_photo_path_owned if present and not yet validated.
do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conname = 'place_submissions_photo_path_owned'
      and conrelid = 'public.place_submissions'::regclass
      and not convalidated
  ) then
    alter table public.place_submissions
      validate constraint place_submissions_photo_path_owned;
  end if;
end
$$;

notify pgrst, 'reload schema';
