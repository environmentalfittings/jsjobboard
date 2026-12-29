-- Close signed-out access to shop tables and make valve-attachments and inventory-images private.
-- Safe to re-run. Uses public.is_staff() and public.app_role() from migration-lock-roles.sql.
-- Run this only after the app code that signs file links and calls shop_login_email is live.

-- Keep login checks written as (select public.is_staff()). Without the select, Postgres repeats the
-- check for every row, which timed the job board out on Dec 22 2026.

begin;

-- ---------------------------------------------------------------------------
-- B1. Login helper, callable while signed out.
-- ---------------------------------------------------------------------------
create or replace function public.shop_login_email(p_username text)
returns text
language sql
stable
security definer
set search_path = public
as $fn$
  select t.login_email
  from public.technicians t
  where coalesce(t.active, true)
    and lower(trim(t.login_username)) = lower(trim(p_username))
    and coalesce(t.login_email, '') <> ''
  limit 1
$fn$;

revoke all on function public.shop_login_email(text) from public;
grant execute on function public.shop_login_email(text) to anon, authenticated;

do $grant_status$
begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'employee_shop_login_status'
  ) then
    grant execute on function public.employee_shop_login_status(text) to anon, authenticated;
  end if;
end
$grant_status$;

-- ---------------------------------------------------------------------------
-- B2. Drop open policies on shop tables, then staff policies.
-- ---------------------------------------------------------------------------
do $drop_open$
declare
  shop_tables text[] := array[
    'app_feedback',
    'b1610_face_to_face_refs',
    'company_calendar_events',
    'customers',
    'daily_notes',
    'due_date_changes',
    'employee_training_attendees',
    'employee_training_courses',
    'employee_training_files',
    'employee_training_hour_entries',
    'employee_training_skills',
    'employee_trainings',
    'employees',
    'flange_thickness_refs',
    'inventory',
    'itp_library_templates',
    'itp_templates',
    'job_assignment_history',
    'job_itp_items',
    'job_technicians',
    'lookup_values',
    'pcms_forms',
    'priority_queue',
    'profiles',
    'resource_documents',
    'status_priority_queue',
    'status_rework_log',
    'status_workflow_config',
    'technicians',
    'test_gauge_calibration_events',
    'test_gauges',
    'test_log_reports',
    'test_logs',
    'tool_calibration_events',
    'tool_calibrations',
    'valve_attachments',
    'valve_change_log',
    'valve_itp',
    'valve_outsourced_items',
    'valve_type_procedures',
    'valves'
  ];
  pol record;
begin
  for pol in
    select policyname, tablename, roles, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and tablename = any (shop_tables)
  loop
    if 'anon' = any (pol.roles) or 'public' = any (pol.roles) then
      execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
    elsif pol.roles = array['authenticated']::name[]
      and coalesce(pol.qual, 'true') = 'true'
      and coalesce(pol.with_check, 'true') = 'true' then
      execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
    end if;
  end loop;
end
$drop_open$;

do $staff_policies$
declare
  shop_tables text[] := array[
    'app_feedback',
    'b1610_face_to_face_refs',
    'company_calendar_events',
    'customers',
    'daily_notes',
    'due_date_changes',
    'employee_training_attendees',
    'employee_training_courses',
    'employee_training_files',
    'employee_training_hour_entries',
    'employee_training_skills',
    'employee_trainings',
    'employees',
    'flange_thickness_refs',
    'inventory',
    'itp_library_templates',
    'itp_templates',
    'job_assignment_history',
    'job_itp_items',
    'job_technicians',
    'lookup_values',
    'pcms_forms',
    'priority_queue',
    'profiles',
    'resource_documents',
    'status_priority_queue',
    'status_rework_log',
    'status_workflow_config',
    'technicians',
    'test_gauge_calibration_events',
    'test_gauges',
    'test_log_reports',
    'test_logs',
    'tool_calibration_events',
    'tool_calibrations',
    'valve_attachments',
    'valve_change_log',
    'valve_itp',
    'valve_outsourced_items',
    'valve_type_procedures',
    'valves'
  ];
  admin_delete text[] := array[
    'valves',
    'customers',
    'employees',
    'technicians',
    'itp_library_templates',
    'lookup_values'
  ];
  tbl text;
  delete_check text;
