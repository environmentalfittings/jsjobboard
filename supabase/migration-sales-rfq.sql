begin;

-- Sales RFQ: numbers, lists, customer details, labor, costs, files, and RFQs from the field app.
-- One file. Replaces migration-sales-rfq-v5.sql and migration-sales-rfq-field.sql.
-- Run in the Supabase SQL editor. Safe to re-run.
-- Does not add a sent status. Sending comes later.
-- Checked version: keeps old dates, finds admins the way the app does, takes the submitter from the login.

create or replace function public.auth_is_salesman()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and (
      exists (
        select 1 from public.employees e
        where e.auth_user_id = auth.uid()
          and e.is_salesman is true
      )
      or exists (
        select 1 from public.technicians t
        where t.user_id = auth.uid()
          and lower(trim(coalesce(t.role, ''))) = 'sales'
      )
    );
$$;

revoke all on function public.auth_is_salesman() from public, anon;
grant execute on function public.auth_is_salesman() to authenticated;

-- Shop role for Sales access. Links a login to its technician row the same ways the app does:
-- by user id, by the employee's username, or by the name in the login email.
-- It does not trust user_metadata, because people can change their own.
create or replace function public.auth_sales_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when bool_or(lower(trim(coalesce(t.role, ''))) = 'admin') then 'admin'
    when bool_or(lower(trim(coalesce(t.role, ''))) = 'manager') then 'manager'
    else 'other'
  end
  from public.technicians t
  where auth.uid() is not null
    and coalesce(t.active, true)
    and (
      t.user_id = auth.uid()
      or (
        t.user_id is null
        and trim(coalesce(t.login_username, '')) <> ''
        and (
          lower(trim(t.login_username)) = lower(split_part(coalesce(auth.jwt() ->> 'email', ''), '@', 1))
          or exists (
            select 1 from public.employees e
            where e.auth_user_id = auth.uid()
              and lower(trim(coalesce(e.username, ''))) = lower(trim(t.login_username))
          )
        )
      )
    );
$$;

revoke all on function public.auth_sales_role() from public, anon;
grant execute on function public.auth_sales_role() to authenticated;

create table if not exists public.rfq_settings (
  key text primary key,
  label text not null default '',
  group_name text not null default '',
  number_value numeric,
  text_value text,
  unit text not null default '',
  sort_order int not null default 0,
  admin_edited boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by_name text not null default ''
);

insert into public.rfq_settings (key, label, group_name, number_value, text_value, unit, sort_order)
values
  ('rfq_number_prefix', 'RFQ number prefix', 'numbers', null, 'RFQ', '', 1),
  ('rfq_number_next', 'Next RFQ number', 'numbers', 1001, null, '', 2),
  ('rfq_email', 'RFQ email', 'email', null, 'RFQ@jsvalve.com', '', 3),
  ('parts_margin', 'Parts margin', 'rates', 25, null, '%', 10),
  ('tech_reg', 'Tech regular', 'rates', null, null, '$/hour', 11),
  ('tech_ot', 'Tech overtime', 'rates', null, null, '$/hour', 12),
  ('tech_dt', 'Tech double time', 'rates', null, null, '$/hour', 13),
  ('super_reg', 'Supervisor regular', 'rates', null, null, '$/hour', 14),
  ('super_ot', 'Supervisor overtime', 'rates', null, null, '$/hour', 15),
  ('super_dt', 'Supervisor double time', 'rates', null, null, '$/hour', 16),
  ('shop_mechanic', 'Shop mechanic', 'rates', null, null, '$/hour', 17),
  ('shop_machinist', 'Shop machinist', 'rates', null, null, '$/hour', 18),
  ('runner', 'Runner', 'rates', null, null, '$/hour', 19),
  ('mile', 'Mile', 'rates', null, null, '$/mile', 20),
  ('hotel', 'Hotel night', 'rates', null, null, '$/night', 21),
  ('per_diem', 'Per diem day', 'rates', null, null, '$/day', 22),
  ('flight_1', 'Flight allowance, 1 to 4 hours', 'flight', 125, null, '$', 30),
  ('flight_2', 'Flight allowance, over 4 to 6 hours', 'flight', 175, null, '$', 31),
  ('flight_3', 'Flight allowance, over 6 to 8 hours', 'flight', 225, null, '$', 32),
  ('flight_4', 'Flight allowance, over 8 hours', 'flight', 250, null, '$', 33)
on conflict (key) do nothing;

