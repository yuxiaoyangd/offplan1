-- 为可选时段增加“必选”：保留已有排班和配置，现有时段默认不必选。
-- 已有数据库只需执行本文件；请在其他旧版排班迁移之后执行。
BEGIN;

alter table public.time_slots add column if not exists is_required boolean not null default false;
DO $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.time_slots'::regclass and conname = 'time_slots_required_selectable'
  ) then
    alter table public.time_slots add constraint time_slots_required_selectable
      check (not is_required or (is_selectable and is_active));
  end if;
end;
$$;

-- 移除旧签名；新签名的第六个参数有默认值，仍兼容旧客户端调用。
drop function if exists public.save_week_slot_rules(uuid, int, uuid[], uuid[], boolean[]);

create or replace function public.get_week_slots(p_week_id uuid)
returns jsonb language plpgsql
as $$
declare
  v_result jsonb;
begin
  select jsonb_agg(jsonb_build_object(
    'id', ts.id,
    'name', ts.name,
    'startTime', ts.start_time,
    'endTime', ts.end_time,
    'sortOrder', ts.sort_order,
    'isSelectable', ts.is_selectable,
    'isRequired', ts.is_required
  ) order by ts.sort_order)
  into v_result
  from public.time_slots ts
  where ts.week_id = p_week_id and ts.is_active = true;
  return coalesce(v_result, '[]'::jsonb);
end;
$$;

grant execute on function public.get_week_slots to anon, authenticated;

create or replace function public.toggle_slot_selectable(p_slot_id uuid)
returns jsonb language plpgsql
as $$
declare
  v_new boolean;
begin
  update public.time_slots
  set is_selectable = not is_selectable,
      is_required = case when is_selectable then false else is_required end
  where id = p_slot_id
  returning is_selectable into v_new;
  return jsonb_build_object('success', true, 'isSelectable', v_new);
end;
$$;

grant execute on function public.toggle_slot_selectable to anon, authenticated;

create or replace function public.set_week_required_slots(p_week_id uuid, p_required_slots int)
returns jsonb language plpgsql
as $$
begin
  perform 1 from public.schedule_weeks where id = p_week_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', '排班周不存在');
  end if;
  if p_required_slots is null or p_required_slots < 0 or p_required_slots > 10 then
    return jsonb_build_object('success', false, 'message', '必选时段数需在 0 到 10 之间');
  end if;
  if (select count(*) from public.time_slots where week_id = p_week_id and is_required) > p_required_slots then
    return jsonb_build_object('success', false, 'message', '必选时段数量不能超过每天要求的时段数量');
  end if;
  update public.schedule_weeks set required_slots = p_required_slots where id = p_week_id;
  return jsonb_build_object('success', true);
end;
$$;

grant execute on function public.set_week_required_slots to anon, authenticated;

create or replace function public.save_week_slot_rules(
  p_week_id uuid,
  p_required_slots int,
  p_default_slot_ids uuid[],
  p_slot_ids uuid[],
  p_selectable_flags boolean[],
  p_required_flags boolean[] default null
)
returns jsonb language plpgsql
as $$
declare
  v_slot_count int;
  v_requested_count int;
  v_default_count int;
  v_required_flags boolean[];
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

  update public.time_slots ts
  set is_selectable = desired.is_selectable,
      is_required = desired.is_required
  from unnest(p_slot_ids, p_selectable_flags, v_required_flags) as desired(slot_id, is_selectable, is_required)
  where ts.week_id = p_week_id and ts.id = desired.slot_id
    and (ts.is_selectable is distinct from desired.is_selectable
      or ts.is_required is distinct from desired.is_required);

  update public.schedule_weeks
  set required_slots = p_required_slots,
      default_slot_ids = coalesce(p_default_slot_ids, array[]::uuid[])
  where id = p_week_id;

  return jsonb_build_object('success', true);
end;
$$;

grant execute on function public.save_week_slot_rules to anon, authenticated;

create or replace function public.switch_rider_slot(
  p_rider_id text,
  p_week_id uuid,
  p_work_date date,
  p_old_slot_id uuid,
  p_new_slot_id uuid
)
returns jsonb language plpgsql
as $$
declare
  v_new_slot_selectable boolean;
