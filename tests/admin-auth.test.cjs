const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = require("./helpers/load-ts.cjs")();
const core = load("lib/admin-auth-core.ts");
const { fallbackLoginCode } = load("lib/admin-auth.ts");
const { safeAdminNext } = load("lib/admin-navigation.ts");
const { allowedAdminDataPath } = load("lib/admin-data-policy.ts");

test("codes have exactly six digits; sessions have 256 bits of randomness", () => {
  const tokens = new Set();
  for (let i = 0; i < 1000; i++) {
    assert.match(core.generateLoginCode(), /^\d{6}$/);
    const token = core.generateSessionToken();
    assert.match(token, /^[a-f0-9]{64}$/);
    tokens.add(token);
  }
  assert.equal(tokens.size, 1000);
});

test("digests are secret-dependent and separated by purpose", () => {
  const digest = core.authDigest("code", "000123", "a".repeat(32));
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, core.authDigest("code", "000123", "b".repeat(32)));
  assert.notEqual(digest, core.authDigest("session", "000123", "a".repeat(32)));
  assert.equal(core.secretsMatch("secret", "secret"), true);
  assert.equal(core.secretsMatch("secret", "secrex"), false);
  assert.equal(core.secretsMatch("secret", ""), false);
});

test("fallback config accepts only six nonzero ASCII digits and preserves leading zeros", () => {
  const saved = process.env.ADMIN_FALLBACK_CODE;
  try {
    for (const value of [undefined, "", "000000", "12345", "1234567", "abcdef", "000001\n", " 000001", "000001 ", "０００００１"]) {
      if (value === undefined) delete process.env.ADMIN_FALLBACK_CODE;
      else process.env.ADMIN_FALLBACK_CODE = value;
      assert.equal(fallbackLoginCode(), null);
    }
    for (const value of ["000001", "000010", "293232", "999999"]) {
      process.env.ADMIN_FALLBACK_CODE = value;
      assert.equal(fallbackLoginCode(), value);
    }
  } finally {
    if (saved === undefined) delete process.env.ADMIN_FALLBACK_CODE;
    else process.env.ADMIN_FALLBACK_CODE = saved;
  }
});

test("return paths remain on admin pages without login loops or open redirects", () => {
  assert.equal(safeAdminNext("/admin/history/abc?tab=one#top"), "/admin/history/abc?tab=one#top");
  for (const value of [undefined, ["/admin"], "https://evil.test", "//evil.test", "/administer",
    "/admin/../week/a", "/admin/%2e%2e/week/a", "/admin\\evil", "/admin/login", "/admin/login?next=/admin",
    "javascript:alert(1)", "/admin\n", " /admin"]) {
    assert.equal(safeAdminNext(value), "/admin", String(value));
  }
});

test("cookie is persistent for 14 days, HttpOnly, host-scoped, and Secure in production", () => {
  const options = core.sessionCookieOptions(true);
  assert.equal(options.maxAge, 14 * 24 * 60 * 60);
  assert.equal(options.httpOnly, true);
  assert.equal(options.secure, true);
  assert.equal(options.sameSite, "lax");
  assert.equal(options.path, "/");
  assert.equal(options.domain, undefined);
  assert.equal(core.sessionCookieOptions(false).secure, false);
});

test("cookie mutations reject missing and foreign Origin", () => {
  assert.equal(core.isSameOrigin(new Request("https://offplan.test/api", { headers: { Origin: "https://offplan.test" } })), true);
  assert.equal(core.isSameOrigin(new Request("https://offplan.test/api", { headers: { Origin: "https://evil.test" } })), false);
  assert.equal(core.isSameOrigin(new Request("https://offplan.test/api")), false);
});

test("Origin validation uses the real Host when Next.js uses an internal hostname", () => {
  const req = (origin, extra = {}) => new Request("http://localhost:3107/api", {
    headers: { Host: "127.0.0.1:3107", Origin: origin, ...extra },
  });
  assert.equal(core.isSameOrigin(req("http://127.0.0.1:3107")), true);
  assert.equal(core.isSameOrigin(req("http://localhost:3107")), false);
  assert.equal(core.isSameOrigin(req("https://offplan.test", { Host: "offplan.test", "X-Forwarded-Proto": "https" })), true);
  assert.equal(core.isSameOrigin(req("https://evil.test", { "X-Forwarded-Host": "evil.test" })), false);
});

test("admin data gateway allows schedule operations but excludes credentials and arbitrary services", () => {
  const allow = (path, method) => allowedAdminDataPath(path.split("/"), method);
  assert.equal(allow("rest/v1/schedule_weeks", "PATCH"), true);
  assert.equal(allow("rest/v1/riders", "HEAD"), true);
  assert.equal(allow("rest/v1/rpc/import_xls_week", "POST"), true);
  assert.equal(allow("rest/v1/rpc/submit_specified_schedule", "POST"), true);
  assert.equal(allow("rest/v1/rpc/get_week_slot_selection_counts", "POST"), true);
  assert.equal(allow("storage/v1/object/xls-templates/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/book.xls", "POST"), true);
  assert.equal(allow("storage/v1/object/xls-templates", "DELETE"), true);
  for (const path of ["rest/v1/admin_sessions", "rest/v1/admin_login_codes", "rest/v1/admin_auth_rate_limits",
    "rest/v1/rpc/admin_auth_consume_code", "rest/v1/rpc/arbitrary", "auth/v1/admin/users",
    "storage/v1/object/another-bucket", "rest/v1/../admin_sessions", "rest/v1/%2e%2e",
    "rest/v1/schedule_weeks/extra", "rest/v1/schedule_weeks%2fadmin_sessions"]) {
    assert.equal(allow(path, "POST"), false, path);
  }
  assert.equal(allow("rest/v1/rpc/import_xls_week", "GET"), false);
});

test("admin feedback gateway allows reads only", () => {
  const path = ["rest", "v1", "rider_feedback"];
  for (const method of ["GET", "HEAD"]) assert.equal(allowedAdminDataPath(path, method), true);
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) assert.equal(allowedAdminDataPath(path, method), false);
});
