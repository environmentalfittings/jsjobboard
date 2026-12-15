-- Sales dashboard columns and report view.
-- Safe to re-run. Does not backfill done_at.

alter table public.sales_forms
  add column if not exists done_at timestamptz,
  add column if not exists done_by_name text,
  add column if not exists emailed_at timestamptz;

create or replace function public.sales_forms_stamp_actor()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_name text;
  prefix text;
  n int;
  candidate text;
  plant_ids text;
begin
  select nullif(trim(e.full_name), '') into actor_name
  from public.employees e
  where e.auth_user_id = auth.uid()
  limit 1;
  if actor_name is null then
    select nullif(trim(p.full_name), '') into actor_name
    from public.profiles p
    where p.id = auth.uid();
  end if;
  if actor_name is null then
    actor_name := nullif(trim(auth.jwt() ->> 'email'), '');
  end if;

  new.updated_at := now();
  new.updated_by_user_id := auth.uid();
  if coalesce(trim(new.updated_by_name), '') = '' then
    new.updated_by_name := coalesce(actor_name, '');
  end if;
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.created_by_user_id := coalesce(auth.uid(), new.created_by_user_id);
    if coalesce(trim(new.created_by_name), '') = '' then
      new.created_by_name := coalesce(actor_name, '');
    end if;
    if new.source = 'field' then
      new.captured_at := least(coalesce(new.captured_at, now()), now());
      new.received_at := now();
    else
      new.captured_at := null;
      new.received_at := null;
    end if;
  else
    new.client_id := old.client_id;
    new.source := old.source;
    new.captured_at := old.captured_at;
    new.received_at := old.received_at;
  end if;

  if new.form_kind is distinct from 'rfq' then
    new.rfq_number := null;
  elsif tg_op = 'UPDATE' and coalesce(old.rfq_number, '') <> '' then
    new.rfq_number := old.rfq_number;
  elsif coalesce(new.rfq_number, '') = '' then
    select coalesce(nullif(trim(text_value), ''), 'RFQ') into prefix
    from public.rfq_settings where key = 'rfq_number_prefix';
    prefix := coalesce(prefix, 'RFQ');
    select coalesce(number_value, 1001)::int into n
    from public.rfq_settings where key = 'rfq_number_next' for update;
    n := coalesce(n, 1001);
    loop
      candidate := prefix || '-' || n::text;
      exit when not exists (select 1 from public.sales_forms s where s.rfq_number = candidate);
      n := n + 1;
    end loop;
    update public.rfq_settings set number_value = n + 1 where key = 'rfq_number_next';
    new.rfq_number := candidate;
  end if;

  if tg_op = 'UPDATE' and old.submitted_at is not null then
    new.submitted_at := old.submitted_at;
    new.submitted_by_user_id := old.submitted_by_user_id;
    new.submitted_by_name := old.submitted_by_name;
  elsif new.status in ('submitted', 'sent', 'done')
    and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    new.submitted_at := case when tg_op = 'INSERT' and new.source = 'field' then new.captured_at else now() end;
    new.submitted_by_user_id := auth.uid();
    new.submitted_by_name := coalesce(actor_name, '');
  else
    new.submitted_at := null;
    new.submitted_by_user_id := null;
    new.submitted_by_name := null;
  end if;

  if new.status = 'done' then
    if tg_op = 'INSERT' or old.status is distinct from 'done' then
      new.done_at := now();
      new.done_by_name := coalesce(actor_name, '');
    else
      new.done_at := old.done_at;
      new.done_by_name := old.done_by_name;
    end if;
  else
    new.done_at := null;
    new.done_by_name := null;
  end if;

  plant_ids := '';
  if jsonb_typeof(new.payload -> 'valves') = 'array' then
    select coalesce(string_agg(coalesce(v->>'plantId', ''), ' '), '') into plant_ids
    from jsonb_array_elements(new.payload -> 'valves') v;
  end if;
  new.search_text := lower(concat_ws(' ',
    coalesce(new.rfq_number, ''),
    coalesce(new.title, ''),
    coalesce(new.submitted_by_name, ''),
    coalesce(new.created_by_name, ''),
    coalesce(new.payload->>'customerName', ''),
    coalesce(new.payload->>'siteName', ''),
    coalesce(new.payload->>'jobType', ''),
    coalesce(new.payload->>'submittedBy', ''),
    coalesce(new.payload->>'billingCompany', ''),
    plant_ids
  ));
  return new;
end;
$$;

create or replace view public.sales_rfq_report
with (security_invoker = true) as
select
  f.id,
  f.rfq_number,
  f.status,
  f.source,
  nullif(trim(f.payload->>'customerName'), '') as customer,
  nullif(trim(f.payload->>'siteName'), '') as site,
  nullif(trim(f.payload->>'rep'), '') as rep,
  nullif(trim(f.payload->>'jobType'), '') as job_type,
  f.submitted_by_name,
  f.submitted_by_user_id,
  f.created_by_user_id,
  f.created_by_name,
  f.created_at,
  f.submitted_at,
  f.done_at,
  f.done_by_name,
  case
    when coalesce(f.payload->>'requiredQuoteDate', '') ~ '^\d{4}-\d{2}-\d{2}'
      then (f.payload->>'requiredQuoteDate')::date
    else null
  end as quote_due,
  (
    select count(*)::int
    from jsonb_array_elements(coalesce(f.payload->'valves', '[]'::jsonb)) v
    where coalesce(v->>'plantId', '') <> ''
       or coalesce(v->>'type', '') <> ''
       or coalesce(v->>'size', '') <> ''
  ) as valve_count,
  (
    select count(*)::int
    from jsonb_array_elements(coalesce(f.payload->'parts', '[]'::jsonb)) p
    where coalesce(p->>'description', '') <> ''
       or coalesce(p->>'oemPartNumber', '') <> ''
       or coalesce(p->>'plantId', '') <> ''
  ) as part_line_count,
  coalesce(f.payload->'valves', '[]'::jsonb) as valves,
  f.captured_at,
  f.received_at,
  case
    when f.captured_at is null or f.received_at is null then null
    else round(extract(epoch from (f.received_at - f.captured_at)) / 60.0)::int
  end as sync_delay_minutes,
  coalesce(f.files_expected, 0) as files_expected,
  coalesce(files.received, 0) as files_received,
  greatest(coalesce(f.files_expected, 0) - coalesce(files.received, 0), 0) as files_missing,
  f.emailed_at,
  case
    when coalesce(costs.costs->>'priceToQuote', '') ~ '^[0-9]+(\.[0-9]+)?$'
      then (costs.costs->>'priceToQuote')::numeric
    else null
  end as price_to_quote,
  f.updated_at,
  f.updated_by_name
from public.sales_forms f
left join public.sales_form_costs costs on costs.form_id = f.id
left join (
  select form_id, count(*)::int as received
  from public.sales_form_files
  group by form_id
) files on files.form_id = f.id
where f.form_kind = 'rfq';

grant select on public.sales_rfq_report to authenticated;