begin
  perform 1 from public.schedule_weeks where id = p_week_id for share;
  if exists (
    select 1 from public.time_slots
    where id = p_old_slot_id and week_id = p_week_id and is_required
      and p_old_slot_id is distinct from p_new_slot_id
  ) then
    return jsonb_build_object('success', false, 'message', '该时段为必选时段，不可取消');
  end if;
  -- 检查新时段是否可选
  select is_selectable into v_new_slot_selectable
  from public.time_slots where id = p_new_slot_id and week_id = p_week_id and is_active;

  if not found or not v_new_slot_selectable then
    return jsonb_build_object('success', false, 'message', '该时段不可选');
  end if;

  -- 如果当天有排休记录，先删除
  delete from public.rider_schedules
  where week_id = p_week_id and rider_id = p_rider_id and work_date = p_work_date and slot_id is null;

  -- 删除旧时段
  delete from public.rider_schedules
  where week_id = p_week_id and rider_id = p_rider_id and work_date = p_work_date and slot_id = p_old_slot_id;

  -- 选择新时段
  insert into public.rider_schedules (rider_id, week_id, work_date, slot_id, is_selected)
  values (p_rider_id, p_week_id, p_work_date, p_new_slot_id, true)
  on conflict (rider_id, week_id, work_date, slot_id) where slot_id is not null
  do update set is_selected = true;

  return jsonb_build_object('success', true, 'selected', true);
end;
$$;

grant execute on function public.switch_rider_slot to anon, authenticated;

create or replace function public.toggle_rider_slot(
  p_rider_id text,
  p_week_id uuid,
  p_work_date date,
  p_slot_id uuid
)
returns jsonb language plpgsql
as $$
declare
  v_current boolean;
  v_slot_selectable boolean;
  v_slot_required boolean;
  v_required_slots int;
  v_current_selected_count int;
begin
  select required_slots into v_required_slots
  from public.schedule_weeks where id = p_week_id for share;
  if not found then
    return jsonb_build_object('success', false, 'message', '排班周不存在');
  end if;
  perform 1 from public.riders where week_id = p_week_id and rider_id = p_rider_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', '骑手不在当前排班周');
  end if;
  select is_selectable, is_required into v_slot_selectable, v_slot_required
  from public.time_slots where id = p_slot_id and week_id = p_week_id and is_active;
  if not found or not v_slot_selectable then
    return jsonb_build_object('success', false, 'message', '该时段不可选');
  end if;
  if not exists (
    select 1 from public.schedule_weeks
    where id = p_week_id and p_work_date between start_date and end_date
  ) then
    return jsonb_build_object('success', false, 'message', '日期不在当前排班周');
  end if;

  -- 获取当前状态
  select is_selected into v_current
  from public.rider_schedules
  where week_id = p_week_id and rider_id = p_rider_id and work_date = p_work_date and slot_id = p_slot_id;

  if v_current is true then
    if v_slot_required then
      return jsonb_build_object('success', false, 'message', '该时段为必选时段，不可取消');
    end if;
    -- 取消选择
    delete from public.rider_schedules
    where week_id = p_week_id and rider_id = p_rider_id and work_date = p_work_date and slot_id = p_slot_id;
    return jsonb_build_object('success', true, 'selected', false);
  else
    -- 选择前检查是否已达到上限
    if v_required_slots > 0 then
      select count(*) into v_current_selected_count
      from public.rider_schedules
      where week_id = p_week_id and rider_id = p_rider_id and work_date = p_work_date and slot_id is not null and is_selected = true;

      if v_current_selected_count >= v_required_slots then
        return jsonb_build_object('success', false, 'message', '每天只能选择 ' || v_required_slots || ' 个时段');
      end if;
    end if;

    -- Only clear rest after all validation succeeds.
    delete from public.rider_schedules
    where week_id = p_week_id and rider_id = p_rider_id and work_date = p_work_date and slot_id is null;

    -- 选择
    insert into public.rider_schedules (rider_id, week_id, work_date, slot_id, is_selected)
    values (p_rider_id, p_week_id, p_work_date, p_slot_id, true)
    on conflict (rider_id, week_id, work_date, slot_id) where slot_id is not null
    do update set is_selected = true;
    return jsonb_build_object('success', true, 'selected', true);
  end if;
end;
$$;

grant execute on function public.toggle_rider_slot to anon, authenticated;

create or replace function public.choose_random_rest_preference(
  p_rider_id text,
  p_week_id uuid,
  p_slot_ids uuid[]
)
returns jsonb language plpgsql
as $$
declare
  v_mode text;
  v_required_slots integer;
  v_week_start date;
  v_week_end date;
  v_valid_slot_count integer;
  v_day date;
  v_slot_id uuid;
