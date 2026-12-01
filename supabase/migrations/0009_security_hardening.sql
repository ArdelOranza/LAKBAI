-- Security hardening: Storage MIME/size limits, function search_path, and photo URL guard.

update storage.buckets
set
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id in ('place-submissions', 'place-photos');

create or replace function public.touch_admin_document()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'favorites_photo_http_check'
  ) then
    alter table public.favorites
      add constraint favorites_photo_http_check
      check (photo is null or photo = '' or photo ~* '^https?://')
      not valid;
  end if;
end $$;

notify pgrst, 'reload schema';
