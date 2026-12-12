const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");
const createLoader = require("./helpers/load-ts.cjs");

let db;
let failSessionInsert = false;
const rpcCalls = [];
const sqlFile = (name) => fs.readFileSync(path.join(__dirname, "../supabase", name), "utf8");
const hash = () => randomBytes(32).toString("hex");
const query = async (sql, params = []) => (await db.query(sql, params)).rows;
const rpc = async (name, args) => (await query(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(",")}) as result`, args))[0].result;

// The HTTP handlers use the real SQL routines in an isolated Postgres engine.
// Supabase transport is replaced so no tests touch the configured live database.
const fakeDb = {
  rpc: async (name, args) => {
    rpcCalls.push(name);
    const order = {
      admin_auth_take_rate_limit: ["p_key", "p_limit", "p_window_seconds"],
      admin_auth_issue_code: ["p_code_hash", "p_requester"],
      admin_auth_consume_code: ["p_code_hash", "p_session_hash"],
    }[name];
    try { return { data: await rpc(name, order.map((key) => args[key])), error: null }; }
    catch (error) { return { data: null, error }; }
  },
  from(table) {
    assert.equal(table, "admin_sessions");
    let token;
    let expiry;
    let deleting = false;
    const builder = {
      async insert(row) {
        if (failSessionInsert) return { error: new Error("Database unavailable") };
        try {
          await query("insert into admin_sessions(token_hash,requester,expires_at) values ($1,$2,$3)",
            [row.token_hash, row.requester, row.expires_at]);
          return { error: null };
        } catch (error) { return { error }; }
      },
      select() { return builder; },
      delete() { deleting = true; return builder; },
      eq(column, value) { assert.equal(column, "token_hash"); token = value; return builder; },
      gt(column, value) { assert.equal(column, "expires_at"); expiry = value; return builder; },
      async maybeSingle() {
        return { data: (await query("select requester, expires_at from admin_sessions where token_hash=$1 and expires_at>$2", [token, expiry]))[0] || null, error: null };
      },
      then(resolve, reject) {
        assert.equal(deleting, true);
        return query("delete from admin_sessions where token_hash=$1", [token])
          .then(() => resolve({ error: null }), reject);
      },
    };
    return builder;
  },
};

const transportOverrides = {
  "@/lib/supabase-server": {
    createServerSupabase: () => fakeDb,
    getSupabaseServerConfig: () => ({ url: "https://db.test", key: "sb_secret_test_server_key" }),
  },
  // admin-auth imports the same module through a relative path.
  "./supabase-server": { createServerSupabase: () => fakeDb },
};
const load = createLoader(transportOverrides);
const core = load("lib/admin-auth-core.ts");
const auth = load("lib/admin-auth.ts");
const issue = load("app/api/admin/auth/issue-code/route.ts").POST;
const login = load("app/api/admin/auth/login/route.ts").POST;
const logout = load("app/api/admin/auth/logout/route.ts").POST;
const session = load("app/api/admin/auth/session/route.ts").GET;
const gateway = load("app/api/admin/data/[...path]/route.ts");
const exportXls = load("app/api/export-xls/route.ts").POST;
const request = (endpoint, body, options = {}) => new Request(`https://offplan.test${endpoint}`, {
  method: body === undefined ? "GET" : "POST",
  headers: { "Content-Type": "application/json", Origin: "https://offplan.test", ...options.headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const botRequest = (userId, key = process.env.WECOM_LOGIN_API_KEY) => request("/api/admin/auth/issue-code", { userId }, { headers: { Authorization: `Bearer ${key}` } });
const cookieOf = (response) => response.headers.get("set-cookie").split(";")[0];

before(async () => {
  process.env.ADMIN_AUTH_SECRET = "test-auth-secret-".repeat(3);
  process.env.WECOM_LOGIN_API_KEY = "test-robot-secret-".repeat(3);
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema storage;
    create table storage.buckets (id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects (id uuid default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    create publication supabase_realtime;
  `);
  // gen_random_uuid is built into Postgres; the production pgcrypto installation
  // statement is the only part unsupported by this isolated WASM fixture.
  await db.exec(sqlFile("schema.sql").replace("create extension if not exists pgcrypto;", ""));
  for (const file of ["contract_end_migration.sql", "contract_end_custom_reasons_migration.sql", "contract_end_multiselect_migration.sql"]) {
    await db.exec(sqlFile(file));
  }
  await db.exec(sqlFile("admin_auth_migration.sql"));
  await db.exec(sqlFile("slot_attendance_standards_migration.sql"));
});

beforeEach(async () => {
  delete process.env.ADMIN_FALLBACK_CODE;
  failSessionInsert = false;
  rpcCalls.length = 0;
  await db.exec("delete from admin_login_codes; delete from admin_sessions; delete from admin_auth_rate_limits;");
});
after(async () => { await db?.close(); });

test("migration is repeatable without clearing schedule data", async () => {
  const [{ id }] = await query("insert into schedule_weeks(start_date,end_date) values ('2026-12-07','2026-12-13') returning id");
  await db.exec(sqlFile("admin_auth_migration.sql"));
  assert.equal((await query("select id from schedule_weeks where id=$1", [id])).length, 1);
});

test("issuing a replacement invalidates only that sender's previous code", async () => {
  const a = hash(), b = hash(), other = hash();
  await rpc("admin_auth_issue_code", [a, "alice"]);
  await rpc("admin_auth_issue_code", [other, "bob"]);
  await rpc("admin_auth_issue_code", [b, "alice"]);
  assert.equal((await rpc("admin_auth_consume_code", [a, hash()])).success, false);
  assert.equal((await rpc("admin_auth_consume_code", [b, hash()])).success, true);
  assert.equal((await rpc("admin_auth_consume_code", [other, hash()])).success, true);
});

test("duplicate numeric codes cannot be issued, including consumed but unexpired codes", async () => {
  const code = hash();
  await rpc("admin_auth_issue_code", [code, "alice"]);
  assert.equal((await rpc("admin_auth_issue_code", [code, "bob"])).collision, true);
  await rpc("admin_auth_consume_code", [code, hash()]);
  assert.equal((await rpc("admin_auth_issue_code", [code, "bob"])).collision, true);
});

test("a code yields exactly one session under simultaneous consume requests", async () => {
  const code = hash();
  await rpc("admin_auth_issue_code", [code, "alice"]);
  const results = await Promise.all(Array.from({ length: 8 }, () => rpc("admin_auth_consume_code", [code, hash()])));
  assert.equal(results.filter((r) => r.success).length, 1);
  assert.equal((await query("select * from admin_sessions")).length, 1);
});

test("failed session insertion rolls back code consumption", async () => {
  const code = hash();
  await rpc("admin_auth_issue_code", [code, "alice"]);
  await assert.rejects(rpc("admin_auth_consume_code", [code, "invalid-token-hash"]));
  assert.equal((await rpc("admin_auth_consume_code", [code, hash()])).success, true);
});

test("expired codes fail and session expiry is fixed at fourteen days", async () => {
  const code = hash();
  await rpc("admin_auth_issue_code", [code, "alice"]);
  await query("update admin_login_codes set expires_at=now()-interval '1 second'");
  assert.equal((await rpc("admin_auth_consume_code", [code, hash()])).success, false);
  await rpc("admin_auth_issue_code", [hash(), "bob"]);
  const [{ code_hash }] = await query("select code_hash from admin_login_codes");
  await rpc("admin_auth_consume_code", [code_hash, hash()]);
  const [{ seconds }] = await query("select extract(epoch from expires_at-created_at)::float as seconds from admin_sessions");
  assert.ok(Math.abs(seconds - 14 * 86400) < 2);
});

test("persistent rate limit caps attempts and resets at the database window boundary", async () => {
  const key = hash();
  const results = await Promise.all(Array.from({ length: 12 }, () => rpc("admin_auth_take_rate_limit", [key, 3, 60])));
  assert.equal(results.filter((r) => r.allowed).length, 3);
  await query("update admin_auth_rate_limits set reset_at=now()-interval '1 second' where key=$1", [key]);
  assert.equal((await rpc("admin_auth_take_rate_limit", [key, 3, 60])).allowed, true);
});

test("anonymous clients cannot write schedules, read auth state, invoke management RPCs or read private submissions", async () => {
  for (const role of ["anon", "authenticated"]) {
    const [rights] = await query(`select
      has_table_privilege($1,'schedule_weeks','INSERT,UPDATE,DELETE') as schedule_write,
      has_table_privilege($1,'schedule_weeks','SELECT') as schedule_read,
      has_table_privilege($1,'admin_sessions','SELECT,INSERT,UPDATE,DELETE') as sessions,
      has_table_privilege($1,'week_import_snapshots','SELECT') as snapshots,
      has_table_privilege($1,'contract_end_submissions','SELECT') as submissions,
      has_table_privilege($1,'contract_end_submissions','INSERT') as submit_form,
      has_function_privilege($1,'complete_week_schedules(uuid)','EXECUTE') as complete,
      has_function_privilege($1,'admin_auth_issue_code(text,text)','EXECUTE') as issue,
      has_function_privilege($1,'choose_random_rest_preference(text,uuid,uuid[])','EXECUTE') as rider`, [role]);
    assert.deepEqual(rights, { schedule_write: false, schedule_read: true, sessions: false, snapshots: false, submissions: false, submit_form: true, complete: false, issue: false, rider: true });
  }
  await db.exec("set role anon");
  try {
    await assert.rejects(query("delete from schedule_weeks"), /permission denied/);
    await assert.rejects(query("select * from admin_login_codes"), /permission denied/);
    await assert.rejects(query("select admin_auth_issue_code($1,$2)", [hash(), "alice"]), /permission denied/);
  } finally { await db.exec("reset role"); }
});

test("anonymous riders still submit random and specified schedules after writes are locked down", async () => {
  const [{ id: week }] = await query("insert into schedule_weeks(start_date,end_date) values ('2026-12-14','2026-12-20') returning id");
  const [{ id: team }] = await query("select id from schedule_teams where week_id=$1", [week]);
  const [{ id: slot }] = await query("insert into time_slots(week_id,name,start_time,end_time) values ($1,'午高峰','10:00','12:00') returning id", [week]);
  await query("insert into riders(rider_id,week_id,team_id,name) values ('random-rider',$1,$2,'随机骑手'),('specified-rider',$1,$2,'指定骑手')", [week, team]);
  await db.exec("set role anon");
  try {
    assert.equal((await rpc("choose_random_rest_preference", ["random-rider", week, [slot]])).success, true);
    assert.equal((await rpc("submit_specified_schedule", ["specified-rider", week, "2026-12-15", [slot]])).success, true);
  } finally { await db.exec("reset role"); }
  const rows = await query("select rider_id,count(*)::int as total,count(*) filter(where slot_id is null)::int as rest from rider_schedules where week_id=$1 group by rider_id order by rider_id", [week]);
  assert.deepEqual(rows, [{ rider_id: "random-rider", total: 7, rest: 0 }, { rider_id: "specified-rider", total: 7, rest: 1 }]);
});

test("attendance-only submission saves seven work days and stays without rest after completion", async () => {
  await db.exec(sqlFile("work_only_submission_migration.sql"));
  const [{ id: week }] = await query("insert into schedule_weeks(start_date,end_date) values ('2028-01-03','2028-01-09') returning id");
  const [{ id: team }] = await query("select id from schedule_teams where week_id=$1", [week]);
  const [{ id: slot }] = await query("insert into time_slots(week_id,name,start_time,end_time) values ($1,'午高峰','10:00','12:00') returning id", [week]);
  await query("update schedule_weeks set default_slot_ids=array[$2]::uuid[] where id=$1", [week, slot]);
  await query("insert into riders(rider_id,week_id,team_id,name) values ('work-only',$1,$2,'仅出勤'),('with-rest',$1,$2,'正常排休')", [week, team]);
  await query("insert into rest_day_limits(week_id,team_id,rest_date,max_slots) values ($1,$2,'2028-01-03',0)", [week, team]);

  await db.exec("set role anon");
  try {
    assert.equal((await rpc("submit_specified_schedule", ["with-rest", week, "2028-01-03", [slot]])).success, false);
    assert.deepEqual(await rpc("submit_specified_schedule", ["work-only", week, null, [slot]]),
      { success: true, mode: "work_only", restDate: null });
    assert.equal((await rpc("submit_specified_schedule", ["with-rest", week, "2028-01-04", [slot]])).success, true);
  } finally { await db.exec("reset role"); }

  const before = await query("select count(*)::int as total, count(*) filter(where slot_id is null)::int as rest from rider_schedules where week_id=$1 and rider_id='work-only'", [week]);
  assert.deepEqual(before, [{ total: 7, rest: 0 }]);
  assert.deepEqual(await query("select rest_preference_mode from riders where week_id=$1 and rider_id='work-only'", [week]),
    [{ rest_preference_mode: "work_only" }]);
  assert.equal((await rpc("complete_week_schedules", [week])).success, true);
  const after = await query("select count(*)::int as total, count(*) filter(where slot_id is null)::int as rest from rider_schedules where week_id=$1 and rider_id='work-only'", [week]);
  assert.deepEqual(after, [{ total: 7, rest: 0 }]);
});

test("weekly slot limits count each rider once across both submission modes and reopen after clearing", async () => {
  const [{ id: week }] = await query("insert into schedule_weeks(start_date,end_date) values ('2027-01-11','2027-01-17') returning id");
  const [{ id: team }] = await query("select id from schedule_teams where week_id=$1", [week]);
  const [{ id: slot }] = await query("insert into time_slots(week_id,name,start_time,end_time) values ($1,'午高峰','10:00','12:00') returning id", [week]);
  await query(`insert into riders(rider_id,week_id,team_id,name) values
    ('first',$1,$2,'骑手甲'),('second',$1,$2,'骑手乙'),('third',$1,$2,'骑手丙')`, [week, team]);
  assert.equal((await rpc("choose_random_rest_preference", ["first", week, [slot]])).success, true);

  await db.exec(sqlFile("slot_selection_limits_migration.sql"));
  assert.deepEqual(await query("select selection_limit from time_slots where id=$1", [slot]), [{ selection_limit: null }]);
  await db.exec("set role service_role");
  try {
    const rules = [week, 1, [], [slot], [true]];
    assert.equal((await rpc("save_week_slot_rules", [...rules, [false], [0]])).success, false);
    assert.equal((await rpc("save_week_slot_rules", [...rules, [true], [2]])).success, false);
    assert.equal((await rpc("save_week_slot_rules", [...rules, [false], [2]])).success, true);
    assert.equal((await rpc("save_week_slot_rules", [...rules, [false]])).success, true);
    const [{ id: copiedWeek }] = await query("insert into schedule_weeks(start_date,end_date) values ('2027-01-18','2027-01-24') returning id");
    await rpc("clone_week_slots", [week, copiedWeek]);
    assert.deepEqual(await query("select selection_limit from time_slots where week_id=$1", [copiedWeek]), [{ selection_limit: 2 }]);
  } finally { await db.exec("reset role"); }

  await db.exec(sqlFile("slot_selection_limits_migration.sql"));
  await db.exec("set role anon");
  try {
    assert.deepEqual(await rpc("get_week_slot_selection_counts", [week]), { [slot]: 1 });
    await assert.rejects(rpc("save_week_slot_rules", [week, 1, [], [slot], [true], [false], [null]]), /permission denied/);
    assert.equal((await rpc("submit_specified_schedule", ["second", week, "2027-01-12", [slot]])).success, true);
    assert.equal((await rpc("submit_specified_schedule", ["second", week, "2027-01-13", [slot]])).success, true);
    assert.deepEqual(await rpc("get_week_slot_selection_counts", [week]), { [slot]: 2 });
    assert.equal((await rpc("choose_random_rest_preference", ["third", week, [slot]])).fullSlotId, slot);
    assert.equal((await rpc("submit_specified_schedule", ["third", week, "2027-01-14", [slot]])).fullSlotId, slot);
    assert.deepEqual(await query("select id from rider_schedules where week_id=$1 and rider_id='third'", [week]), []);
  } finally { await db.exec("reset role"); }

  const rejected = await rpc("save_week_slot_rules", [week, 2, [slot], [slot], [true], [false], [1]]);
  assert.equal(rejected.success, false);
  assert.match(rejected.message, /午高峰.*2 人/);
  assert.deepEqual(rejected.slotSelectionCounts, { [slot]: 2 });
  assert.deepEqual(await query("select selection_limit from time_slots where id=$1", [slot]), [{ selection_limit: 2 }]);
  assert.deepEqual(await query("select required_slots, default_slot_ids from schedule_weeks where id=$1", [week]),
    [{ required_slots: 1, default_slot_ids: [] }]);
  assert.equal((await rpc("save_week_slot_rules", [week, 1, [], [slot], [true], [false], [2]])).success, true);

  await rpc("bulk_clear_rider_schedules", [week, ["first"]]);
  assert.deepEqual(await rpc("get_week_slot_selection_counts", [week]), { [slot]: 1 });
  assert.equal((await rpc("choose_random_rest_preference", ["third", week, [slot]])).success, true);
  assert.equal((await rpc("save_week_slot_rules", [week, 1, [], [slot], [true], [false], [null]])).success, true);
  assert.deepEqual(await rpc("get_week_slot_selection_counts", [week]), { [slot]: 2 });
});

test("backend role can still create weeks and import/export templates after permission migration", async () => {
  await db.exec("set role service_role");
  try {
    const [{ id: week }] = await query("insert into schedule_weeks(start_date,end_date) values ('2027-01-04','2027-01-10') returning id");
    const payload = {
      weekStart: "2027-01-04", weekEnd: "2027-01-10", teams: [], riderTeams: [],
      slots: [{ name: "午高峰", startTime: "10:00", endTime: "12:00", sortOrder: 1 }],
      entries: [{ riderId: "imported", riderName: "导入骑手", date: "20270104", selections: [1] }],
      snapshot: { header: ["骑手ID", "姓名", "日期", "午高峰"], rows: [["imported", "导入骑手", "20270104", "1"]] },
      baseColumnCount: 3, slotLabels: ["午高峰"], slotColumnIndexes: [3],
    };
    const result = await rpc("import_xls_week", [week, payload]);
    assert.equal(result.success, true);
    assert.equal(result.riderCount, 1);
    assert.equal((await query("select * from week_import_snapshots where week_id=$1", [week])).length, 1);
    const exported = await rpc("export_xls_week", [week]);
    assert.equal(exported.generated, false);
    assert.deepEqual(exported.header, payload.snapshot.header);
    assert.deepEqual(exported.rows, payload.snapshot.rows);
  } finally { await db.exec("reset role"); }
});

test("only matching imported weeks can publish a private attendance standard snapshot", async () => {
  const { unmatchedAttendanceSlots, indexSlotAttendanceRules, slotTimeKey } = load("lib/slot-attendance.ts");
  const [{ id: week }] = await query("insert into schedule_weeks(start_date,end_date) values ('2027-02-01','2027-02-07') returning id");
  let snapshot;
  let standardId;
  await db.exec("set role service_role");
  try {
    const standards = await query("select id,name,rules from slot_attendance_standards");
    assert.equal(standards.length, 2);
    const core = standards.find((row) => row.name.startsWith("同城核心"));
    const oneToOne = standards.find((row) => row.name.startsWith("一对一"));
    assert.equal(core.rules.length, 9);
    assert.equal(oneToOne.rules.length, 9);
    standardId = oneToOne.id;
    await assert.rejects(rpc("save_week_slot_attendance_standard", [week, standardId]), /请先导入排班数据/);
    assert.equal(slotTimeKey("7:00", "10:30"), slotTimeKey("07:00:00", "10:30:00"));
    const slots = [
      { name: "午高峰", startTime: "10:30", endTime: "13:30", sortOrder: 1 },
      { name: "夜宵2", startTime: "22:00", endTime: "00:00", sortOrder: 2 },
      { name: "夜宵3", startTime: "00:00", endTime: "03:00", sortOrder: 3 },
      { name: "凌晨班", startTime: "03:00", endTime: "07:00", sortOrder: 4 },
    ];
    assert.deepEqual(unmatchedAttendanceSlots(slots, core.rules).map((slot) => slot.name), ["夜宵3", "凌晨班"]);
    assert.deepEqual(unmatchedAttendanceSlots(slots, oneToOne.rules), []);
    const payload = {
      weekStart: "2027-02-01", weekEnd: "2027-02-07", teams: [], riderTeams: [], slots,
      entries: [{ riderId: "attendance-rider", riderName: "骑手", date: "20270201", selections: [1, 0, 0, 0] }],
      snapshot: { header: ["骑手ID", "姓名", "日期", ...slots.map((slot) => slot.name)], rows: [["attendance-rider", "骑手", "20270201", "1", "0", "0", "0"]] },
      baseColumnCount: 3, slotLabels: slots.map((slot) => slot.name), slotColumnIndexes: [3, 4, 5, 6],
    };
    const originalPath = `${week}/unconfigured.xlsx`;
    await assert.rejects(rpc("import_xls_week_with_attendance", [week, payload, originalPath, "首次导入.xlsx", core.id, true]), /夜宵3、凌晨班/);
    assert.deepEqual(await query("select week_id from week_import_snapshots where week_id=$1", [week]), []);
    assert.deepEqual(await query("select id from time_slots where week_id=$1", [week]), []);

    const unconfigured = await rpc("import_xls_week_with_attendance", [week, payload, originalPath, "首次导入.xlsx"]);
    assert.equal(unconfigured.success, true);
    assert.equal(unconfigured.slotAttendance, null);
    const config = { name: "联合保存", start_date: "2027-02-01", end_date: "2027-02-07", is_active: false, show_feedback_entry: true };
    await assert.rejects(rpc("save_week_slot_attendance_standard", [week, core.id, config]), /夜宵3、凌晨班/);
    const [initial] = await query("select name,is_active,show_feedback_entry,slot_attendance_standard from schedule_weeks where id=$1", [week]);
    assert.deepEqual(initial, { name: "", is_active: true, show_feedback_entry: false, slot_attendance_standard: null });

    const configuredPath = `${week}/configured.xlsx`;
    const configured = await rpc("import_xls_week_with_attendance", [week, payload, configuredPath, "选用标准.xlsx", standardId, true]);
    assert.equal(configured.previousOriginalFilePath, originalPath);
    assert.deepEqual(configured.slotAttendance, { name: oneToOne.name, rules: oneToOne.rules });
    assert.deepEqual(await query("select original_file_path,original_file_name from week_import_snapshots where week_id=$1", [week]),
      [{ original_file_path: configuredPath, original_file_name: "选用标准.xlsx" }]);
    snapshot = await rpc("save_week_slot_attendance_standard", [week, standardId, config]);
    assert.deepEqual(snapshot, { name: oneToOne.name, rules: oneToOne.rules });
    const [saved] = await query("select name,start_date::text,end_date::text,is_active,show_feedback_entry from schedule_weeks where id=$1", [week]);
    assert.deepEqual(saved, config);
    const matched = indexSlotAttendanceRules(snapshot.rules);
    assert.equal(matched.get(slotTimeKey("10:30:00", "13:30:00")).minimumOrders, 2);
    assert.equal(matched.get(slotTimeKey("22:00:00", "00:00:00")).minimumMinutes, 60);
    const night = oneToOne.rules.find((rule) => rule.name === "夜宵2");
    await assert.rejects(query("insert into slot_attendance_standards(name,rules) values ('重复时段',$1)",
      [JSON.stringify([night, { ...night, endTime: "00:00" }])]), /check constraint/);
    await query("update slot_attendance_standards set name='已更名' where id=$1", [standardId]);
    await query("delete from slot_attendance_standards where id=$1", [standardId]);
  } finally { await db.exec("reset role"); }

  await db.exec(sqlFile("slot_attendance_standards_migration.sql"));
  assert.equal((await query("select id from slot_attendance_standards where id=$1 or name like '一对一%'", [standardId])).length, 0);

  await db.exec("set role anon");
  try {
    const [{ slot_attendance_standard: published }] = await query("select slot_attendance_standard from schedule_weeks where id=$1", [week]);
    assert.deepEqual(published, snapshot);
    await assert.rejects(query("select * from slot_attendance_standards"), /permission denied/);
    await assert.rejects(rpc("save_week_slot_attendance_standard", [week, null]), /permission denied/);
    await assert.rejects(rpc("import_xls_week_with_attendance", [week, {}, "example.xlsx", "example.xlsx"]), /permission denied/);
  } finally { await db.exec("reset role"); }

  assert.equal(await rpc("save_week_slot_attendance_standard", [week, null]), null);
  assert.deepEqual(await query("select name,show_feedback_entry,slot_attendance_standard from schedule_weeks where id=$1", [week]),
    [{ name: "联合保存", show_feedback_entry: true, slot_attendance_standard: null }]);
});

test("anonymous contract-end form submission stays available while result reads and edits are denied", async () => {
  const [{ id: form }] = await query("insert into contract_end_forms(title,is_open) values ('测试表单',true) returning id");
  await db.exec("set role anon");
  try {
    await query(`insert into contract_end_submissions(form_id,rider_name,satisfaction,reason,reason_label,selected_reasons)
      values ($1,'测试骑手',3,'income','收入或结算',$2)`, [form, [{ id: "income", label: "收入或结算" }]]);
    await assert.rejects(query("select * from contract_end_submissions"), /permission denied/);
    await assert.rejects(query("update contract_end_forms set title='被修改' where id=$1", [form]), /permission denied/);
  } finally { await db.exec("reset role"); }
  assert.equal((await query("select * from contract_end_submissions where form_id=$1", [form])).length, 1);
});

test("issue API authenticates the robot, accepts arbitrary senders, and rate limits repeat issuance", async () => {
  assert.equal((await issue(botRequest("any-new-user", "wrong"))).status, 401);
  assert.equal((await issue(botRequest(""))).status, 400);
  const response = await issue(botRequest("any-new-user"));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.match(result.code, /^\d{6}$/);
  assert.equal(result.expiresIn, 300);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const repeat = await issue(botRequest("any-new-user"));
  assert.equal(repeat.status, 429);
  assert.ok(Number(repeat.headers.get("retry-after")) > 0);
  assert.equal((await issue(botRequest("another-new-user"))).status, 200);
});

test("login accepts leading zeros, sets a two-week cookie, rejects replay, and logout revokes server state", async () => {
  await rpc("admin_auth_issue_code", [core.authDigest("code", "000123", process.env.ADMIN_AUTH_SECRET), "alice"]);
  const loggedIn = await login(request("/api/admin/auth/login", { code: "000123" }));
  assert.equal(loggedIn.status, 200);
  const cookie = cookieOf(loggedIn);
  assert.match(loggedIn.headers.get("set-cookie"), /Max-Age=1209600/i);
  assert.match(loggedIn.headers.get("set-cookie"), /HttpOnly/i);
  assert.equal((await session(request("/api/admin/auth/session", undefined, { headers: { Cookie: cookie } }))).status, 200);
  assert.equal((await login(request("/api/admin/auth/login", { code: "000123" }))).status, 401);
  const loggedOut = await logout(request("/api/admin/auth/logout", {}, { headers: { Cookie: cookie } }));
  assert.equal(loggedOut.status, 200);
  assert.match(loggedOut.headers.get("set-cookie"), /Max-Age=0/i);
  assert.equal((await session(request("/api/admin/auth/session", undefined, { headers: { Cookie: cookie } }))).status, 401);
});

test("fallback code with leading zeros is reusable and creates separate fourteen-day sessions", async () => {
  process.env.ADMIN_FALLBACK_CODE = "000001";
  const first = await login(request("/api/admin/auth/login", { code: "000001" }));
  const second = await login(request("/api/admin/auth/login", { code: "000001" }));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.notEqual(cookieOf(first), cookieOf(second));
  assert.match(first.headers.get("set-cookie"), /Max-Age=1209600/i);
  assert.match(first.headers.get("set-cookie"), /HttpOnly/i);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(await first.json()).sort(), ["expiresAt", "success"]);
  const rows = await query("select requester,extract(epoch from expires_at-created_at)::float as seconds from admin_sessions");
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.requester === "fallback" && Math.abs(row.seconds - 14 * 86400) < 2));
  assert.equal((await query("select * from admin_login_codes")).length, 0);
  assert.ok(!rpcCalls.includes("admin_auth_consume_code"));
  for (const cookie of [cookieOf(first), cookieOf(second)]) {
    assert.equal((await session(request("/api/admin/auth/session", undefined, { headers: { Cookie: cookie } }))).status, 200);
  }
  assert.equal((await logout(request("/api/admin/auth/logout", {}, { headers: { Cookie: cookieOf(first) } }))).status, 200);
  assert.equal((await session(request("/api/admin/auth/session", undefined, { headers: { Cookie: cookieOf(first) } }))).status, 401);
  assert.equal((await session(request("/api/admin/auth/session", undefined, { headers: { Cookie: cookieOf(second) } }))).status, 200);
});

test("missing, zero and malformed fallback configurations never authenticate an unissued code", async () => {
  for (const value of [undefined, "", "000000", "12345", "1234567", "abcdef", "000001\n", " 000001", "０００００１"]) {
    if (value === undefined) delete process.env.ADMIN_FALLBACK_CODE;
    else process.env.ADMIN_FALLBACK_CODE = value;
    const code = value === "000000" ? "000000" : "000001";
    const response = await login(request("/api/admin/auth/login", { code }));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.equal((await query("select * from admin_sessions")).length, 0);
});

test("enabled fallback leaves ordinary code consumption and request count unchanged", async () => {
  process.env.ADMIN_FALLBACK_CODE = "293232";
  await rpc("admin_auth_issue_code", [core.authDigest("code", "000123", process.env.ADMIN_AUTH_SECRET), "alice"]);
  const response = await login(request("/api/admin/auth/login", { code: "000123" }));
  assert.equal(response.status, 200);
  assert.deepEqual(rpcCalls, ["admin_auth_take_rate_limit", "admin_auth_take_rate_limit", "admin_auth_consume_code"]);
  assert.equal((await query("select requester from admin_sessions"))[0].requester, "alice");
  assert.equal((await login(request("/api/admin/auth/login", { code: "000123" }))).status, 401);
});

test("000000 remains a valid one-time robot code when the fallback is disabled", async () => {
  process.env.ADMIN_FALLBACK_CODE = "000000";
  await rpc("admin_auth_issue_code", [core.authDigest("code", "000000", process.env.ADMIN_AUTH_SECRET), "alice"]);
  assert.equal((await login(request("/api/admin/auth/login", { code: "000000" }))).status, 200);
  assert.equal((await login(request("/api/admin/auth/login", { code: "000000" }))).status, 401);
  assert.equal((await query("select requester from admin_sessions"))[0].requester, "alice");
});

test("changing or disabling fallback affects new logins while existing sessions remain valid", async () => {
  process.env.ADMIN_FALLBACK_CODE = "293232";
  const loggedIn = await login(request("/api/admin/auth/login", { code: "293232" }));
  assert.equal(loggedIn.status, 200);
  const cookie = cookieOf(loggedIn);
  process.env.ADMIN_FALLBACK_CODE = "000000";
  assert.equal((await login(request("/api/admin/auth/login", { code: "293232" }))).status, 401);
  assert.equal((await session(request("/api/admin/auth/session", undefined, { headers: { Cookie: cookie } }))).status, 200);
  process.env.ADMIN_FALLBACK_CODE = "000001";
  assert.equal((await login(request("/api/admin/auth/login", { code: "293232" }))).status, 401);
  assert.equal((await login(request("/api/admin/auth/login", { code: "000001" }))).status, 200);
});

test("a correct fallback never bypasses the existing login rate limit", async () => {
  process.env.ADMIN_FALLBACK_CODE = "293232";
  for (let i = 0; i < 10; i++) {
    assert.equal((await login(request("/api/admin/auth/login", { code: "293231" }))).status, 401);
  }
  const response = await login(request("/api/admin/auth/login", { code: "293232" }));
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get("retry-after")) > 0);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal((await query("select * from admin_sessions")).length, 0);
});

test("fallback login rejects foreign origins and malformed inputs", async () => {
  process.env.ADMIN_FALLBACK_CODE = "293232";
  assert.equal((await login(request("/api/admin/auth/login", { code: "293232" }, { headers: { Origin: "https://evil.test" } }))).status, 403);
  for (const code of [293232, "293232\n", " 293232", "２９３２３２"]) {
    assert.equal((await login(request("/api/admin/auth/login", { code }))).status, 400);
  }
  assert.equal((await query("select * from admin_sessions")).length, 0);
});

test("fallback session storage failure returns no cookie and does not authenticate", async () => {
  process.env.ADMIN_FALLBACK_CODE = "293232";
  failSessionInsert = true;
  const response = await login(request("/api/admin/auth/login", { code: "293232" }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal((await query("select * from admin_sessions")).length, 0);
});

test("robot issuance skips fallback collisions without storing or disclosing that code", async () => {
  process.env.ADMIN_FALLBACK_CODE = "293232";
  let generated = 0;
  const deterministicIssue = createLoader({
    ...transportOverrides,
    "@/lib/admin-auth-core": { ...core, generateLoginCode: () => generated++ === 0 ? "293232" : "012345" },
  })("app/api/admin/auth/issue-code/route.ts").POST;
  const response = await deterministicIssue(botRequest("alice"));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).code, "012345");
  assert.equal(generated, 2);
  const codes = await query("select code_hash from admin_login_codes");
  assert.deepEqual(codes, [{ code_hash: core.authDigest("code", "012345", process.env.ADMIN_AUTH_SECRET) }]);
});

test("repeated fallback collisions fail closed after the existing retry budget", async () => {
  process.env.ADMIN_FALLBACK_CODE = "293232";
  let generated = 0;
  const deterministicIssue = createLoader({
    ...transportOverrides,
    "@/lib/admin-auth-core": { ...core, generateLoginCode: () => { generated++; return "293232"; } },
  })("app/api/admin/auth/issue-code/route.ts").POST;
  const response = await deterministicIssue(botRequest("alice"));
  assert.equal(response.status, 503);
  assert.equal(generated, 8);
  assert.equal((await query("select * from admin_login_codes")).length, 0);
  assert.ok(!(await response.text()).includes("293232"));
});

test("malformed, expired and cross-origin login requests fail without creating sessions", async () => {
  for (const code of [123456, "12345", "1234567", "abcdef"]) {
    assert.equal((await login(request("/api/admin/auth/login", { code }))).status, 400);
  }
  assert.equal((await login(request("/api/admin/auth/login", { code: "123456" }, { headers: { Origin: "https://evil.test" } }))).status, 403);
  assert.equal((await login(request("/api/admin/auth/login", { code: "123456" }))).status, 401);
  assert.equal((await query("select * from admin_sessions")).length, 0);
});

test("login attempts are limited in shared persistent storage", async () => {
  for (let i = 0; i < 10; i++) assert.equal((await login(request("/api/admin/auth/login", { code: "999999" }))).status, 401);
  const response = await login(request("/api/admin/auth/login", { code: "999999" }));
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get("retry-after")) > 0);
});

test("expired session cookies cannot access protected APIs", async () => {
  const token = core.generateSessionToken();
  await query("insert into admin_sessions(token_hash,requester,expires_at) values ($1,'alice',now()-interval '1 second')", [core.authDigest("session", token, process.env.ADMIN_AUTH_SECRET)]);
  assert.equal(await auth.findAdminSession(token), null);
});

test("data gateway and legacy XLS endpoint both reject unauthenticated requests", async () => {
  assert.equal((await gateway.GET(request("/api/admin/data/rest/v1/schedule_weeks"), { params: Promise.resolve({ path: ["rest", "v1", "schedule_weeks"] }) })).status, 401);
  assert.equal((await gateway.GET(request("/api/admin/data/rest/v1/rider_feedback"), { params: Promise.resolve({ path: ["rest", "v1", "rider_feedback"] }) })).status, 401);
  assert.equal((await exportXls(request("/api/export-xls", {}))).status, 401);
});

test("feedback remains writable by riders and readable by the admin database role", async () => {
  await db.exec(sqlFile("feedback_admin_read_migration.sql"));
  await db.exec("set role anon");
  try {
    await db.exec("insert into rider_feedback(city, income_satisfaction, management_satisfaction) values ('测试城市', 4, 5)");
    await assert.rejects(() => query("select id from rider_feedback"), /permission denied/);
  } finally {
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  try {
    assert.deepEqual(await query("select income_satisfaction, management_satisfaction, rider_name from rider_feedback where city = '测试城市'"), [
      { income_satisfaction: 4, management_satisfaction: 5, rider_name: null },
    ]);
  } finally {
    await db.exec("reset role");
  }
});

test("authenticated gateway forwards only approved paths, replaces credentials, preserves range headers and rejects CSRF", async () => {
  const token = core.generateSessionToken();
  await query("insert into admin_sessions(token_hash,requester,expires_at) values ($1,'alice',now()+interval '14 days')", [core.authDigest("session", token, process.env.ADMIN_AUTH_SECRET)]);
  const cookie = `${core.ADMIN_SESSION_COOKIE}=${token}`;
  const context = (path) => ({ params: Promise.resolve({ path: path.split("/") }) });
  assert.equal((await gateway.GET(request("/api/admin/data/rest/v1/admin_sessions", undefined, { headers: { Cookie: cookie } }), context("rest/v1/admin_sessions"))).status, 404);
  assert.equal((await gateway.POST(request("/api/admin/data/rest/v1/schedule_weeks", {}, { headers: { Cookie: cookie, Origin: "https://evil.test" } }), context("rest/v1/schedule_weeks"))).status, 403);
  const originalFetch = global.fetch;
  try {
    global.fetch = async (url, init) => {
      assert.equal(String(url), "https://db.test/rest/v1/schedule_weeks?select=id");
      assert.equal(init.headers.get("apikey"), "sb_secret_test_server_key");
      assert.equal(init.headers.get("authorization"), null);
      assert.equal(init.headers.get("cookie"), null);
      assert.equal(init.headers.get("accept-profile"), "public");
      assert.equal(init.headers.get("range"), "0-9");
      assert.equal(init.redirect, "error");
      return Response.json([{ id: "week" }], { headers: { "Content-Range": "0-0/1" } });
    };
    const response = await gateway.GET(request("/api/admin/data/rest/v1/schedule_weeks?select=id", undefined, { headers: { Cookie: cookie, Authorization: "malicious", "Accept-Profile": "auth", Range: "0-9" } }), context("rest/v1/schedule_weeks"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-range"), "0-0/1");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), [{ id: "week" }]);
  } finally { global.fetch = originalFetch; }
});