begin
  -- Serialize rule changes with submissions before locking the rider.
  perform 1 from public.schedule_weeks where id = p_week_id for share;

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

grant execute on function public.choose_random_rest_preference to anon, authenticated;

create or replace function public.submit_specified_schedule(
  p_rider_id text,
  p_week_id uuid,
  p_rest_date date,
  p_slot_ids uuid[]
)
returns jsonb language plpgsql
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
begin
  -- Serialize rule changes with submissions before locking the rider.
  perform 1 from public.schedule_weeks where id = p_week_id for share;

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

grant execute on function public.submit_specified_schedule to anon, authenticated;

create or replace function public.complete_week_schedules(p_week_id uuid)
returns jsonb language plpgsql
as $$
declare
  v_defaults uuid[];
  v_mandatory uuid[];
  v_valid_defaults uuid[];
  v_required_slots integer;
  v_start date;
  v_end date;
  v_day date;
  v_rider record;
  v_team record;
  v_rest_date date;
  v_slot uuid;
  v_selected_count integer;
  v_rest_assigned integer := 0;
  v_rest_unassigned integer := 0;
  v_days_filled integer := 0;
  v_slots_added integer := 0;
begin
  select default_slot_ids, required_slots, start_date, end_date
  into v_defaults, v_required_slots, v_start, v_end
  from public.schedule_weeks
  where id = p_week_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'message', '排班周不存在');
  end if;

  select coalesce(array_agg(id order by sort_order, id), array[]::uuid[])
  into v_mandatory
  from public.time_slots
  where week_id = p_week_id and is_active and is_selectable and is_required;

  if cardinality(v_mandatory) > v_required_slots then
    return jsonb_build_object('success', false, 'message', '必选时段数量超过每天要求的时段数量，请先调整配置');
  end if;

  select array_agg(valid_default.id order by valid_default.first_ordinal)
  into v_valid_defaults
  from (
    select ts.id, min(defaults.ordinality) as first_ordinal
    from unnest(v_mandatory || coalesce(v_defaults, array[]::uuid[])) with ordinality as defaults(slot_id, ordinality)
    join public.time_slots ts
      on ts.id = defaults.slot_id
     and ts.week_id = p_week_id
     and ts.is_active
     and ts.is_selectable
    group by ts.id
  ) valid_default;

  if coalesce(array_length(v_valid_defaults, 1), 0) < v_required_slots then
    return jsonb_build_object(
      'success', false,
      'message', '有效必选和默认时段不足，请先完善时段配置'
    );
  end if;

  -- Preserve existing selections. A partially filled day must have room for all missing mandatory slots.
  -- Fully filled historical days remain unchanged; saving rules never rewrites submitted schedules.
  select r.name, selected.work_date into v_rider
  from (
    select rs.rider_id, rs.work_date, array_agg(rs.slot_id) as slot_ids, count(*) as selected_count
    from public.rider_schedules rs
    join public.time_slots ts on ts.id = rs.slot_id and ts.week_id = p_week_id and ts.is_active
    where rs.week_id = p_week_id and rs.is_selected is true
      and rs.work_date between v_start and v_end
    group by rs.rider_id, rs.work_date
  ) selected
  join public.riders r on r.week_id = p_week_id and r.rider_id = selected.rider_id and r.is_active
  where selected.selected_count < v_required_slots
    and selected.selected_count + (
      select count(*) from unnest(v_mandatory) as mandatory(slot_id)
      where not (mandatory.slot_id = any(selected.slot_ids))
    ) > v_required_slots
    and not exists (
      select 1 from public.rider_schedules rest
      where rest.week_id = p_week_id and rest.rider_id = selected.rider_id
        and rest.work_date = selected.work_date and rest.slot_id is null
    )
  order by selected.work_date, r.rider_id
  limit 1;
  if found then
    return jsonb_build_object('success', false, 'message',
      v_rider.name || ' 在 ' || v_rider.work_date::text || ' 的已有时段与必选时段合计超过每日数量，请先调整该日排班');
  end if;

  -- 先确保每个小队每天都有独立名额行，后续按剩余名额最多的日期分配。
  for v_team in
    select id from public.schedule_teams where week_id = p_week_id order by name, id
  loop
    v_day := v_start;
    while v_day <= v_end loop
      perform public.ensure_default_day_limit(p_week_id, v_team.id, v_day);
      v_day := v_day + 1;
    end loop;
  end loop;

  -- 随机排休优先，其余没有排休的人随后安排；同类按骑手编号稳定排序。
  for v_rider in
    select r.rider_id, r.team_id
    from public.riders r
    where r.week_id = p_week_id
      and r.is_active
      and not exists (
        select 1
        from public.rider_schedules rs
        where rs.week_id = p_week_id
          and rs.rider_id = r.rider_id
          and rs.slot_id is null
      )
    order by
      case r.rest_preference_mode when 'random' then 0 when 'specified' then 2 else 1 end,
      r.rider_id
  loop
    v_rest_date := null;

    select l.rest_date
    into v_rest_date
    from public.rest_day_limits l
    cross join lateral (
      select count(*)::integer as used
      from public.rider_schedules rs
      join public.riders used_rider
        on used_rider.week_id = rs.week_id
       and used_rider.rider_id = rs.rider_id
      where rs.week_id = p_week_id
        and used_rider.team_id = v_rider.team_id
        and rs.work_date = l.rest_date
        and rs.slot_id is null
    ) usage
    where l.week_id = p_week_id
      and l.team_id = v_rider.team_id
      and usage.used < l.max_slots
    order by (l.max_slots - usage.used) desc, l.rest_date
    limit 1
    for update of l;

    if v_rest_date is null then
      v_rest_unassigned := v_rest_unassigned + 1;
      continue;
    end if;

    delete from public.rider_schedules
    where week_id = p_week_id
      and rider_id = v_rider.rider_id
      and work_date = v_rest_date;

    insert into public.rider_schedules (rider_id, week_id, work_date, slot_id, is_selected)
    values (v_rider.rider_id, p_week_id, v_rest_date, null, null)
    on conflict (rider_id, week_id) where slot_id is null do nothing;

    v_rest_assigned := v_rest_assigned + 1;
  end loop;

  -- 再补时段：管理端套用的有效时段也算已有出勤，必选时段优先，再用默认时段补足缺额。
  for v_rider in
    select r.rider_id
    from public.riders r
    where r.week_id = p_week_id and r.is_active
    order by r.rider_id
  loop
    v_day := v_start;
    while v_day <= v_end loop
      if exists (
        select 1 from public.rider_schedules rs
        where rs.week_id = p_week_id
          and rs.rider_id = v_rider.rider_id
          and rs.work_date = v_day
          and rs.slot_id is null
      ) then
        v_day := v_day + 1;
        continue;
      end if;

      select count(*)::integer
      into v_selected_count
      from public.rider_schedules rs
      join public.time_slots ts on ts.id = rs.slot_id
      where rs.week_id = p_week_id
        and rs.rider_id = v_rider.rider_id
        and rs.work_date = v_day
        and rs.slot_id is not null
        and rs.is_selected is true
        and ts.week_id = p_week_id
        and ts.is_active;

      if v_selected_count < v_required_slots then
        v_days_filled := v_days_filled + 1;
        foreach v_slot in array coalesce(v_valid_defaults, array[]::uuid[])
        loop
          exit when v_selected_count >= v_required_slots;

          if not exists (
            select 1 from public.rider_schedules rs
            where rs.week_id = p_week_id
              and rs.rider_id = v_rider.rider_id
              and rs.work_date = v_day
              and rs.slot_id = v_slot
              and rs.is_selected is true
          ) then
            insert into public.rider_schedules (rider_id, week_id, work_date, slot_id, is_selected)
            values (v_rider.rider_id, p_week_id, v_day, v_slot, true)
            on conflict (rider_id, week_id, work_date, slot_id) where slot_id is not null
            do update set is_selected = true;

            v_selected_count := v_selected_count + 1;
            v_slots_added := v_slots_added + 1;
          end if;
        end loop;
      end if;

      v_day := v_day + 1;
    end loop;
  end loop;

  return jsonb_build_object(
    'success', true,
    'restAssigned', v_rest_assigned,
    'restUnassigned', v_rest_unassigned,
    'daysFilled', v_days_filled,
    'slotsAdded', v_slots_added
  );
end;
$$;

grant execute on function public.complete_week_schedules to anon, authenticated;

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

  insert into public.time_slots (week_id, name, start_time, end_time, sort_order, is_selectable, is_required, is_active)
  select p_target_week_id, name, start_time, end_time, sort_order, is_selectable, is_required, is_active
  from public.time_slots
  where week_id = p_source_week_id;
end;
$$;

grant execute on function public.clone_week_slots to anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
