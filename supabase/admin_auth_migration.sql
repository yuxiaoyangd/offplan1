-- Run LAST, after the existing feature migrations. Never run schema.sql on an
-- existing database: it rebuilds tables. This migration preserves schedule data.
begin;

create table if not exists public.admin_login_codes (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  requester text not null check (char_length(requester) between 1 and 128),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index if not exists admin_login_codes_requester_idx on public.admin_login_codes (requester);
create index if not exists admin_login_codes_expiry_idx on public.admin_login_codes (expires_at);

create table if not exists public.admin_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  requester text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists admin_sessions_expiry_idx on public.admin_sessions (expires_at);

create table if not exists public.admin_auth_rate_limits (
  key text primary key,
  attempts integer not null,
  reset_at timestamptz not null
);

alter table public.admin_login_codes enable row level security;
alter table public.admin_sessions enable row level security;
alter table public.admin_auth_rate_limits enable row level security;
revoke all on public.admin_login_codes, public.admin_sessions, public.admin_auth_rate_limits from public, anon, authenticated;
grant all on public.admin_login_codes, public.admin_sessions, public.admin_auth_rate_limits to service_role;

create or replace function public.admin_auth_take_rate_limit(p_key text, p_limit integer, p_window_seconds integer)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  v_attempts integer;
  v_reset timestamptz;
  v_now timestamptz := clock_timestamp();
begin
  if p_limit < 1 or p_window_seconds < 1 or p_window_seconds > 86400 or char_length(p_key) <> 64 then
    raise exception 'Invalid rate limit parameters';
  end if;
  delete from public.admin_auth_rate_limits where reset_at < v_now - interval '1 day';
  insert into public.admin_auth_rate_limits as limits (key, attempts, reset_at)
  values (p_key, 1, v_now + make_interval(secs => p_window_seconds))
  on conflict (key) do update set
    attempts = case when limits.reset_at <= v_now then 1 else least(limits.attempts + 1, p_limit + 1) end,
    reset_at = case when limits.reset_at <= v_now then excluded.reset_at else limits.reset_at end
  returning attempts, reset_at into v_attempts, v_reset;
  return jsonb_build_object('allowed', v_attempts <= p_limit,
    'retryAfter', greatest(1, ceil(extract(epoch from v_reset - v_now))::integer));
end;
$$;

create or replace function public.admin_auth_issue_code(p_code_hash text, p_requester text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  v_expiry timestamptz := clock_timestamp() + interval '5 minutes';
begin
  if p_code_hash !~ '^[0-9a-f]{64}$' or p_requester is null or char_length(trim(p_requester)) not between 1 and 128 then
    raise exception 'Invalid code parameters';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_requester, 0));
  delete from public.admin_login_codes where expires_at <= clock_timestamp();
  delete from public.admin_sessions where expires_at <= clock_timestamp();
  -- Keep consumed hashes until expiry too, preventing a recently used numeric
  -- code from being reissued as somebody else's still-valid code.
  insert into public.admin_login_codes (code_hash, requester, expires_at)
  values (p_code_hash, p_requester, v_expiry)
  on conflict (code_hash) do nothing;
  if not found then return jsonb_build_object('success', false, 'collision', true); end if;
  update public.admin_login_codes set consumed_at = clock_timestamp()
    where requester = p_requester and code_hash <> p_code_hash and consumed_at is null;
  return jsonb_build_object('success', true, 'expiresAt', v_expiry);
end;
$$;