alter table public.sales_forms add column if not exists rfq_number text;
alter table public.sales_forms add column if not exists submitted_at timestamptz;
alter table public.sales_forms add column if not exists submitted_by_user_id uuid;
alter table public.sales_forms add column if not exists submitted_by_name text;
alter table public.sales_forms add column if not exists search_text text not null default '';

-- For RFQs sent by the field app
alter table public.sales_forms
  add column if not exists client_id uuid,
  add column if not exists source text not null default 'job_board'
    check (source in ('job_board', 'field')),
  add column if not exists captured_at timestamptz,
  add column if not exists received_at timestamptz,
  add column if not exists files_expected integer not null default 0;

create unique index if not exists sales_forms_client_id_key
  on public.sales_forms (client_id);

create unique index if not exists sales_forms_rfq_number_key
  on public.sales_forms (rfq_number)
  where rfq_number is not null;

alter table public.sales_forms drop constraint if exists sales_forms_status_check;
alter table public.sales_forms add constraint sales_forms_status_check
  check (status in ('draft', 'submitted', 'done'));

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

-- Number and date the old forms with the trigger off, so nobody's "last changed" is overwritten.
alter table public.sales_forms disable trigger sales_forms_stamp_actor;

do $$
declare
  rec record;
  n int := 1001;
  prefix text := 'RFQ';
begin
  select coalesce(nullif(trim(text_value), ''), 'RFQ') into prefix
  from public.rfq_settings where key = 'rfq_number_prefix';
  select coalesce(number_value, 1001)::int into n
  from public.rfq_settings where key = 'rfq_number_next';
  for rec in
    select id from public.sales_forms
    where form_kind = 'rfq' and coalesce(rfq_number, '') = ''
    order by created_at, id
  loop
    loop
      exit when not exists (
        select 1 from public.sales_forms s where s.rfq_number = prefix || '-' || n::text
      );
      n := n + 1;
    end loop;
    update public.sales_forms set rfq_number = prefix || '-' || n::text where id = rec.id;
    n := n + 1;
  end loop;
  update public.rfq_settings set number_value = n where key = 'rfq_number_next';
end $$;

update public.sales_forms
set
  submitted_by_name = coalesce(nullif(trim(payload->>'submittedBy'), ''), nullif(trim(updated_by_name), ''), nullif(trim(created_by_name), '')),
  submitted_at = coalesce(
    case when payload->>'dateSubmitted' ~ '^\d{4}-\d{2}-\d{2}$'
      then (payload->>'dateSubmitted')::date::timestamptz else null end,
    updated_at
  ),
  submitted_by_user_id = coalesce(updated_by_user_id, created_by_user_id)
where form_kind = 'rfq' and status = 'submitted' and submitted_at is null;

-- The trigger was off, so fill the search words here.
update public.sales_forms f
set search_text = lower(concat_ws(' ',
  f.rfq_number, f.title, f.submitted_by_name, f.created_by_name,
  f.payload->>'customerName', f.payload->>'siteName', f.payload->>'jobType',
  f.payload->>'submittedBy', f.payload->>'billingCompany',
  (select string_agg(v->>'plantId', ' ')
   from jsonb_array_elements(case when jsonb_typeof(f.payload->'valves') = 'array' then f.payload->'valves' else '[]'::jsonb end) v)
))
where f.search_text = '';

alter table public.sales_forms enable trigger sales_forms_stamp_actor;

create table if not exists public.customer_details (
  customer_id bigint primary key references public.customers(id) on delete cascade,
  bill_street text not null default '',
  bill_suite text not null default '',
  bill_city text not null default '',
  bill_state text not null default '',
  bill_zip text not null default '',
  bill_country text not null default '',
  ship_street text not null default '',
  ship_suite text not null default '',
  ship_city text not null default '',
  ship_state text not null default '',
  ship_zip text not null default '',
  ship_street_2 text not null default '',
  ship_city_2 text not null default '',
  ship_state_2 text not null default '',
  ship_zip_2 text not null default '',
  phone text not null default '',
  email text not null default '',
  attention text not null default '',
  salesperson text not null default '',
  hours_to_site numeric,
  miles_to_site numeric,
  rep_employee_id uuid,
  previous_names text[] not null default '{}',
  tax_status text not null default '',
  tax_number text not null default '',
  contacts jsonb not null default '[]'::jsonb,
  admin_edited boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by_name text not null default ''
);

