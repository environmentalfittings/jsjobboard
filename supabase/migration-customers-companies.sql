-- Tag each customer with the companies that already use that name.
-- Safe to re-run. Does not create companies.
--
-- Jobs, valves, received valves, and RFQs store the customer name, not an id.
-- A customer is tagged with the organization_id on any of those rows whose
-- customer name matches the customer or one of its aliases (trimmed, case-insensitive).
-- A customer that matches nothing is listed below, then set to JS Valve.
--
-- The last result is the report: counts per company before and after, then
-- every customer that matched nothing.

begin;

alter table public.customers
  add column if not exists organization_ids uuid[] not null default '{}';

create index if not exists customers_organization_ids_gin
  on public.customers using gin (organization_ids);

comment on column public.customers.organization_ids is
  'Companies this customer belongs to. Empty means no company yet.';

create or replace function public.normalize_customer_alias_text(p_raw text)
returns text
language sql
immutable
as $$
  select nullif(lower(btrim(coalesce(p_raw, ''))), '');
$$;

-- True when this person belongs to one of the companies, or is an org super admin.
-- An empty list is visible only to an org super admin.
create or replace function public.auth_customer_visible(org_ids uuid[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    public.is_org_super_admin()
    or (
      coalesce(cardinality(org_ids), 0) > 0
      and exists (
        select 1
        from public.organization_members m
        where m.user_id = auth.uid()
          and m.can_access = true
          and m.organization_id = any (org_ids)
      )
    );
$$;

revoke all on function public.auth_customer_visible(uuid[]) from public, anon;
grant execute on function public.auth_customer_visible(uuid[]) to authenticated;

create or replace function public.customers_guard_organization_ids()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  unknown_id uuid;
begin
  if exists (
    select 1
    from unnest(coalesce(new.organization_ids, '{}')) org_id
    where not exists (select 1 from public.organizations o where o.id = org_id)
  ) then
    select org_id into unknown_id
    from unnest(coalesce(new.organization_ids, '{}')) org_id
    where not exists (select 1 from public.organizations o where o.id = org_id)
    limit 1;
    raise exception 'Unknown company %', unknown_id;
  end if;

  -- SQL editor and this migration run with no signed-in user.
  if auth.uid() is null or public.is_org_super_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if exists (
      select 1
      from unnest(coalesce(new.organization_ids, '{}')) org_id
      where not exists (
        select 1
        from public.organization_members m
        where m.user_id = auth.uid()
          and m.can_access = true
          and m.organization_id = org_id
      )
    ) then
      raise exception 'You can only add a company you belong to.';
    end if;
    return new;
  end if;

  if exists (
    select 1
    from unnest(coalesce(old.organization_ids, '{}')) org_id
    where not (org_id = any (coalesce(new.organization_ids, '{}')))
      and not exists (
        select 1
        from public.organization_members m
        where m.user_id = auth.uid()
          and m.can_access = true
          and m.organization_id = org_id
      )
  ) or exists (
    select 1
    from unnest(coalesce(new.organization_ids, '{}')) org_id
    where not (org_id = any (coalesce(old.organization_ids, '{}')))
      and not exists (
        select 1
        from public.organization_members m
        where m.user_id = auth.uid()
          and m.can_access = true
          and m.organization_id = org_id
      )
  ) then
    raise exception 'You can only change companies you belong to.';
  end if;

  return new;
end;
$$;

drop trigger if exists customers_guard_organization_ids on public.customers;
create trigger customers_guard_organization_ids
before insert or update of organization_ids on public.customers
for each row
execute function public.customers_guard_organization_ids();

-- Backfill from the name stored on the row. Captured before the default to JS Valve.
drop table if exists customer_company_hits;
create temp table customer_company_hits (
  customer_id bigint not null,
  organization_id uuid not null
);

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'valves' and column_name = 'organization_id'
  ) then
    execute $q$
      insert into customer_company_hits (customer_id, organization_id)
      select distinct c.id, v.organization_id
      from public.customers c
      join public.valves v
        on v.organization_id is not null
       and public.normalize_customer_alias_text(v.customer) is not null
       and (
         public.normalize_customer_alias_text(v.customer) = public.normalize_customer_alias_text(c.name)
         or exists (
           select 1 from public.customer_aliases a
           where a.customer_id = c.id
             and a.alias_text = public.normalize_customer_alias_text(v.customer)
         )
       )
    $q$;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'received_valves' and column_name = 'organization_id'
  ) then
    execute $q$
      insert into customer_company_hits (customer_id, organization_id)
      select distinct c.id, rv.organization_id
      from public.customers c
      join public.received_valves rv
        on rv.organization_id is not null
       and public.normalize_customer_alias_text(rv.customer) is not null
       and (
         public.normalize_customer_alias_text(rv.customer) = public.normalize_customer_alias_text(c.name)
         or exists (
           select 1 from public.customer_aliases a
           where a.customer_id = c.id
             and a.alias_text = public.normalize_customer_alias_text(rv.customer)
         )
       )
    $q$;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'sales_forms' and column_name = 'organization_id'
  ) then
    execute $q$
      insert into customer_company_hits (customer_id, organization_id)
      select distinct c.id, f.organization_id
      from public.customers c
      join public.sales_forms f
        on f.organization_id is not null
       and public.normalize_customer_alias_text(
         coalesce(f.payload->>'customerName', f.payload->>'billingCompany')
       ) is not null
       and (
         public.normalize_customer_alias_text(
           coalesce(f.payload->>'customerName', f.payload->>'billingCompany')
         ) = public.normalize_customer_alias_text(c.name)
         or exists (
           select 1 from public.customer_aliases a
           where a.customer_id = c.id
             and a.alias_text = public.normalize_customer_alias_text(
               coalesce(f.payload->>'customerName', f.payload->>'billingCompany')
             )
         )
       )
    $q$;
  end if;
