-- Adds Allied Valve and Millennium as companies. Does not add members or tag customers.
-- Safe to re-run. Leave this until you want those companies in the header.

insert into public.organizations (name, slug, is_active)
values
  ('Allied Valve', 'allied-valve', true),
  ('Millennium', 'millennium', true)
on conflict (slug) do update
set name = excluded.name,
    is_active = true,
    updated_at = now();

select name, slug, is_active
from public.organizations
order by name;