begin
  foreach tbl in array shop_tables loop
    if to_regclass('public.' || tbl) is null then
      continue;
    end if;

    execute format('alter table public.%I enable row level security', tbl);

    execute format('drop policy if exists staff_select on public.%I', tbl);
    execute format('drop policy if exists staff_insert on public.%I', tbl);
    execute format('drop policy if exists staff_update on public.%I', tbl);
    execute format('drop policy if exists staff_delete on public.%I', tbl);

    if tbl = 'profiles' then
      execute $pol$
        create policy staff_select
          on public.profiles
          for select
          to authenticated
          using ((select public.is_staff()) or id = auth.uid())
      $pol$;
      continue;
    end if;

    execute format(
      'create policy staff_select on public.%I for select to authenticated using ((select public.is_staff()))',
      tbl
    );

    if tbl = 'app_feedback' then
      execute $pol$
        create policy staff_insert
          on public.app_feedback
          for insert
          to authenticated
          with check (auth.uid() is not null)
      $pol$;
    elsif tbl = 'itp_library_templates' then
      execute $pol$
        create policy staff_insert
          on public.itp_library_templates
          for insert
          to authenticated
          with check ((select public.app_role()) in ('admin', 'manager'))
      $pol$;
      execute $pol$
        create policy staff_update
          on public.itp_library_templates
          for update
          to authenticated
          using ((select public.app_role()) in ('admin', 'manager'))
          with check ((select public.app_role()) in ('admin', 'manager'))
      $pol$;
    else
      execute format(
        'create policy staff_insert on public.%I for insert to authenticated with check ((select public.is_staff()))',
        tbl
      );
      execute format(
        'create policy staff_update on public.%I for update to authenticated using ((select public.is_staff())) with check ((select public.is_staff()))',
        tbl
      );
    end if;

    if tbl = 'app_feedback' then
      execute $pol$
        create policy staff_update
          on public.app_feedback
          for update
          to authenticated
          using ((select public.is_staff()))
          with check ((select public.is_staff()))
      $pol$;
    end if;

    if tbl = any (admin_delete) then
      delete_check := '(select public.app_role()) = ''admin''';
    else
      delete_check := '(select public.is_staff())';
    end if;

    execute format(
      'create policy staff_delete on public.%I for delete to authenticated using (%s)',
      tbl,
      delete_check
    );
  end loop;
end
$staff_policies$;

-- ---------------------------------------------------------------------------
-- B3. Customer portal. No policy selects from the same table it protects.
-- ---------------------------------------------------------------------------
create or replace function public.portal_customer_name()
returns text
language sql
stable
security definer
set search_path = public
as $fn$
  select cpu.customer_name
  from public.customer_portal_users cpu
  where cpu.auth_user_id = auth.uid()
    and coalesce(cpu.is_active, true)
  limit 1
$fn$;

revoke all on function public.portal_customer_name() from public, anon;
grant execute on function public.portal_customer_name() to authenticated;

do $portal_open$
declare
  portal_tables text[] := array[
    'customer_portal_users',
    'travelers',
    'traveler_basic_info',
    'traveler_valve_selection',
    'traveler_valve_specs',
    'traveler_welding',
    'traveler_other_parts',
    'traveler_parts_ordered',
    'traveler_testing_qc',
    'traveler_attachments',
    'traveler_parts'
  ];
  pol record;
begin
  for pol in
    select policyname, tablename, roles, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and tablename = any (portal_tables)
  loop
    if 'anon' = any (pol.roles) or 'public' = any (pol.roles) then
      execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
    elsif pol.roles = array['authenticated']::name[]
      and coalesce(pol.qual, 'true') = 'true'
      and coalesce(pol.with_check, 'true') = 'true' then
      execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
    end if;
  end loop;