end;
$$;

drop table if exists customer_company_before;
create temp table customer_company_before as
select o.name as company, count(distinct h.customer_id)::int as customers
from public.organizations o
left join customer_company_hits h on h.organization_id = o.id
group by o.name;

drop table if exists customer_company_unmatched;
create temp table customer_company_unmatched as
select c.id, c.name
from public.customers c
where not exists (
  select 1 from customer_company_hits h where h.customer_id = c.id
);

update public.customers c
set organization_ids = coalesce((
  select array_agg(distinct h.organization_id)
  from customer_company_hits h
  where h.customer_id = c.id
), '{}');

update public.customers c
set organization_ids = array[js.id]
from public.organizations js
where js.slug = 'js-valve'
  and cardinality(c.organization_ids) = 0
  and exists (select 1 from customer_company_unmatched u where u.id = c.id);

-- People who can edit customers today: a salesman, or an admin or manager.
-- Portal users can still read customer names. They do not get customer details or valve assets.
drop policy if exists "public read customers" on public.customers;
drop policy if exists "public insert customers" on public.customers;
drop policy if exists "public update customers" on public.customers;
drop policy if exists "public delete customers" on public.customers;
drop policy if exists "all read customers" on public.customers;
drop policy if exists "admin manage customers" on public.customers;
drop policy if exists "customers select by company" on public.customers;
drop policy if exists "customers insert by company" on public.customers;
drop policy if exists "customers update by company" on public.customers;
drop policy if exists "customers delete by company" on public.customers;

create policy "customers select by company"
on public.customers
for select
to authenticated
using (
  public.auth_is_customer_portal()
  or public.auth_customer_visible(organization_ids)
);

create policy "customers insert by company"
on public.customers
for insert
to authenticated
with check (
  not public.auth_is_customer_portal()
  and (
    public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  )
  and (
    public.is_org_super_admin()
    or (
      coalesce(cardinality(organization_ids), 0) > 0
      and not exists (
        select 1
        from unnest(organization_ids) org_id
        where not exists (
          select 1
          from public.organization_members m
          where m.user_id = auth.uid()
            and m.can_access = true
            and m.organization_id = org_id
        )
      )
    )
  )
);

create policy "customers update by company"
on public.customers
for update
to authenticated
using (
  not public.auth_is_customer_portal()
  and (
    public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  )
  and public.auth_customer_visible(organization_ids)
)
with check (
  not public.auth_is_customer_portal()
  and (
    public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  )
  and public.auth_customer_visible(organization_ids)
);

create policy "customers delete by company"
on public.customers
for delete
to authenticated
using (
  not public.auth_is_customer_portal()
  and (
    public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  )
  and (
    public.is_org_super_admin()
    or (
      coalesce(cardinality(organization_ids), 0) > 0
      and not exists (
        select 1
        from unnest(organization_ids) org_id
        where not exists (
          select 1
          from public.organization_members m
          where m.user_id = auth.uid()
            and m.can_access = true
            and m.organization_id = org_id
        )
      )
    )
  )
);

-- Details and valve assets follow the customer. Portal users stay out.
drop policy if exists "staff read customer details" on public.customer_details;
create policy "staff read customer details"
on public.customer_details
for select
to authenticated
using (
  not public.auth_is_customer_portal()
  and exists (
    select 1
    from public.customers c
    where c.id = customer_details.customer_id
      and public.auth_customer_visible(c.organization_ids)
  )
);

drop policy if exists "sales write customer details" on public.customer_details;
create policy "sales write customer details"
on public.customer_details
for all
to authenticated
using (
  not public.auth_is_customer_portal()
  and (
    public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  )
  and exists (
    select 1
    from public.customers c
    where c.id = customer_details.customer_id
      and public.auth_customer_visible(c.organization_ids)
  )
)
with check (
  not public.auth_is_customer_portal()
  and (
    public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  )
  and exists (
    select 1
    from public.customers c
    where c.id = customer_details.customer_id
      and public.auth_customer_visible(c.organization_ids)
  )
);

drop policy if exists "staff read customer valves" on public.customer_valve_assets;
create policy "staff read customer valves"
on public.customer_valve_assets
for select
to authenticated
using (
  not public.auth_is_customer_portal()
  and exists (
    select 1
    from public.customers c
    where c.id = customer_valve_assets.customer_id
      and public.auth_customer_visible(c.organization_ids)
  )
);

