-- Lock roles so nobody can make themselves Admin.
-- Checked version of Cursor's migration-lock-roles.sql (Dec 22).
-- Safe to re-run. Does not change anyone's role, name or username.
-- The SQL editor and the service role (edge functions) can still change anything.
--
-- BEFORE RUNNING, run this and make sure your own login shows is_admin = true:
--   select t.login_username, t.role, t.user_id, e.full_name, e.username
--   from public.technicians t
--   left join public.employees e on e.auth_user_id = t.user_id
--   where lower(trim(coalesce(t.role,''))) = 'admin';

begin;

-- True when the database call comes from a signed-out visitor or a signed-in app user.
-- False for the SQL editor and the service role used by edge functions.
create or replace function public.is_app_caller()
returns boolean
language sql
stable
set search_path = public
as $fn$
  select coalesce(nullif(current_setting('role', true), 'none'), current_user::text) in ('anon', 'authenticated');
$fn$;

-- Admin means technicians.role = 'admin' for this login.
-- Matches technicians.user_id, or a non-blank login name equal to the employee's username.
create or replace function public.is_shop_admin(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select uid is not null and exists (
    select 1
    from public.technicians t
    where coalesce(t.active, true) = true
      and lower(trim(coalesce(t.role, ''))) = 'admin'
      and (
        t.user_id = uid
        or (
          trim(coalesce(t.login_username, '')) <> ''
          and exists (
            select 1 from public.employees e
            where e.auth_user_id = uid
              and lower(trim(coalesce(e.username, ''))) = lower(trim(t.login_username))
          )
        )
      )
  );
$fn$;

revoke all on function public.is_shop_admin(uuid) from public, anon;
grant execute on function public.is_shop_admin(uuid) to authenticated;

-- Shop role for the signed-in user. technicians.role wins when a row is linked, otherwise profiles.role.
create or replace function public.app_role()
returns text
language sql
stable
security definer
set search_path = public
as $fn$
  select coalesce(
    (
      select lower(trim(t.role))
      from public.technicians t
      where coalesce(t.active, true) = true
        and nullif(trim(coalesce(t.role, '')), '') is not null
        and (
          t.user_id = auth.uid()
          or (
            trim(coalesce(t.login_username, '')) <> ''
            and exists (
              select 1 from public.employees e
              where e.auth_user_id = auth.uid()
                and lower(trim(coalesce(e.username, ''))) = lower(trim(t.login_username))
            )
          )
        )
      order by case when t.user_id = auth.uid() then 0 else 1 end
      limit 1
    ),
    (select lower(trim(p.role)) from public.profiles p where p.id = auth.uid()),
    ''
  );
$fn$;

revoke all on function public.app_role() from public, anon;
grant execute on function public.app_role() to authenticated;

-- Staff are shop users. A customer portal login is not staff.
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select
    auth.uid() is not null
    and not exists (
      select 1 from public.customer_portal_users cpu
      where cpu.auth_user_id = auth.uid()
        and coalesce(cpu.is_active, true) = true
    )
    and public.app_role() in ('admin', 'manager', 'supervisor', 'technician', 'sales');
$fn$;

revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;

-- 1. profiles: a user may still edit their own row, but not its role.
drop policy if exists "staff_own_profile_update" on public.profiles;
create policy "staff_own_profile_update"
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- New profiles made by app users always start as 'viewer' (the trigger below); the sign-up trigger is not affected.

create or replace function public.profiles_guard_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if not public.is_app_caller() or public.is_shop_admin(auth.uid()) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.role := 'viewer';
  elsif new.role is distinct from old.role then
    raise exception 'Only an admin can change a role.';
  end if;
  return new;
end;
$fn$;

drop trigger if exists profiles_guard_role on public.profiles;
create trigger profiles_guard_role
  before insert or update on public.profiles
  for each row execute function public.profiles_guard_role();

-- 2. technicians: role, login and active can only be changed by an admin.
-- (The repo has a "public update technicians" policy open to everyone, which would let anyone set role = 'admin'.)
create or replace function public.technicians_guard_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if not public.is_app_caller() or public.is_shop_admin(auth.uid()) then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Only an admin can remove a technician.';
  elsif tg_op = 'INSERT' then
    if lower(trim(coalesce(new.role, ''))) in ('admin', 'manager') or new.user_id is not null
       or trim(coalesce(new.login_username, '')) <> '' then
      raise exception 'Only an admin can add a technician with a login or an admin or manager role.';
    end if;
  elsif new.role is distinct from old.role
     or new.user_id is distinct from old.user_id
     or new.login_username is distinct from old.login_username
     or new.active is distinct from old.active then
    raise exception 'Only an admin can change a technician''s role, login or active status.';
  end if;
  return new;
end;
$fn$;

drop trigger if exists technicians_guard_role on public.technicians;
create trigger technicians_guard_role
  before insert or update or delete on public.technicians
  for each row execute function public.technicians_guard_role();

-- 3. employees: the username and the login link can only be changed by an admin.
-- (The repo's employees policies let anyone update any row, so a user could copy an admin's username.)
create or replace function public.employees_guard_login()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if not public.is_app_caller() or public.is_shop_admin(auth.uid()) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.auth_user_id is not null or trim(coalesce(new.username, '')) <> '' then
      raise exception 'Only an admin can add an employee with a login.';
    end if;
  elsif new.username is distinct from old.username
     or new.auth_user_id is distinct from old.auth_user_id then
    raise exception 'Only an admin can change an employee''s username or login.';
  end if;
  return new;
end;
$fn$;

drop trigger if exists employees_guard_login on public.employees;
create trigger employees_guard_login
  before insert or update on public.employees
  for each row execute function public.employees_guard_login();

commit;