end
$portal_open$;

alter table public.customer_portal_users enable row level security;
alter table public.travelers enable row level security;
alter table public.traveler_basic_info enable row level security;
alter table public.traveler_valve_selection enable row level security;
alter table public.traveler_valve_specs enable row level security;
alter table public.traveler_welding enable row level security;
alter table public.traveler_other_parts enable row level security;
alter table public.traveler_parts_ordered enable row level security;
alter table public.traveler_testing_qc enable row level security;
alter table public.traveler_attachments enable row level security;
alter table public.traveler_parts enable row level security;

drop policy if exists "customer_portal_users_self_select" on public.customer_portal_users;
create policy "customer_portal_users_self_select"
  on public.customer_portal_users
  for select
  to authenticated
  using (auth_user_id = auth.uid());

drop policy if exists "customer_portal_users_internal_full_access" on public.customer_portal_users;
create policy "customer_portal_users_internal_full_access"
  on public.customer_portal_users
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_internal_full_access" on public.travelers;
create policy "traveler_internal_full_access"
  on public.travelers
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_basic_info_internal_full_access" on public.traveler_basic_info;
create policy "traveler_basic_info_internal_full_access"
  on public.traveler_basic_info
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_valve_selection_internal_full_access" on public.traveler_valve_selection;
create policy "traveler_valve_selection_internal_full_access"
  on public.traveler_valve_selection
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_valve_specs_internal_full_access" on public.traveler_valve_specs;
create policy "traveler_valve_specs_internal_full_access"
  on public.traveler_valve_specs
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_welding_internal_full_access" on public.traveler_welding;
create policy "traveler_welding_internal_full_access"
  on public.traveler_welding
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_other_parts_internal_full_access" on public.traveler_other_parts;
create policy "traveler_other_parts_internal_full_access"
  on public.traveler_other_parts
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_parts_ordered_internal_full_access" on public.traveler_parts_ordered;
create policy "traveler_parts_ordered_internal_full_access"
  on public.traveler_parts_ordered
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_testing_qc_internal_full_access" on public.traveler_testing_qc;
create policy "traveler_testing_qc_internal_full_access"
  on public.traveler_testing_qc
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_attachments_internal_full_access" on public.traveler_attachments;
create policy "traveler_attachments_internal_full_access"
  on public.traveler_attachments
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_parts_internal_full_access" on public.traveler_parts;
create policy "traveler_parts_internal_full_access"
  on public.traveler_parts
  for all
  to authenticated
  using ((select public.is_staff()))
  with check ((select public.is_staff()));

drop policy if exists "traveler_customer_select_own" on public.travelers;
create policy "traveler_customer_select_own"
  on public.travelers
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = travelers.id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "traveler_basic_info_customer_select_own" on public.traveler_basic_info;
create policy "traveler_basic_info_customer_select_own"
  on public.traveler_basic_info
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and lower(trim(coalesce(customer, ''))) = lower(trim((select public.portal_customer_name())))
  );

