-- Copy Traveler templates onto the job-card valve types and mark the right defaults.
-- Run AFTER fix-itp-traveler-jobcard-none.sql (this file stamps today's date on the defaults).
-- Dec 22: Mike chose the Traveler versions as defaults, Twinseal included.
-- Safe to re-run. Does not delete rows or change any existing scope.
-- Run the SELECT results first if you want to check spellings, then let the rest apply.

begin;

-- Distinct job-card valve types currently on jobs.
select distinct valve_type
from public.valves
order by 1;

-- Current library templates.
select job_type, valve_type, name, is_default
from public.itp_library_templates
order by job_type, valve_type, name;

-- Copy each named Traveler template onto the job-card valve type jobs actually use.
-- Existing rows with the same job type + valve type + name are left alone.

insert into public.itp_library_templates (job_type, valve_type, name, is_default, scope, updated_at)
select src.job_type, dest.valve_type, src.name, false, src.scope, src.updated_at
from public.itp_library_templates src
cross join (values
  ('Pipeline Gate- Slab'),
  ('Pipeline Gate- Expanding')
) as dest(valve_type)
where src.name = 'Traveler - Pipeline Gate'
on conflict (job_type, valve_type, name) do nothing;

insert into public.itp_library_templates (job_type, valve_type, name, is_default, scope, updated_at)
select src.job_type, 'Piston Check', src.name, false, src.scope, src.updated_at
from public.itp_library_templates src
where src.name = 'Traveler - Piston Check'
on conflict (job_type, valve_type, name) do nothing;

insert into public.itp_library_templates (job_type, valve_type, name, is_default, scope, updated_at)
select src.job_type, 'Pressure Seal Gate', src.name, false, src.scope, src.updated_at
from public.itp_library_templates src
where src.name = 'Traveler - Pressure Seal Gate Valve'
on conflict (job_type, valve_type, name) do nothing;

insert into public.itp_library_templates (job_type, valve_type, name, is_default, scope, updated_at)
select src.job_type, 'Pressure Seal Globe', src.name, false, src.scope, src.updated_at
from public.itp_library_templates src
where src.name = 'Traveler - Pressure Seal Globe Valve'
on conflict (job_type, valve_type, name) do nothing;

insert into public.itp_library_templates (job_type, valve_type, name, is_default, scope, updated_at)
select src.job_type, 'Angle Globe', src.name, false, src.scope, src.updated_at
from public.itp_library_templates src
where src.name = 'Traveler - Angle Globe Valve'
on conflict (job_type, valve_type, name) do nothing;

insert into public.itp_library_templates (job_type, valve_type, name, is_default, scope, updated_at)
select src.job_type, 'Delayed Coker Ball', src.name, false, src.scope, src.updated_at
from public.itp_library_templates src
where src.name = 'Traveler - Delayed Coker - Isolation Ball Valve'
on conflict (job_type, valve_type, name) do nothing;

-- Leave Wedgeplug as it is.

-- One default per (job_type, valve_type). Clear the current defaults first.
update public.itp_library_templates
set is_default = false,
    updated_at = now()
where is_default = true
  and (
    (job_type = 'repair' and valve_type = 'Relief Valve' and name is distinct from 'Traveler - Relief Valve (ValveKeep form)')
    or (job_type = 'repair' and valve_type = 'Gate' and name is distinct from 'Traveler - Gate Valve')
    or (job_type = 'repair' and valve_type = 'Globe' and name is distinct from 'Traveler - Globe Valve')
    or (job_type = 'repair' and valve_type = 'Check' and name is distinct from 'Traveler - Check Valve')
    or (job_type = 'repair' and valve_type = 'Pipeline Gate- Slab' and name is distinct from 'Traveler - Pipeline Gate')
    or (job_type = 'repair' and valve_type = 'Pipeline Gate- Expanding' and name is distinct from 'Traveler - Pipeline Gate')
    or (job_type = 'repair' and valve_type = 'Piston Check' and name is distinct from 'Traveler - Piston Check')
    or (job_type = 'repair' and valve_type = 'Pressure Seal Gate' and name is distinct from 'Traveler - Pressure Seal Gate Valve')
    or (job_type = 'repair' and valve_type = 'Pressure Seal Globe' and name is distinct from 'Traveler - Pressure Seal Globe Valve')
    or (job_type = 'repair' and valve_type = 'Angle Globe' and name is distinct from 'Traveler - Angle Globe Valve')
    or (job_type = 'repair' and valve_type = 'Delayed Coker Ball' and name is distinct from 'Traveler - Delayed Coker - Isolation Ball Valve')
    or (job_type = 'repair' and valve_type = 'Twinseal' and name is distinct from 'Traveler - Twinseal')
  );

update public.itp_library_templates
set is_default = true,
    updated_at = now()
where (job_type, valve_type, name) in (
  ('repair', 'Relief Valve', 'Traveler - Relief Valve (ValveKeep form)'),
  ('repair', 'Gate', 'Traveler - Gate Valve'),
  ('repair', 'Globe', 'Traveler - Globe Valve'),
  ('repair', 'Check', 'Traveler - Check Valve'),
  ('repair', 'Pipeline Gate- Slab', 'Traveler - Pipeline Gate'),
  ('repair', 'Pipeline Gate- Expanding', 'Traveler - Pipeline Gate'),
  ('repair', 'Piston Check', 'Traveler - Piston Check'),
  ('repair', 'Pressure Seal Gate', 'Traveler - Pressure Seal Gate Valve'),
  ('repair', 'Pressure Seal Globe', 'Traveler - Pressure Seal Globe Valve'),
  ('repair', 'Angle Globe', 'Traveler - Angle Globe Valve'),
  ('repair', 'Delayed Coker Ball', 'Traveler - Delayed Coker - Isolation Ball Valve'),
  ('repair', 'Twinseal', 'Traveler - Twinseal')
);

commit;
