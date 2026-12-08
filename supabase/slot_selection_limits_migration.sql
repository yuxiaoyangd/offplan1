-- Weekly slot limits for existing databases. Existing slots remain unlimited.
begin;

alter table public.time_slots add column if not exists selection_limit integer;
alter table public.time_slots drop constraint if exists time_slots_selection_limit;
alter table public.time_slots add constraint time_slots_selection_limit check (selection_limit is null or (selection_limit > 0 and not is_required));

create index if not exists idx_rs_week_slot_selected on public.rider_schedules (week_id, slot_id, rider_id)
  where slot_id is not null and is_selected is true;

drop function if exists public.save_week_slot_rules(uuid, int, uuid[], uuid[], boolean[], boolean[]);
drop function if exists public.save_week_slot_rules(uuid, int, uuid[], uuid[], boolean[]);
create or replace function public.save_week_slot_rules(
  p_week_id uuid,
  p_required_slots int,
  p_default_slot_ids uuid[],
  p_slot_ids uuid[],
  p_selectable_flags boolean[],
  p_required_flags boolean[] default null,
  p_selection_limits integer[] default null
)
returns jsonb language plpgsql
as $$
declare
  v_slot_count int;
  v_requested_count int;
  v_default_count int;
  v_required_flags boolean[];
  v_selection_limits integer[];
  v_selection_counts jsonb;
  v_conflict_slot_name text;
  v_conflict_count bigint;
begin
  perform 1 from public.schedule_weeks where id = p_week_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', '排班周不存在');
  end if;

  if p_required_slots is null or p_required_slots < 0 or p_required_slots > 10 then
    return jsonb_build_object('success', false, 'message', '必选时段数需在 0 到 10 之间');
  end if;

  if p_slot_ids is null or p_selectable_flags is null then
    return jsonb_build_object('success', false, 'message', '时段数据不完整');
  end if;
  v_requested_count := coalesce(array_length(p_slot_ids, 1), 0);
  if v_requested_count <> coalesce(array_length(p_selectable_flags, 1), 0)
    or array_position(p_slot_ids, null) is not null
    or array_position(p_selectable_flags, null) is not null then
    return jsonb_build_object('success', false, 'message', '时段数据不完整');
  end if;

  select count(*) into v_slot_count from public.time_slots where week_id = p_week_id;
  if v_slot_count <> v_requested_count
    or (select count(distinct slot_id) from unnest(p_slot_ids) as requested(slot_id)) <> v_requested_count
    or exists (
      select 1
      from unnest(p_slot_ids) as requested(slot_id)
      left join public.time_slots ts on ts.id = requested.slot_id and ts.week_id = p_week_id
      where ts.id is null
    ) then
    return jsonb_build_object('success', false, 'message', '时段配置已变化，请刷新后重试');
  end if;

  -- Older clients may omit the new flags; retain mandatory settings on enabled slots.
  v_required_flags := coalesce(p_required_flags, array(
    select ts.is_required and desired.is_selectable
    from unnest(p_slot_ids, p_selectable_flags) with ordinality as desired(slot_id, is_selectable, ordinality)
    join public.time_slots ts on ts.id = desired.slot_id and ts.week_id = p_week_id
    order by desired.ordinality
  ));
  if coalesce(array_length(v_required_flags, 1), 0) <> v_requested_count
    or array_position(v_required_flags, null) is not null then
    return jsonb_build_object('success', false, 'message', '必选时段数据不完整');
  end if;
  if (select count(*) from unnest(v_required_flags) as flags(is_required) where is_required) > p_required_slots then
    return jsonb_build_object('success', false, 'message', '必选时段数量不能超过每天要求的时段数量');
  end if;
  if exists (
    select 1
    from unnest(p_slot_ids, p_selectable_flags, v_required_flags) as desired(slot_id, is_selectable, is_required)
    join public.time_slots ts on ts.id = desired.slot_id
    where desired.is_required and (not desired.is_selectable or not ts.is_active)
  ) then
    return jsonb_build_object('success', false, 'message', '必选时段必须是已启用的可选时段');
  end if;

  v_selection_limits := coalesce(p_selection_limits, array(
    select ts.selection_limit
    from unnest(p_slot_ids) with ordinality as desired(slot_id, ordinality)
    join public.time_slots ts on ts.id = desired.slot_id
    order by desired.ordinality
  ));
  if cardinality(v_selection_limits) <> v_requested_count then
    return jsonb_build_object('success', false, 'message', '时段名额数据不完整');
  end if;
  if exists (
    select 1 from unnest(v_selection_limits, v_required_flags) as desired(selection_limit, is_required)
    where desired.selection_limit <= 0 or (desired.selection_limit is not null and desired.is_required)
  ) then
    return jsonb_build_object('success', false, 'message', '时段名额须为正整数，必选时段须留空');
  end if;

  v_default_count := coalesce(array_length(p_default_slot_ids, 1), 0);
  if v_default_count > p_required_slots
    or (select count(distinct slot_id) from unnest(coalesce(p_default_slot_ids, array[]::uuid[])) as defaults(slot_id)) <> v_default_count
    or exists (
      select 1
      from unnest(coalesce(p_default_slot_ids, array[]::uuid[])) as defaults(slot_id)
      left join unnest(p_slot_ids, p_selectable_flags) as desired(slot_id, is_selectable)
        on desired.slot_id = defaults.slot_id
      where desired.slot_id is null or desired.is_selectable is not true
    ) then
    return jsonb_build_object('success', false, 'message', '默认时段必须是本周已开启的可选时段，且数量不能超过必选数量');
  end if;

  -- Check the current counts while holding the same week lock as rider submissions.
  v_selection_counts := public.get_week_slot_selection_counts(p_week_id);
  select ts.name, (v_selection_counts ->> ts.id::text)::bigint
  into v_conflict_slot_name, v_conflict_count
  from unnest(p_slot_ids, p_selectable_flags, v_selection_limits) as desired(slot_id, is_selectable, selection_limit)
  join public.time_slots ts on ts.id = desired.slot_id
  where ts.is_active and desired.is_selectable
    and desired.selection_limit < (v_selection_counts ->> ts.id::text)::bigint
  order by ts.sort_order, ts.id
  limit 1;
  if found then
    return jsonb_build_object(
      'success', false,
      'message', format('「%s」已选 %s 人，名额不能低于已选人数', v_conflict_slot_name, v_conflict_count),
      'slotSelectionCounts', v_selection_counts
    );
  end if;

  update public.time_slots ts
  set is_selectable = desired.is_selectable,
      is_required = desired.is_required,
      selection_limit = desired.selection_limit
  from unnest(p_slot_ids, p_selectable_flags, v_required_flags, v_selection_limits)
    as desired(slot_id, is_selectable, is_required, selection_limit)
  where ts.week_id = p_week_id and ts.id = desired.slot_id
    and (ts.is_selectable is distinct from desired.is_selectable
      or ts.is_required is distinct from desired.is_required
      or ts.selection_limit is distinct from desired.selection_limit);

  update public.schedule_weeks
  set required_slots = p_required_slots,
      default_slot_ids = coalesce(p_default_slot_ids, array[]::uuid[])
  where id = p_week_id;

  return jsonb_build_object('success', true);
