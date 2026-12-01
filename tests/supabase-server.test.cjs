const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const load = require("./helpers/load-ts.cjs")();
const { getSupabaseServerConfig, createServerSupabase } = load("lib/supabase-server.ts");

const secret = "sb_secret_test_backend_only_key";
const names = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
let savedEnv;
let savedFetch;

beforeEach(() => {
  savedEnv = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  savedFetch = global.fetch;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test/";
  process.env.SUPABASE_SECRET_KEY = secret;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

afterEach(() => {
  for (const name of names) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  global.fetch = savedFetch;
});

test("server reads the new secret variable and rejects missing or wrong key types", () => {
  assert.deepEqual(getSupabaseServerConfig(), { url: "https://db.test", key: secret });
  process.env.SUPABASE_SECRET_KEY = `  ${secret}  `;
  assert.equal(getSupabaseServerConfig().key, secret);
  for (const value of ["", "sb_publishable_test", "legacy-jwt"]) {
    process.env.SUPABASE_SECRET_KEY = value;
    assert.throws(() => getSupabaseServerConfig(), /not configured/);
  }
  delete process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "legacy-key-only";
  assert.throws(() => getSupabaseServerConfig(), /not configured/);
});

test("real Supabase SDK uses apikey without a Bearer fallback for REST, RPC and Storage", async () => {
  const paths = [];
  global.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init.headers);
    paths.push(url.pathname);
    assert.equal(headers.get("apikey"), secret);
    assert.equal(headers.get("authorization"), null);
    assert.equal(init.cache, "no-store");
    if (url.pathname.startsWith("/storage/")) {
      return new Response("workbook-bytes", { headers: { "Content-Type": "application/vnd.ms-excel" } });
    }
    return Response.json(url.pathname.includes("/rpc/") ? { allowed: true } : [{ requester: "test-user" }]);
  };
  const client = createServerSupabase();
  const rows = await client.from("admin_sessions").select("requester");
  assert.equal(rows.error, null);
  assert.equal(rows.data[0].requester, "test-user");
  const rpc = await client.rpc("admin_auth_take_rate_limit", { p_key: "test" });
  assert.equal(rpc.error, null);
  assert.equal(rpc.data.allowed, true);
  const file = await client.storage.from("xls-templates").download("week/template.xls");
  assert.equal(file.error, null);
  assert.equal(await file.data.text(), "workbook-bytes");
  assert.deepEqual(paths, [
    "/rest/v1/admin_sessions", "/rest/v1/rpc/admin_auth_take_rate_limit", "/storage/v1/object/xls-templates/week/template.xls",
  ]);
});