create table if not exists public.customer_valve_assets (
  id bigint generated by default as identity primary key,
  customer_id bigint not null references public.customers(id) on delete cascade,
  plant_id text not null,
  size text not null default '',
  valve_class text not null default '',
  type text not null default '',
  oem text not null default '',
  model text not null default '',
  serial text not null default '',
  application text not null default '',
  system text not null default '',
  unit text not null default '',
  bonnet_type text not null default '',
  body_material text not null default '',
  set_pressure text not null default '',
  capacity text not null default '',
  asme_stamp text not null default '',
  spring_number text not null default '',
  spring_range text not null default '',
  act_oem text not null default '',
  act_model text not null default '',
  act_size text not null default '',
  act_serial text not null default '',
  source text not null default '',
  admin_edited boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by_name text not null default ''
);

create unique index if not exists customer_valve_assets_customer_plant_key
  on public.customer_valve_assets (customer_id, lower(trim(plant_id)));

create table if not exists public.rfq_labor_standards (
  id bigint generated by default as identity primary key,
  valve_type text not null,
  size text not null default '',
  valve_class text not null default '',
  labor_key text not null unique,
  valve_info text not null default '',
  disassemble numeric,
  machine numeric,
  shop_repair numeric,
  field_repair numeric,
  assemble numeric,
  actuator numeric,
  tool_desc text not null default '',
  tool_pn text not null default '',
  admin_edited boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by_name text not null default ''
);

create table if not exists public.sales_form_costs (
  form_id bigint primary key references public.sales_forms(id) on delete cascade,
  costs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by_name text not null default ''
);

create table if not exists public.sales_form_files (
  id uuid primary key,
  form_id bigint not null references public.sales_forms(id) on delete cascade,
  line_kind text not null check (line_kind in ('job', 'valve', 'part')),
  line_id text not null default '',
  file_type text not null check (file_type in ('tag', 'photo', 'drawing', 'document')),
  name text not null,
  note text not null default '',
  storage_path text not null,
  mime_type text not null default '',
  size_bytes bigint not null default 0,
  uploaded_by_user_id uuid,
  uploaded_by_name text not null default '',
  uploaded_at timestamptz not null default now()
);

alter table public.rfq_settings enable row level security;
alter table public.customer_details enable row level security;
alter table public.customer_valve_assets enable row level security;
alter table public.rfq_labor_standards enable row level security;
alter table public.sales_form_costs enable row level security;
alter table public.sales_form_files enable row level security;

revoke all on public.rfq_settings from anon, public;
revoke all on public.customer_details from anon, public;
revoke all on public.customer_valve_assets from anon, public;
revoke all on public.rfq_labor_standards from anon, public;
revoke all on public.sales_form_costs from anon, public;
revoke all on public.sales_form_files from anon, public;

grant select, insert, update, delete on public.rfq_settings to authenticated;
grant select, insert, update, delete on public.customer_details to authenticated;
grant select, insert, update, delete on public.customer_valve_assets to authenticated;
grant select, insert, update, delete on public.rfq_labor_standards to authenticated;
grant select, insert, update, delete on public.sales_form_costs to authenticated;
grant select, insert, update, delete on public.sales_form_files to authenticated;
grant usage, select on sequence public.customer_valve_assets_id_seq to authenticated;
grant usage, select on sequence public.rfq_labor_standards_id_seq to authenticated;

drop policy if exists "money read rfq settings" on public.rfq_settings;
create policy "money read rfq settings" on public.rfq_settings
  for select to authenticated
  using (
    not public.auth_is_customer_portal()
    and (
      public.auth_is_salesman()
      or public.auth_sales_role() in ('admin', 'manager')
    )
  );
drop policy if exists "admin write rfq settings" on public.rfq_settings;
create policy "admin write rfq settings" on public.rfq_settings
  for all to authenticated
  using (public.auth_sales_role() = 'admin')
  with check (public.auth_sales_role() = 'admin');

drop policy if exists "staff read customer details" on public.customer_details;
create policy "staff read customer details" on public.customer_details
  for select to authenticated using (not public.auth_is_customer_portal());
drop policy if exists "sales write customer details" on public.customer_details;
create policy "sales write customer details" on public.customer_details
  for all to authenticated
  using (
    not public.auth_is_customer_portal()
    and (
      public.auth_is_salesman()
      or public.auth_sales_role() in ('admin', 'manager')
    )
  )
  with check (
    not public.auth_is_customer_portal()
    and (
      public.auth_is_salesman()
      or public.auth_sales_role() in ('admin', 'manager')
    )
  );