end;
$$;

create or replace function public.get_week_slot_selection_counts(p_week_id uuid)
returns jsonb language sql stable
as $$
  select coalesce(jsonb_object_agg(slot_id, used), '{}'::jsonb)
  from (
    select rs.slot_id, count(distinct rs.rider_id) as used
    from public.rider_schedules rs
    join public.time_slots ts on ts.id = rs.slot_id and ts.week_id = rs.week_id
    where rs.week_id = p_week_id and rs.slot_id is not null and rs.is_selected is true
    group by rs.slot_id
  ) counts;
$$;

-- Called after taking the week lock. An existing selection already holds a place.
create or replace function public.get_full_week_slot(p_week_id uuid, p_rider_id text, p_slot_ids uuid[])
returns public.time_slots language sql stable
as $$
  select ts.*
  from public.time_slots ts
  where ts.week_id = p_week_id and ts.id = any(p_slot_ids) and ts.selection_limit is not null
    and not exists (
      select 1 from public.rider_schedules rs
      where rs.week_id = p_week_id and rs.slot_id = ts.id and rs.rider_id = p_rider_id and rs.is_selected is true
    )
    and (
      select count(distinct rs.rider_id) from public.rider_schedules rs
      where rs.week_id = p_week_id and rs.slot_id = ts.id and rs.is_selected is true
    ) >= ts.selection_limit
  order by ts.sort_order, ts.id
  limit 1;
$$;