drop policy if exists "sales write customer valves" on public.customer_valve_assets;
create policy "sales write customer valves"
on public.customer_valve_assets
for all
to authenticated
using (
  not public.auth_is_customer_portal()
  and (
    public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  )
  and exists (
    select 1
    from public.customers c
    where c.id = customer_valve_assets.customer_id
      and public.auth_customer_visible(c.organization_ids)
  )
)
with check (
  not public.auth_is_customer_portal()
  and (
    public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  )
  and exists (
    select 1
    from public.customers c
    where c.id = customer_valve_assets.customer_id
      and public.auth_customer_visible(c.organization_ids)
  )
);

-- Report helpers bypass the new customer policy so a label lookup cannot drop a job.
-- demand_profile_report, demand_profile_jobs, and customer_alias_candidates are
-- security invoker today. The left join to customers would hide a row the person
-- cannot see and change the customer total. Definer keeps the previous labels.
-- Valve scope stays in the include and exclude id arguments the app already sends.
alter function public.demand_profile_report(date, date, text, text, text[], text[], text[], text, bigint[])
  security definer
  set search_path = public;

alter function public.demand_profile_jobs(date, date, text, text[], text, text, text, bigint[], bigint[], int)
  security definer
  set search_path = public;

alter function public.customer_alias_candidates()
  security definer
  set search_path = public;

create or replace function public.customer_names_for_reports()
returns table (id bigint, name text)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.name
  from public.customers c
  order by c.name;
$$;

revoke all on function public.customer_names_for_reports() from public, anon;
grant execute on function public.customer_names_for_reports() to authenticated;

create or replace function public.customer_name_variants(p_name text)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with hit as (
    select c.id, c.name
    from public.customers c
    where public.normalize_customer_alias_text(c.name) = public.normalize_customer_alias_text(p_name)
    union
    select c.id, c.name
    from public.customer_aliases a
    join public.customers c on c.id = a.customer_id
    where a.alias_text = public.normalize_customer_alias_text(p_name)
  )
  select coalesce(array_agg(distinct label), array[btrim(coalesce(p_name, ''))])
  from (
    select btrim(coalesce(p_name, '')) as label
    union
    select btrim(hit.name) from hit
    union
    select a.alias_text
    from public.customer_aliases a
    join hit on hit.id = a.customer_id
  ) names
  where label <> '';
$$;

revoke all on function public.customer_name_variants(text) from public, anon;
grant execute on function public.customer_name_variants(text) to authenticated;

create or replace function public.customer_id_by_name(p_name text)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select c.id
  from public.customers c
  where public.normalize_customer_alias_text(c.name) = public.normalize_customer_alias_text(p_name)
  limit 1;
$$;

revoke all on function public.customer_id_by_name(text) from public, anon;
grant execute on function public.customer_id_by_name(text) to authenticated;

-- Adds a company onto an existing customer. Does not insert a second row.
create or replace function public.customer_add_company(p_customer_id bigint, p_organization_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if not (
    public.is_org_super_admin()
    or public.auth_is_salesman()
    or public.auth_sales_role() in ('admin', 'manager')
  ) then
    raise exception 'You cannot change customers.';
  end if;
  if not public.is_org_super_admin() and not exists (
    select 1
    from public.organization_members m
    where m.user_id = auth.uid()
      and m.can_access = true
      and m.organization_id = p_organization_id
  ) then
    raise exception 'You can only add a company you belong to.';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_organization_id) then
    raise exception 'Unknown company.';
  end if;

  update public.customers
  set organization_ids = (
    select coalesce(array_agg(distinct org_id), '{}')
    from unnest(coalesce(organization_ids, '{}') || array[p_organization_id]) org_id
  )
  where id = p_customer_id;
end;
$$;

revoke all on function public.customer_add_company(bigint, uuid) from public, anon;
grant execute on function public.customer_add_company(bigint, uuid) to authenticated;

commit;

-- Report. "before" is the name match, before unmatched customers were set to JS Valve.
-- "unmatched" lists those customers. They are included in the JS Valve "after" count.
select section, company, detail
from (
  select 1 as sort_no, 'before' as section, company, customers::text as detail
  from customer_company_before
  union all
  select 2, 'after', o.name, count(distinct c.id)::text
  from public.organizations o
  join public.customers c on o.id = any (c.organization_ids)
  group by o.name
  union all
  select 3, 'unmatched count', 'JS Valve', count(*)::text
  from customer_company_unmatched
  union all
  select 4, 'unmatched, defaulted to JS Valve', '', name
  from customer_company_unmatched
  union all
  select 5, 'note', 'valves', 'valves.organization_id is missing, so jobs were not used'
  where not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'valves' and column_name = 'organization_id'
  )
  union all
  select 5, 'note', 'received valves', 'received_valves.organization_id is missing, so those rows were not used'
  where not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'received_valves' and column_name = 'organization_id'
  )
  union all
  select 5, 'note', 'RFQs', 'sales_forms has no organization_id, so RFQ names were not used'
  where not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'sales_forms' and column_name = 'organization_id'
  )
) report
order by sort_no, company, detail;
