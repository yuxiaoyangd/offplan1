// Deliberately exclude authentication tables, auth RPCs and all other buckets.
const TABLES = new Set([
  "schedule_weeks", "schedule_teams", "time_slots", "riders", "rest_day_limits",
  "rider_schedules", "week_import_snapshots", "contract_end_forms", "contract_end_submissions",
  "slot_attendance_standards",
]);
const RPCS = new Set([
  "import_xls_week", "import_xls_week_with_attendance", "export_xls_week", "bulk_apply_default_slots", "bulk_apply_slot",
  "bulk_set_rider_rest", "bulk_clear_rider_rest", "bulk_clear_rider_schedules",
  "complete_week_schedules", "clone_week_slots", "save_week_slot_rules", "submit_specified_schedule",
  "get_week_slot_selection_counts", "save_week_slot_attendance_standard",
]);

export function allowedAdminDataPath(parts: string[], method: string): boolean {
  if (parts.some((part) => !part || !/^[a-zA-Z0-9_.-]+$/.test(part) || part === "." || part === "..")) return false;
  if (parts[0] === "rest" && parts[1] === "v1") {
    if (parts.length === 3 && parts[2] === "rider_feedback") return method === "GET" || method === "HEAD";
    if (parts.length === 3 && TABLES.has(parts[2])) return ["GET", "HEAD", "POST", "PATCH", "DELETE"].includes(method);
    return parts.length === 4 && parts[2] === "rpc" && RPCS.has(parts[3]) && method === "POST";
  }
  if (parts[0] === "storage" && parts[1] === "v1" && parts[2] === "object" && parts[3] === "xls-templates") {
    if (parts.length === 4) return method === "DELETE";
    return parts.length === 6 && /^[0-9a-f-]{36}$/i.test(parts[4])
      && /^[a-zA-Z0-9-]+\.xlsx?$/.test(parts[5]) && ["GET", "HEAD", "POST"].includes(method);
  }
  return false;
}
