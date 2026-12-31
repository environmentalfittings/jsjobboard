-- Sales RFQ to HubSpot: which ticket each RFQ is, what is waiting to send, and what HubSpot says back.
-- Run after migration-sales-rfq.sql and migration-sales-phase1.sql. Safe to re-run.
-- Nothing is sent until the hubspot-sync function is deployed and HUBSPOT_MODE is set to test or live.
-- RFQs already submitted are not queued. Open one and press Send to HubSpot, or save a change to it.

begin;

create table if not exists public.sales_form_hubspot (
  form_id bigint primary key references public.sales_forms(id) on delete cascade,
  portal_id text,
  ticket_id text,
  ticket_url text,
  company_id text,
  contact_id text,
  note_id text,
  files jsonb not null default '{}'::jsonb,
  sent jsonb not null default '{}'::jsonb,
  stage text not null default '',
  stage_closed boolean not null default false,
  owner_name text not null default '',
  netsuite_estimate text not null default '',
  quote_amount numeric,
  outcome text not null default '',
  warnings text[] not null default '{}',
  error text,
  attempts integer not null default 0,
  dirty_at timestamptz,
  next_try_at timestamptz,
  claimed_until timestamptz,
  synced_at timestamptz,
  read_at timestamptz
);

create index if not exists sales_form_hubspot_dirty_idx on public.sales_form_hubspot (dirty_at) where dirty_at is not null;

create table if not exists public.customer_hubspot_links (
  portal_id text not null,
  customer_key text not null,
  customer_name text not null default '',
  company_id text not null,
  company_name text not null default '',
  matched_by_name text not null default '',
  matched_at timestamptz not null default now(),
  primary key (portal_id, customer_key)
);

alter table public.sales_form_hubspot enable row level security;
alter table public.customer_hubspot_links enable row level security;
revoke all on public.sales_form_hubspot from anon, authenticated, public;
revoke all on public.customer_hubspot_links from anon, authenticated, public;
grant all on public.sales_form_hubspot to service_role;
grant all on public.customer_hubspot_links to service_role;

-- Staff can look. Only the server writes. quote_amount is left out here because prices are for sales and managers.
grant select (form_id, ticket_id, ticket_url, company_id, stage, stage_closed, owner_name, netsuite_estimate,
  outcome, warnings, error, attempts, dirty_at, next_try_at, synced_at, read_at)
  on public.sales_form_hubspot to authenticated;

drop policy if exists "staff read rfq hubspot" on public.sales_form_hubspot;
create policy "staff read rfq hubspot" on public.sales_form_hubspot
  for select to authenticated using ((select not public.auth_is_customer_portal()));

create or replace function public.rfq_hubspot_amount(p_form_id bigint)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select h.quote_amount from public.sales_form_hubspot h
  where h.form_id = p_form_id
    and not public.auth_is_customer_portal()
    and (public.auth_is_salesman() or public.auth_sales_role() in ('admin', 'manager'));
$$;
revoke all on function public.rfq_hubspot_amount(bigint) from public, anon;
grant execute on function public.rfq_hubspot_amount(bigint) to authenticated;

-- One run at a time per RFQ, so the button and the schedule cannot both make a ticket.
create or replace function public.hubspot_claim(p_form_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed bigint;
begin
  insert into public.sales_form_hubspot (form_id)
  select f.id from public.sales_forms f where f.id = p_form_id and f.form_kind = 'rfq'
  on conflict (form_id) do nothing;
  update public.sales_form_hubspot
  set claimed_until = now() + interval '3 minutes'
  where form_id = p_form_id and (claimed_until is null or claimed_until < now())
  returning form_id into claimed;
  return claimed is not null;
end;
$$;
revoke all on function public.hubspot_claim(bigint) from public, anon, authenticated;
grant execute on function public.hubspot_claim(bigint) to service_role;

create or replace function public.hubspot_mark_dirty(p_form_id bigint)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.sales_form_hubspot (form_id, dirty_at)
  select f.id, clock_timestamp() from public.sales_forms f
  where f.id = p_form_id and f.form_kind = 'rfq' and f.status in ('submitted', 'done')
  on conflict (form_id) do update
  set dirty_at = excluded.dirty_at, attempts = 0, next_try_at = null;
$$;
revoke all on function public.hubspot_mark_dirty(bigint) from public, anon, authenticated;

create or replace function public.sales_forms_queue_hubspot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    perform public.hubspot_mark_dirty(new.id);
  elsif old.status is distinct from new.status or old.payload is distinct from new.payload then
    perform public.hubspot_mark_dirty(new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists sales_forms_queue_hubspot on public.sales_forms;
create trigger sales_forms_queue_hubspot
  after insert or update on public.sales_forms
  for each row execute function public.sales_forms_queue_hubspot();

-- Files and the price are saved apart from the RFQ, and the field app sends files after it submits.
create or replace function public.sales_form_child_queue_hubspot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public.hubspot_mark_dirty(old.form_id);
  else
    perform public.hubspot_mark_dirty(new.form_id);
  end if;
  return null;
end;
$$;
drop trigger if exists sales_form_files_queue_hubspot on public.sales_form_files;
create trigger sales_form_files_queue_hubspot
  after insert or delete on public.sales_form_files
  for each row execute function public.sales_form_child_queue_hubspot();
drop trigger if exists sales_form_costs_queue_hubspot on public.sales_form_costs;
create trigger sales_form_costs_queue_hubspot
  after insert or update on public.sales_form_costs
  for each row execute function public.sales_form_child_queue_hubspot();

revoke all on function public.sales_forms_queue_hubspot() from public, anon, authenticated;
revoke all on function public.sales_form_child_queue_hubspot() from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