-- 员工选择随机排休：保存统一出勤时段，但不占用任何具体排休日期名额
create or replace function public.choose_random_rest_preference(
  p_rider_id text,
  p_week_id uuid,
  p_slot_ids uuid[]
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_mode text;
  v_required_slots integer;
  v_week_start date;
  v_week_end date;
  v_valid_slot_count integer;
  v_day date;
  v_slot_id uuid;
  v_full_slot public.time_slots;
begin
  -- Serialize slot capacity checks and rule changes before locking the rider.
  perform 1 from public.schedule_weeks where id = p_week_id for no key update;

  select r.rest_preference_mode, sw.required_slots, sw.start_date, sw.end_date
  into v_mode, v_required_slots, v_week_start, v_week_end
  from public.riders r
  join public.schedule_weeks sw on sw.id = r.week_id
  where r.week_id = p_week_id and r.rider_id = p_rider_id
  for update of r;

  if not found then
    return jsonb_build_object('success', false, 'message', '骑手不在当前排班周');
  end if;

  if v_mode = 'specified' then
    return jsonb_build_object('success', false, 'message', '已提交指定排休，不能改为随机排休');
  end if;

  if v_mode = 'random' then
    return jsonb_build_object('success', true, 'mode', 'random');
  end if;

  if coalesce(array_length(p_slot_ids, 1), 0) <> v_required_slots then
    return jsonb_build_object('success', false, 'message', '请选择 ' || v_required_slots || ' 个统一出勤时段');
  end if;

  select count(distinct ts.id) into v_valid_slot_count
  from public.time_slots ts
  where ts.week_id = p_week_id
    and ts.is_active
    and ts.is_selectable
    and ts.id = any(coalesce(p_slot_ids, array[]::uuid[]));

  if v_valid_slot_count <> v_required_slots then
    return jsonb_build_object('success', false, 'message', '出勤时段无效或存在重复');
  end if;

  if exists (
    select 1 from public.time_slots ts
    where ts.week_id = p_week_id and ts.is_active and ts.is_selectable and ts.is_required
      and not (ts.id = any(coalesce(p_slot_ids, array[]::uuid[])))
  ) then
    return jsonb_build_object('success', false, 'message', '必须包含全部必选时段，请刷新后重新选择');
  end if;

  v_full_slot := public.get_full_week_slot(p_week_id, p_rider_id, p_slot_ids);
  if v_full_slot.id is not null then
    return jsonb_build_object('success', false, 'message', v_full_slot.name || '名额已满，请重新选择', 'fullSlotId', v_full_slot.id);
  end if;

  -- 随机的是休息日期，出勤时段仍然先统一写入整周。
  delete from public.rider_schedules
  where week_id = p_week_id and rider_id = p_rider_id;

  v_day := v_week_start;
  while v_day <= v_week_end loop
    foreach v_slot_id in array coalesce(p_slot_ids, array[]::uuid[])
    loop
      insert into public.rider_schedules (rider_id, week_id, work_date, slot_id, is_selected)
      values (p_rider_id, p_week_id, v_day, v_slot_id, true);
    end loop;
    v_day := v_day + 1;
  end loop;

  update public.riders
  set rest_preference_mode = 'random',
      preference_submitted_at = now()
  where week_id = p_week_id and rider_id = p_rider_id;

  return jsonb_build_object('success', true, 'mode', 'random');
end;
$$;

-- 员工指定排休并一次性套用整周统一出勤时段
create or replace function public.submit_specified_schedule(
  p_rider_id text,
  p_week_id uuid,
  p_rest_date date,
  p_slot_ids uuid[]
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_team_id uuid;
  v_mode text;
  v_required_slots integer;
  v_week_start date;
  v_week_end date;
  v_limit integer;
  v_used integer;
  v_day date;
  v_slot_id uuid;
  v_valid_slot_count integer;
  v_full_slot public.time_slots;
begin
  -- Serialize slot capacity checks and rule changes before locking the rider.
  perform 1 from public.schedule_weeks where id = p_week_id for no key update;

  select r.team_id, r.rest_preference_mode, sw.required_slots, sw.start_date, sw.end_date
  into v_team_id, v_mode, v_required_slots, v_week_start, v_week_end
  from public.riders r
  join public.schedule_weeks sw on sw.id = r.week_id
  where r.week_id = p_week_id and r.rider_id = p_rider_id
  for update of r;

  if not found then
    return jsonb_build_object('success', false, 'message', '骑手不在当前排班周');
  end if;

  if v_mode = 'random' then
    return jsonb_build_object('success', false, 'message', '已选择随机排休，不能指定排休');
  end if;

  if p_rest_date < v_week_start or p_rest_date > v_week_end then
    return jsonb_build_object('success', false, 'message', '排休日期不在当前排班周');
  end if;

  if coalesce(array_length(p_slot_ids, 1), 0) <> v_required_slots then
    return jsonb_build_object('success', false, 'message', '请选择 ' || v_required_slots || ' 个统一出勤时段');
  end if;

  select count(distinct ts.id) into v_valid_slot_count
  from public.time_slots ts
  where ts.week_id = p_week_id
    and ts.is_active
    and ts.is_selectable
    and ts.id = any(coalesce(p_slot_ids, array[]::uuid[]));

  if v_valid_slot_count <> v_required_slots then
    return jsonb_build_object('success', false, 'message', '出勤时段无效或存在重复');
  end if;

  if exists (
    select 1 from public.time_slots ts
    where ts.week_id = p_week_id and ts.is_active and ts.is_selectable and ts.is_required
      and not (ts.id = any(coalesce(p_slot_ids, array[]::uuid[])))
  ) then
    return jsonb_build_object('success', false, 'message', '必须包含全部必选时段，请刷新后重新选择');
  end if;

  v_full_slot := public.get_full_week_slot(p_week_id, p_rider_id, p_slot_ids);
  if v_full_slot.id is not null then
    return jsonb_build_object('success', false, 'message', v_full_slot.name || '名额已满，请重新选择', 'fullSlotId', v_full_slot.id);
  end if;

  select max_slots into v_limit
  from public.rest_day_limits
  where week_id = p_week_id and team_id = v_team_id and rest_date = p_rest_date;

  if v_limit is null then
    v_limit := public.ensure_default_day_limit(p_week_id, v_team_id, p_rest_date);
  end if;

  select max_slots into v_limit
  from public.rest_day_limits
  where week_id = p_week_id and team_id = v_team_id and rest_date = p_rest_date
  for update;

  select count(*) into v_used
  from public.rider_schedules rs
  join public.riders r
    on r.week_id = rs.week_id and r.rider_id = rs.rider_id
  where rs.week_id = p_week_id
    and r.team_id = v_team_id
    and rs.work_date = p_rest_date
    and rs.slot_id is null
    and rs.rider_id <> p_rider_id;

  if v_used >= v_limit then
    return jsonb_build_object('success', false, 'message', '该日期排休名额已满');
  end if;

  delete from public.rider_schedules
  where week_id = p_week_id and rider_id = p_rider_id;

  v_day := v_week_start;
  while v_day <= v_week_end loop
    if v_day = p_rest_date then
      insert into public.rider_schedules (rider_id, week_id, work_date, slot_id, is_selected)
      values (p_rider_id, p_week_id, v_day, null, null);
    else
      foreach v_slot_id in array coalesce(p_slot_ids, array[]::uuid[])
      loop
        insert into public.rider_schedules (rider_id, week_id, work_date, slot_id, is_selected)
        values (p_rider_id, p_week_id, v_day, v_slot_id, true);
      end loop;
    end if;
    v_day := v_day + 1;
  end loop;

  update public.riders
  set rest_preference_mode = 'specified',
      preference_submitted_at = now()
  where week_id = p_week_id and rider_id = p_rider_id;

  return jsonb_build_object('success', true, 'mode', 'specified', 'restDate', p_rest_date);
end;
$$;

create or replace function public.clone_week_slots(
  p_source_week_id uuid,
  p_target_week_id uuid
)
returns void language plpgsql
as $$
begin
  -- A new week's initial daily count must accommodate the copied mandatory slots.
  perform 1 from public.schedule_weeks where id = p_target_week_id for update;
  update public.schedule_weeks
  set required_slots = greatest(required_slots, (
    select count(*)::int from public.time_slots where week_id = p_source_week_id and is_required
  ))
  where id = p_target_week_id;

  insert into public.time_slots (week_id, name, start_time, end_time, sort_order, is_selectable, is_required, is_active, selection_limit)
  select p_target_week_id, name, start_time, end_time, sort_order, is_selectable, is_required, is_active, selection_limit
  from public.time_slots
  where week_id = p_source_week_id;
end;
$$;

revoke all on function public.save_week_slot_rules(uuid, int, uuid[], uuid[], boolean[], boolean[], int[])
  from public, anon, authenticated;
grant execute on function public.save_week_slot_rules(uuid, int, uuid[], uuid[], boolean[], boolean[], int[])
  to service_role;
revoke all on function public.get_full_week_slot(uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function public.get_week_slot_selection_counts(uuid) from public;
grant execute on function public.get_week_slot_selection_counts(uuid) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