drop policy if exists "staff read customer valves" on public.customer_valve_assets;
create policy "staff read customer valves" on public.customer_valve_assets
  for select to authenticated using (not public.auth_is_customer_portal());
drop policy if exists "sales write customer valves" on public.customer_valve_assets;
create policy "sales write customer valves" on public.customer_valve_assets
  for all to authenticated
  using (
    not public.auth_is_customer_portal()
    and (
      public.auth_is_salesman()
      or public.auth_sales_role() in ('admin', 'manager')
    )
  )
  with check (
    not public.auth_is_customer_portal()
    and (
      public.auth_is_salesman()
      or public.auth_sales_role() in ('admin', 'manager')
    )
  );

drop policy if exists "staff read labor standards" on public.rfq_labor_standards;
create policy "staff read labor standards" on public.rfq_labor_standards
  for select to authenticated using (not public.auth_is_customer_portal());
drop policy if exists "admin write labor standards" on public.rfq_labor_standards;
create policy "admin write labor standards" on public.rfq_labor_standards
  for all to authenticated
  using (public.auth_sales_role() = 'admin')
  with check (public.auth_sales_role() = 'admin');

drop policy if exists "money read sales costs" on public.sales_form_costs;
create policy "money read sales costs" on public.sales_form_costs
  for all to authenticated
  using (
    not public.auth_is_customer_portal()
    and (
      public.auth_is_salesman()
      or public.auth_sales_role() in ('admin', 'manager')
    )
  )
  with check (
    not public.auth_is_customer_portal()
    and (
      public.auth_is_salesman()
      or public.auth_sales_role() in ('admin', 'manager')
    )
  );

drop policy if exists "staff read sales files" on public.sales_form_files;
create policy "staff read sales files" on public.sales_form_files
  for select to authenticated using (not public.auth_is_customer_portal());
drop policy if exists "staff add sales files" on public.sales_form_files;
create policy "staff add sales files" on public.sales_form_files
  for insert to authenticated with check (not public.auth_is_customer_portal());
drop policy if exists "owner update sales files" on public.sales_form_files;
create policy "owner update sales files" on public.sales_form_files
  for update to authenticated
  using (
    not public.auth_is_customer_portal()
    and (uploaded_by_user_id = auth.uid() or public.auth_sales_role() in ('admin', 'manager'))
  )
  with check (
    not public.auth_is_customer_portal()
    and (uploaded_by_user_id = auth.uid() or public.auth_sales_role() in ('admin', 'manager'))
  );
drop policy if exists "owner delete sales files" on public.sales_form_files;
create policy "owner delete sales files" on public.sales_form_files
  for delete to authenticated
  using (
    not public.auth_is_customer_portal()
    and (uploaded_by_user_id = auth.uid() or public.auth_sales_role() in ('admin', 'manager'))
    and not exists (select 1 from public.sales_forms f where f.id = form_id and f.status = 'sent')
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'sales-documents',
  'sales-documents',
  false,
  26214400,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
    'application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv', 'text/plain', 'application/octet-stream',
    'application/acad', 'image/vnd.dwg', 'image/vnd.dxf', 'model/step', 'application/step'
  ]
)
on conflict (id) do update
set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "staff read sales documents" on storage.objects;
create policy "staff read sales documents" on storage.objects
  for select to authenticated
  using (bucket_id = 'sales-documents' and not public.auth_is_customer_portal());
drop policy if exists "staff add sales documents" on storage.objects;
create policy "staff add sales documents" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'sales-documents' and not public.auth_is_customer_portal());
drop policy if exists "owner update sales documents" on storage.objects;
create policy "owner update sales documents" on storage.objects
  for update to authenticated
  using (bucket_id = 'sales-documents' and (owner = auth.uid() or public.auth_sales_role() in ('admin', 'manager')))
  with check (bucket_id = 'sales-documents');
drop policy if exists "owner delete sales documents" on storage.objects;
create policy "owner delete sales documents" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'sales-documents'
    and (owner = auth.uid() or public.auth_sales_role() in ('admin', 'manager'))
    and not exists (
      select 1 from public.sales_forms f
      where f.status = 'sent' and name like 'rfq/' || f.id::text || '/%'
    )
  );

