-- 时段达成明细：模板仅供管理端使用，排班周保存所选标准的副本。
begin;

create or replace function public.valid_slot_attendance_rules(p_rules jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  v_rule jsonb;
  v_window text;
  v_windows text[] := '{}';
begin
  if jsonb_typeof(p_rules) is distinct from 'array' then return false; end if;
  if jsonb_array_length(p_rules) = 0 then return false; end if;

  for v_rule in select value from jsonb_array_elements(p_rules) loop
    if jsonb_typeof(v_rule->'name') is distinct from 'string'
      or btrim(v_rule->>'name') = ''
      or jsonb_typeof(v_rule->'startTime') is distinct from 'string'
      or v_rule->>'startTime' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or jsonb_typeof(v_rule->'endTime') is distinct from 'string'
      or v_rule->>'endTime' !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
      or jsonb_typeof(v_rule->'minimumMinutes') is distinct from 'number'
      or v_rule->>'minimumMinutes' !~ '^[0-9]+$'
      or jsonb_typeof(v_rule->'minimumOrders') is distinct from 'number'
      or v_rule->>'minimumOrders' !~ '^[0-9]+$' then
      return false;
    end if;
    if (v_rule->>'minimumMinutes')::numeric > 1440 or (v_rule->>'minimumOrders')::numeric > 2147483647 then
      return false;
    end if;

    v_window := (v_rule->>'startTime') || '-' || coalesce(nullif(v_rule->>'endTime', '00:00'), '24:00');
    if v_window = any(v_windows) then return false; end if;
    v_windows := array_append(v_windows, v_window);
  end loop;
  return true;
end;
$$;

revoke all on function public.valid_slot_attendance_rules(jsonb) from public, anon, authenticated;
grant execute on function public.valid_slot_attendance_rules(jsonb) to service_role;

do $$
begin
  -- Only seed when the table is first installed, so reruns respect template deletion.
  if to_regclass('public.slot_attendance_standards') is null then
    create table public.slot_attendance_standards (
      id uuid primary key default gen_random_uuid(),
      name text not null check (btrim(name) <> ''),
      rules jsonb not null check (public.valid_slot_attendance_rules(rules))
    );

    insert into public.slot_attendance_standards (name, rules)
    select standard.name, jsonb_agg(jsonb_build_object(
      'name', slot.name, 'startTime', slot.start_time, 'endTime', slot.end_time,
      'minimumMinutes', slot.minimum_minutes, 'minimumOrders', slot.minimum_orders
    ) order by slot.ordinality)
    from (values
      ('同城核心时段标准（六安）', array[
        '早餐|07:00|10:30|120|2', '午高峰|10:30|13:30|120|3',
        '下午茶1|13:30|15:30|90|1', '下午茶2|15:30|17:30|90|1',
        '晚高峰|17:30|20:00|90|3', '夜宵1|20:00|22:00|60|2',
        '夜宵2|22:00|24:00|60|2', '夜宵3|00:00|04:00|60|2', '夜宵4|04:00|07:00|90|1'
      ]),
      ('一对一时段达成标准（六安）', array[
        '早餐1|07:00|10:30|120|2', '午高峰|10:30|13:30|120|2',
        '下午茶1|13:30|15:30|60|1', '下午茶2|15:30|17:30|60|1',
        '晚高峰|17:30|20:00|90|2', '夜宵1|20:00|22:00|60|1',
        '夜宵2|22:00|24:00|60|1', '夜宵3|00:00|03:00|60|1', '夜宵4|03:00|07:00|60|1'
      ])
    ) as standard(name, entries)
    cross join lateral unnest(standard.entries) with ordinality as entry(line, ordinality)
    cross join lateral (select
      split_part(entry.line, '|', 1) as name,
      split_part(entry.line, '|', 2) as start_time,
      split_part(entry.line, '|', 3) as end_time,
      split_part(entry.line, '|', 4)::integer as minimum_minutes,
      split_part(entry.line, '|', 5)::integer as minimum_orders,
      entry.ordinality
    ) as slot
    group by standard.name;
  end if;
end;
$$;

alter table public.slot_attendance_standards enable row level security;
revoke all on public.slot_attendance_standards from public, anon, authenticated;
grant select, insert, update, delete on public.slot_attendance_standards to service_role;

alter table public.schedule_weeks add column if not exists slot_attendance_standard jsonb;

drop function if exists public.save_week_slot_attendance_standard(uuid, uuid);

create or replace function public.save_week_slot_attendance_standard(
  p_week_id uuid,
  p_standard_id uuid,
  p_week_config jsonb default null
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_snapshot jsonb;
  v_unmatched text;
begin
  perform 1 from public.schedule_weeks where id = p_week_id for no key update;
  if not found then raise exception '排班周不存在'; end if;

  -- Reimport replaces this row before it changes the week's time slots.
  perform 1 from public.week_import_snapshots where week_id = p_week_id for share;
  if not found then
    raise exception '请先导入排班数据；如刚重新导入，请刷新后重试';
  end if;

  if p_standard_id is not null then
    select jsonb_build_object('name', name, 'rules', rules) into v_snapshot
    from public.slot_attendance_standards where id = p_standard_id;
    if not found then
      raise exception '该时段达成标准已删除，请重新选择';
    end if;

    select string_agg(slot.name, '、' order by slot.sort_order) into v_unmatched
    from public.time_slots slot
    where slot.week_id = p_week_id and not exists (
      select 1 from jsonb_array_elements(v_snapshot->'rules') as rule
      where (rule->>'startTime')::time = slot.start_time
        and coalesce(nullif(rule->>'endTime', '00:00'), '24:00')::time =
          case when slot.end_time = time '00:00' then time '24:00' else slot.end_time end
    );
    if v_unmatched is not null then
      raise exception '该标准未匹配：%', v_unmatched;
    end if;
  end if;

  update public.schedule_weeks set
    slot_attendance_standard = v_snapshot,
    name = coalesce(p_week_config->>'name', name),
    start_date = coalesce((p_week_config->>'start_date')::date, start_date),
    end_date = coalesce((p_week_config->>'end_date')::date, end_date),
    is_active = coalesce((p_week_config->>'is_active')::boolean, is_active),
    show_feedback_entry = coalesce((p_week_config->>'show_feedback_entry')::boolean, show_feedback_entry)
  where id = p_week_id;
  return v_snapshot;
end;
$$;

revoke all on function public.save_week_slot_attendance_standard(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_week_slot_attendance_standard(uuid, uuid, jsonb) to service_role;

create or replace function public.import_xls_week_with_attendance(
  p_week_id uuid,
  p_data jsonb,
  p_original_file_path text,
  p_original_file_name text,
  p_standard_id uuid default null,
  p_update_standard boolean default false
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_result jsonb;
  v_standard jsonb;
  v_previous_file_path text;
begin
  select slot_attendance_standard into v_standard
  from public.schedule_weeks where id = p_week_id for no key update;
  if not found then raise exception '排班周不存在'; end if;

  select original_file_path into v_previous_file_path
  from public.week_import_snapshots where week_id = p_week_id;

  v_result := public.import_xls_week(p_week_id, p_data);
  if v_result->>'success' is distinct from 'true' then
    raise exception '%', coalesce(v_result->>'message', '导入排班数据失败');
  end if;

  if p_update_standard then
    v_standard := public.save_week_slot_attendance_standard(p_week_id, p_standard_id);
  end if;

  update public.week_import_snapshots
  set original_file_path = p_original_file_path, original_file_name = p_original_file_name
  where week_id = p_week_id;
  if not found then raise exception '导入文档缺少可保存的原始数据'; end if;

  return v_result || jsonb_build_object(
    'slotAttendance', v_standard, 'previousOriginalFilePath', v_previous_file_path
  );
end;
$$;

revoke all on function public.import_xls_week_with_attendance(uuid, jsonb, text, text, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.import_xls_week_with_attendance(uuid, jsonb, text, text, uuid, boolean)
  to service_role;

commit;