create or replace function public.admin_auth_consume_code(p_code_hash text, p_session_hash text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  v_requester text;
  v_expiry timestamptz := clock_timestamp() + interval '14 days';
begin
  -- An atomic conditional update: concurrent requests cannot consume twice.
  -- Session insertion is in the same transaction, so failures do not burn a code.
  update public.admin_login_codes set consumed_at = clock_timestamp()
    where code_hash = p_code_hash and consumed_at is null and expires_at > clock_timestamp()
    returning requester into v_requester;
  if not found then return jsonb_build_object('success', false); end if;
  insert into public.admin_sessions (token_hash, requester, expires_at)
    values (p_session_hash, v_requester, v_expiry);
  return jsonb_build_object('success', true, 'expiresAt', v_expiry);
end;
$$;

revoke all on function public.admin_auth_take_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.admin_auth_issue_code(text, text) from public, anon, authenticated;
revoke all on function public.admin_auth_consume_code(text, text) from public, anon, authenticated;
grant execute on function public.admin_auth_take_rate_limit(text, integer, integer),
  public.admin_auth_issue_code(text, text), public.admin_auth_consume_code(text, text) to service_role;

-- Public clients retain the reads required for the existing rider pages and
-- realtime, but all direct schedule writes now require the authenticated backend.
do $$
declare
  v_table text;
  v_policy record;
begin
  foreach v_table in array array['schedule_weeks', 'schedule_teams', 'time_slots', 'riders', 'rest_day_limits', 'rider_schedules', 'week_import_snapshots'] loop
    for v_policy in select policyname from pg_policies where schemaname = 'public' and tablename = v_table loop
      execute format('drop policy %I on public.%I', v_policy.policyname, v_table);
    end loop;
    execute format('alter table public.%I enable row level security', v_table);
    execute format('revoke all on public.%I from public, anon, authenticated', v_table);
    execute format('grant all on public.%I to service_role', v_table);
    if v_table <> 'week_import_snapshots' then
      execute format('grant select on public.%I to anon, authenticated', v_table);
      execute format('create policy "rider public read" on public.%I for select to anon, authenticated using (true)', v_table);
    end if;
  end loop;

  -- These optional tables exist only if the contract-end feature is installed.
  if to_regclass('public.contract_end_forms') is not null then
    revoke all on public.contract_end_forms from public, anon, authenticated;
    grant select on public.contract_end_forms to anon, authenticated;
    grant all on public.contract_end_forms to service_role;
  end if;
  if to_regclass('public.contract_end_submissions') is not null then
    revoke all on public.contract_end_submissions from public, anon, authenticated;
    grant insert on public.contract_end_submissions to anon, authenticated;
    grant all on public.contract_end_submissions to service_role;
    drop policy if exists "contract end submissions read" on public.contract_end_submissions;
    -- Retain the existing INSERT policy, which checks the form and reasons.
  end if;
end;
$$;

-- Remove PUBLIC's default EXECUTE privilege as well as explicit anon grants.
-- All existing project helpers and management RPCs are backend-only, except for
-- the two validated rider submission entry points below.
do $$
declare
  v_proc record;
begin
  for v_proc in select p.oid::regprocedure as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any(array[
      'set_updated_at', 'ensure_default_team', 'create_default_team_for_week',
      'import_xls_week', 'normalize_map_date_key', 'export_xls_week', 'clear_week_schedules',
      'get_week_riders', 'get_week_slots', 'toggle_slot_selectable', 'set_week_required_slots',
      'set_week_default_slots', 'save_week_slot_rules', 'switch_rider_slot', 'bulk_set_rider_rest',
      'bulk_clear_rider_rest', 'bulk_apply_default_slots', 'complete_week_schedules', 'bulk_apply_slot',
      'bulk_clear_rider_schedules', 'toggle_rider_slot', 'set_rider_rest', 'choose_random_rest_preference',
      'submit_specified_schedule', 'cancel_rider_rest', 'get_rider_week', 'get_week_rest_counts',
      'get_week_slot_counts', 'ensure_default_day_limit', 'clone_week_slots'
    ])
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_proc.signature);
    execute format('grant execute on function %s to service_role', v_proc.signature);
  end loop;
end;
$$;

-- Only these bounded rider actions need to write on behalf of anonymous riders.
-- Their existing validation and per-rider/per-day locking remain unchanged.
alter function public.choose_random_rest_preference(text, uuid, uuid[]) security definer;
alter function public.choose_random_rest_preference(text, uuid, uuid[]) set search_path = public, pg_temp;
alter function public.submit_specified_schedule(text, uuid, date, uuid[]) security definer;
alter function public.submit_specified_schedule(text, uuid, date, uuid[]) set search_path = public, pg_temp;
grant execute on function public.choose_random_rest_preference(text, uuid, uuid[]),
  public.submit_specified_schedule(text, uuid, date, uuid[]) to anon, authenticated;

-- Private workbook templates are available only through the admin backend.
drop policy if exists "xls templates select" on storage.objects;
drop policy if exists "xls templates insert" on storage.objects;
drop policy if exists "xls templates delete" on storage.objects;

notify pgrst, 'reload schema';
commit;