insert into public.lookup_values (category, value, sort_order)
select v.category, v.value, v.sort_order
from (values
  ('rfq_job_type', 'Field Repair', 1),
  ('rfq_job_type', 'Shop Repair', 2),
  ('rfq_job_type', 'Field + Shop', 3),
  ('rfq_job_type', 'Inspect at JS', 4),
  ('rfq_job_type', 'Parts (buy)', 5),
  ('rfq_job_type', 'Parts (make)', 6),
  ('rfq_site_role', 'JS', 1),
  ('rfq_site_role', 'Customer', 2),
  ('rfq_site_role', 'Notes', 3),
  ('rfq_site_role', 'N/A', 4),
  ('rfq_competitive', 'YES', 1),
  ('rfq_competitive', 'NO', 2),
  ('rfq_competitive', 'Allied', 3),
  ('rfq_billing', 'Fixed', 1),
  ('rfq_billing', 'T&M', 2),
  ('rfq_old_parts', 'Scrap', 1),
  ('rfq_old_parts', 'To Cust', 2),
  ('rfq_old_parts', 'To JS', 3),
  ('rfq_old_parts', 'TBD', 4),
  ('rfq_old_parts', 'N/A', 5),
  ('rfq_old_parts', 'See Notes', 6),
  ('rfq_parts_delivery', 'To Cust', 1),
  ('rfq_parts_delivery', 'To JS', 2),
  ('rfq_parts_delivery', 'See Notes', 3),
  ('rfq_parts_delivery', 'N/A', 4),
  ('rfq_parts_by', 'JS', 1),
  ('rfq_parts_by', 'Cust', 2),
  ('rfq_parts_by', 'Notes', 3),
  ('rfq_parts_by', 'N/A', 4),
  ('rfq_screening', 'NONE', 1),
  ('rfq_screening', 'Drug', 2),
  ('rfq_screening', 'Background', 3),
  ('rfq_screening', 'Drug+Background', 4),
  ('rfq_screening', 'See Notes', 5),
  ('rfq_previsit', 'NONE', 1),
  ('rfq_previsit', 'Walkdown', 2),
  ('rfq_previsit', 'Online Training', 3),
  ('rfq_previsit', 'See Notes', 4),
  ('rfq_previsit', 'N/A', 5),
  ('rfq_machining', 'Site Shop Available', 1),
  ('rfq_machining', 'JS shop', 2),
  ('rfq_machining', 'JS mobile', 3),
  ('rfq_machining', 'N/A', 4),
  ('rfq_calibration', 'JS Calibrate', 1),
  ('rfq_calibration', 'JS Tune w/ I&C', 2),
  ('rfq_calibration', 'Customer', 3),
  ('rfq_calibration', 'N/A', 4)
) as v(category, value, sort_order)
where not exists (
  select 1 from public.lookup_values lv
  where lv.category = v.category and lv.value = v.value
);

create or replace function public.submit_field_rfq(
  p_client_id uuid,
  p_title text,
  p_payload jsonb,
  p_captured_at timestamptz,
  p_files_expected integer
)
returns table (form_id bigint, number text, already_received boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row public.sales_forms;
  v_already boolean := true;
begin
  if auth.uid() is null or public.auth_is_customer_portal() then
    raise exception 'Not allowed';
  end if;
  if p_client_id is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Bad RFQ';
  end if;

  -- Look first. A plain "on conflict" insert still runs the number trigger and wastes a number.
  select * into v_row from public.sales_forms f where f.client_id = p_client_id;

  if v_row.id is null then
    insert into public.sales_forms
      (form_kind, title, status, payload, client_id, source, captured_at, received_at, files_expected)
    values
      ('rfq', coalesce(p_title, ''), 'submitted', p_payload, p_client_id, 'field',
       least(coalesce(p_captured_at, now()), now()), now(), greatest(coalesce(p_files_expected, 0), 0))
    on conflict (client_id) do nothing
    returning * into v_row;
    v_already := v_row.id is null;
    if v_already then
      select * into v_row from public.sales_forms f where f.client_id = p_client_id;
    end if;
  end if;

  if v_row.created_by_user_id is distinct from auth.uid() then
    raise exception 'This RFQ belongs to someone else';
  end if;

  return query select v_row.id, v_row.rfq_number, v_already;
end;
$$;

revoke all on function public.submit_field_rfq(uuid, text, jsonb, timestamptz, integer) from public, anon;
grant execute on function public.submit_field_rfq(uuid, text, jsonb, timestamptz, integer) to authenticated;

commit;