drop policy if exists "traveler_valve_selection_customer_select_own" on public.traveler_valve_selection;
create policy "traveler_valve_selection_customer_select_own"
  on public.traveler_valve_selection
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = traveler_valve_selection.traveler_id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "traveler_valve_specs_customer_select_own" on public.traveler_valve_specs;
create policy "traveler_valve_specs_customer_select_own"
  on public.traveler_valve_specs
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = traveler_valve_specs.traveler_id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "traveler_welding_customer_select_own" on public.traveler_welding;
create policy "traveler_welding_customer_select_own"
  on public.traveler_welding
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = traveler_welding.traveler_id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "traveler_other_parts_customer_select_own" on public.traveler_other_parts;
create policy "traveler_other_parts_customer_select_own"
  on public.traveler_other_parts
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = traveler_other_parts.traveler_id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "traveler_parts_ordered_customer_select_own" on public.traveler_parts_ordered;
create policy "traveler_parts_ordered_customer_select_own"
  on public.traveler_parts_ordered
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = traveler_parts_ordered.traveler_id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "traveler_testing_qc_customer_select_own" on public.traveler_testing_qc;
create policy "traveler_testing_qc_customer_select_own"
  on public.traveler_testing_qc
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = traveler_testing_qc.traveler_id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "traveler_parts_customer_select_own" on public.traveler_parts;
create policy "traveler_parts_customer_select_own"
  on public.traveler_parts
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = traveler_parts.traveler_id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "traveler_attachments_customer_select_own" on public.traveler_attachments;
create policy "traveler_attachments_customer_select_own"
  on public.traveler_attachments
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.traveler_basic_info bi
      where bi.traveler_id = traveler_attachments.traveler_id
        and lower(trim(coalesce(bi.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "valves_customer_select_own" on public.valves;
create policy "valves_customer_select_own"
  on public.valves
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and lower(trim(coalesce(customer, ''))) = lower(trim((select public.portal_customer_name())))
  );

drop policy if exists "valve_itp_customer_select_own" on public.valve_itp;
create policy "valve_itp_customer_select_own"
  on public.valve_itp
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.valves v
      where v.id = valve_itp.valve_row_id
        and lower(trim(coalesce(v.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

drop policy if exists "job_itp_items_customer_select_own" on public.job_itp_items;
create policy "job_itp_items_customer_select_own"
  on public.job_itp_items
  for select
  to authenticated
  using (
    (select public.portal_customer_name()) is not null
    and exists (
      select 1
      from public.valves v
      where v.id = job_itp_items.valve_row_id
        and lower(trim(coalesce(v.customer, ''))) = lower(trim((select public.portal_customer_name())))
    )
  );

-- ---------------------------------------------------------------------------
-- B4. Private file buckets. Portal screens show traveler-attachments, not these buckets.
-- ---------------------------------------------------------------------------
update storage.buckets
set public = false
where id in ('valve-attachments', 'inventory-images');

do $storage_drop$
declare
  pol record;
  expr text;
begin
  for pol in
    select policyname, roles, qual, with_check
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
  loop
    expr := coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, '');
    if expr like '%valve-attachments%' or expr like '%inventory-images%' then
      execute format('drop policy if exists %I on storage.objects', pol.policyname);
    elsif ('anon' = any (pol.roles) or 'public' = any (pol.roles))
      and expr not like '%sales-documents%'
      and expr not like '%spec-documents%'
      and expr not like '%traveler-attachments%' then
      execute format('drop policy if exists %I on storage.objects', pol.policyname);
    end if;
  end loop;
end
$storage_drop$;

drop policy if exists "staff_select_shop_files" on storage.objects;
create policy "staff_select_shop_files"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id in ('valve-attachments', 'inventory-images')
    and (select public.is_staff())
  );

drop policy if exists "staff_insert_shop_files" on storage.objects;
create policy "staff_insert_shop_files"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id in ('valve-attachments', 'inventory-images')
    and (select public.is_staff())
  );

drop policy if exists "staff_update_shop_files" on storage.objects;
create policy "staff_update_shop_files"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id in ('valve-attachments', 'inventory-images')
    and (select public.is_staff())
  )
  with check (
    bucket_id in ('valve-attachments', 'inventory-images')
    and (select public.is_staff())
  );

drop policy if exists "staff_delete_shop_files" on storage.objects;
create policy "staff_delete_shop_files"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id in ('valve-attachments', 'inventory-images')
    and (select public.is_staff())
  );

commit;

-- B5. Check after this file has been run. Only the login function grants should remain for signed-out callers.
-- select schemaname, tablename, policyname, roles, cmd, qual, with_check
-- from pg_policies
-- where (schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects'))
--   and ('anon' = any (roles) or 'public' = any (roles))
-- order by schemaname, tablename, policyname;
