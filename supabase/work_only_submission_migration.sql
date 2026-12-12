-- Allow riders to submit weekly attendance without requesting a rest day.
-- Apply on existing databases before deploying the matching frontend.
alter table public.riders drop constraint if exists riders_rest_preference_mode_check;
alter table public.riders add constraint riders_rest_preference_mode_check
  check (rest_preference_mode in ('random', 'specified', 'work_only'));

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

  if v_mode in ('specified', 'work_only') then
    return jsonb_build_object('success', false, 'message', '已提交排班，不能改为随机排休');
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

  if p_rest_date is not null and (p_rest_date < v_week_start or p_rest_date > v_week_end) then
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

  if p_rest_date is not null then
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
  set rest_preference_mode = case when p_rest_date is null then 'work_only' else 'specified' end,
      preference_submitted_at = now()
  where week_id = p_week_id and rider_id = p_rider_id;

  return jsonb_build_object('success', true, 'mode', case when p_rest_date is null then 'work_only' else 'specified' end, 'restDate', p_rest_date);
end;
$$;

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
      and r.rest_preference_mode is distinct from 'work_only'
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

notify pgrst, 'reload schema';
