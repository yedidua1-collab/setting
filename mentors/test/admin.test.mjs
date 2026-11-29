// Owner admin: /mentors/admin + /api/mentor-admin/* + scheduled() purge.
// In-memory SQLite D1, no network (global fetch fails the test if used).
// Run: node build.mjs && node --test mentors/test/admin.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeD1 } from "./d1-sqlite.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const worker = (await import(pathToFileURL(path.join(root, "worker/worker.js")))).default;
const workerSrc = fs.readFileSync(path.join(root, "worker/worker.js"), "utf8");
globalThis.fetch = async (u) => { throw new Error("network call in test: " + u); };

const BASE = "https://setting.test";
const TOKEN = "test-admin-token-0123456789abcdef"; // 33 chars, test only (a real one is a random 32+ char vault-generated secret)
const jpeg = fs.readFileSync(path.join(root, "images/yedidya.jpg")).toString("base64");
const IP = "198.51.100.7";
const mk = (extra = {}) => ({ ...makeD1(), MENTOR_INTAKE_PER_IP_HOUR: "1000", MENTOR_INTAKES_PER_DAY: "1000", ADMIN_TOKEN: TOKEN, ...extra });
const call = (env, p, { method = "GET", auth = TOKEN, ip = IP, headers = {}, body } = {}) => worker.fetch(new Request(BASE + p, { method,
  headers: { "cf-connecting-ip": ip, ...(auth ? { authorization: "Bearer " + auth } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
  body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env, {});
const submit = async (env, extra = {}) => (await worker.fetch(new Request(BASE + "/api/mentor-intake", { method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
  body: JSON.stringify({ full_name: "נועה בדיקה", phone: "0501234567", email: "noa@example.com", consent: true, headline: "מלווה", tracks: ["קלינית"],
    source: { utm_source: "ig" }, ...extra }) }), env, {})).json();
const withPhoto = env => submit(env, { files: [{ mime: "image/jpeg", name: "me.jpg", data: jpeg }] });
const count = (env, t) => env.sqlite.prepare(`SELECT count(*) n FROM ${t}`).get().n;
const age = (env, id, days) => env.sqlite.prepare("UPDATE mentor_intakes SET created_at = datetime('now', ?) WHERE id = ?").run(`-${days} days`, id);
const ROUTES = [["GET", "/api/mentor-admin/intakes"], ["GET", "/api/mentor-admin/intakes/1"], ["GET", "/api/mentor-admin/intakes/1/photo"], ["DELETE", "/api/mentor-admin/intakes/1"],
  ["POST", "/api/mentor-admin/purge"], ["GET", "/api/mentor-admin/"], ["GET", "/api/mentor-admin"], ["GET", "/mentors/admin"]];
const assertAdminHeaders = (r, label) => {
  assert.equal(r.headers.get("cache-control"), "no-store", label + " no-store");
  assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow", label + " noindex");
};

/* ---------- auth ---------- */
test("ADMIN_TOKEN unset, empty or shorter than 32 chars: every admin route (and the page) is 404, even with that token", async () => {
  for (const t of [undefined, "", "x".repeat(24), "x".repeat(31), 12345678901234567890123456789012345]) {
    const env = mk({ ADMIN_TOKEN: t });
    await submit(env);
    for (const [method, p] of ROUTES) {
      const r = await call(env, p, { method, auth: typeof t === "string" && t ? t : TOKEN, body: method === "POST" ? { older_than_days: 30 } : undefined });
      assert.equal(r.status, 404, `${t?.length} ${method} ${p}`);
      assertAdminHeaders(r, p);
    }
    assert.equal(count(env, "mentor_intakes"), 1, "nothing deleted");
    assert.equal(count(env, "mentor_rate") <= 2, true); // only the intake's own counters
  }
  // exactly 32 is enough
  const env = mk({ ADMIN_TOKEN: "y".repeat(32) });
  assert.equal((await call(env, "/api/mentor-admin/intakes", { auth: "y".repeat(32) })).status, 200);
});

test("wrong / missing token is 401; token only accepted in the Authorization: Bearer header", async () => {
  const env = mk({ MENTOR_ADMIN_FAILS_PER_IP_HOUR: "1000" });
  const cases = [{ auth: null }, { auth: TOKEN.slice(0, -1) }, { auth: TOKEN + "x" }, { auth: TOKEN.toUpperCase() }, { auth: "" },
    { auth: null, headers: { authorization: "Basic " + btoa("admin:" + TOKEN) } }, { auth: null, headers: { authorization: TOKEN } },
    { auth: null, headers: { authorization: "Bearer  " + TOKEN } }, { auth: null, headers: { "x-admin-token": TOKEN } },
    { auth: null, headers: { cookie: "token=" + TOKEN } }];
  for (const c of cases) {
    const r = await call(env, "/api/mentor-admin/intakes", c);
    assert.equal(r.status, 401, JSON.stringify(c));
    assert.equal(r.headers.get("www-authenticate"), "Bearer");
    assertAdminHeaders(r, "401");
  }
  for (const q of [`?token=${TOKEN}`, `?access_token=${TOKEN}`, `?authorization=Bearer%20${TOKEN}`])
    assert.equal((await call(env, "/api/mentor-admin/intakes" + q, { auth: null })).status, 401, q);
  const ok = await call(env, "/api/mentor-admin/intakes");
  assert.equal(ok.status, 200); assertAdminHeaders(ok, "200");
  assert.equal((await call(env, "/api/mentor-admin/intakes", { auth: null, headers: { authorization: "bearer " + TOKEN } })).status, 200, "scheme is case-insensitive");
  // constant-time: both sides hashed, then compared with safeEqual (never ===)
  assert.match(workerSrc, /safeEqual\(await sha256hex\(m\[1\]\), await sha256hex\(env\.ADMIN_TOKEN\)\)/);
  assert.doesNotMatch(workerSrc, /(?<!typeof )env\.ADMIN_TOKEN\s*[!=]==?|[!=]==?\s*env\.ADMIN_TOKEN/);
});

test("failed attempts are counted per IP hash (mentor_rate); past the limit wrong tokens get 429; the right token always passes", async () => {
  const env = mk({ MENTOR_ADMIN_FAILS_PER_IP_HOUR: "3" });
  assert.equal((await call(env, "/api/mentor-admin/intakes")).status, 200, "successes are not counted");
  for (let i = 0; i < 3; i++) assert.equal((await call(env, "/api/mentor-admin/intakes", { auth: "wrong-token-wrong-token-wrong-tok" })).status, 401);
  for (let i = 0; i < 3; i++) {
    const r = await call(env, "/api/mentor-admin/intakes", { auth: "wrong-token-wrong-token-wrong-tok" });
    assert.equal(r.status, 429, "over the limit"); assertAdminHeaders(r, "429");
    assert.equal((await call(env, "/api/mentor-admin/intakes", { auth: null })).status, 429, "missing token over the limit");
  }
  // same IP, far over the limit (shared NAT): the correct token still works, for every route
  const a = await withPhoto(env);
  assert.equal((await call(env, "/api/mentor-admin/intakes")).status, 200, "correct token passes while the IP is over the limit");
  assert.equal((await call(env, `/api/mentor-admin/intakes/${a.id}`)).status, 200);
  assert.equal((await call(env, `/api/mentor-admin/intakes/${a.id}/photo`)).status, 200);
  assert.equal((await call(env, `/api/mentor-admin/intakes/${a.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await call(env, "/api/mentor-admin/intakes", { ip: "198.51.100.8", auth: "wrong-token-wrong-token-wrong-tok" })).status, 401, "another IP has its own count");
  const rows = env.sqlite.prepare("SELECT key, count FROM mentor_rate WHERE key LIKE 'admin-fail:%'").all();
  assert.equal(rows.length, 2); assert.ok(rows.every(r => /^admin-fail:[0-9a-f]{32}$/.test(r.key)));
  assert.ok(!JSON.stringify(env.sqlite.prepare("SELECT * FROM mentor_rate").all()).includes(IP), "raw IP never stored");
  // the window rolls over: wrong tokens are 401 again
  env.sqlite.prepare("UPDATE mentor_rate SET window_start = window_start - 3600 WHERE key LIKE 'admin-fail:%'").run();
  assert.equal((await call(env, "/api/mentor-admin/intakes", { auth: "wrong-token-wrong-token-wrong-tok" })).status, 401);
  // default is 10 per hour
  const env2 = mk();
  for (let i = 0; i < 10; i++) assert.equal((await call(env2, "/api/mentor-admin/intakes", { auth: null })).status, 401);
  assert.equal((await call(env2, "/api/mentor-admin/intakes", { auth: null })).status, 429);
  assert.equal((await call(env2, "/api/mentor-admin/intakes")).status, 200);
  // the token is checked before the failure counter is even looked at
  assert.match(workerSrc, /async function adminAuth\(request, env\) \{\n  const m = [^\n]*\n[^\n]*\n  if \(m && safeEqual[^\n]*return null;\n  if \(await hit\(/);
});

test("state-changing calls need same origin (and JSON for purge); refused calls change nothing", async () => {
  const env = mk();
  const a = await withPhoto(env);
  for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }, { "sec-fetch-site": "cross-site" }]) {
    const d = await call(env, `/api/mentor-admin/intakes/${a.id}`, { method: "DELETE", headers });
    assert.equal(d.status, 403, "DELETE " + JSON.stringify(headers)); assertAdminHeaders(d, "403");
    const p = await call(env, "/api/mentor-admin/purge", { method: "POST", body: { older_than_days: 30 }, headers });
    assert.equal(p.status, 403, "purge " + JSON.stringify(headers));
  }
  const tp = await call(env, "/api/mentor-admin/purge", { method: "POST", body: JSON.stringify({ older_than_days: 30 }), headers: { "content-type": "text/plain" } });
  assert.equal(tp.status, 415);
  age(env, a.id, 400);
  assert.equal(count(env, "mentor_intakes"), 1); assert.equal(count(env, "mentor_intake_files"), 1);
  const same = await call(env, "/api/mentor-admin/purge", { method: "POST", body: { older_than_days: 30 }, headers: { origin: BASE, "sec-fetch-site": "same-origin" } });
  assert.equal(same.status, 200);
  assert.equal(count(env, "mentor_intakes"), 0);
});

/* ---------- routes ---------- */
test("GET intakes lists id, created_at, name, phone, email, status, photo yes/no, photo expiry; never token or photo data", async () => {
  const env = mk();
  const a = await withPhoto(env), b = await submit(env, { full_name: "<img src=x onerror=alert(1)>" });
  const r = await call(env, "/api/mentor-admin/intakes");
  assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /application\/json/);
  const j = await r.json();
  assert.deepEqual(j.intakes.map(x => x.id), [b.id, a.id], "newest first");
  assert.deepEqual(Object.keys(j.intakes[0]).sort(), ["created_at", "email", "id", "name", "phone", "photo", "photo_expires_at", "status"]);
  assert.equal(j.intakes[1].photo, true); assert.equal(j.intakes[0].photo, false);
  assert.match(j.intakes[1].photo_expires_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(j.intakes[1].name, "נועה בדיקה"); assert.equal(j.intakes[1].phone, "0501234567"); assert.equal(j.intakes[1].status, "new");
  const txt = JSON.stringify(j);
  assert.ok(!txt.includes(a.token) && !txt.includes(jpeg.slice(0, 40)));
  assert.equal((await call(env, "/api/mentor-admin/intakes", { method: "PUT" })).status, 405);
  assert.equal((await call(env, "/api/mentor-admin/nope")).status, 404);
  assert.equal((await call(env, "/api/mentor-admin/intakes/0")).status, 404);
  assert.equal((await call(env, "/api/mentor-admin/intakes/1/")).status, 404);
});

test("GET intakes/<id>: full answers + source; read-only (token and photo_expires_at never change); public link keeps working", async () => {
  const env = mk();
  const a = await withPhoto(env);
  const pub = `/files/m/${a.token}/${a.files[0].id}`;
  const row = () => env.sqlite.prepare("SELECT * FROM mentor_intakes WHERE id = ?").get(a.id);
  const before = { ...row() };
  for (let i = 0; i < 3; i++) {
    const r = await call(env, `/api/mentor-admin/intakes/${a.id}`);
    assert.equal(r.status, 200);
    const { intake } = await r.json();
    assert.equal(intake.name, "נועה בדיקה"); assert.equal(intake.email, "noa@example.com");
    assert.deepEqual(intake.answers, { headline: "מלווה", tracks: ["קלינית"] });
    assert.deepEqual(intake.source, { utm_source: "ig" });
    assert.equal(intake.photo, true);
    assert.equal(intake.photo_expires_at, before.photo_expires_at, "real expiry");
    assert.ok(!("token" in intake) && !JSON.stringify(intake).includes(a.token) && !JSON.stringify(intake).includes(jpeg.slice(0, 40)));
    assert.ok(!JSON.stringify(intake).includes("/files/m/"), "no public link handed out");
  }
  assert.deepEqual({ ...row() }, before, "row unchanged after GET");
  const left = env.sqlite.prepare("SELECT julianday(photo_expires_at) - julianday('now') d FROM mentor_intakes WHERE id = ?").get(a.id).d;
  assert.ok(left > 29.99 && left <= 30, "30-day public link promise unchanged: " + left);
  assert.equal((await worker.fetch(new Request(BASE + pub), env, {})).status, 200, "public link still works");
  // the list shows the real expiry too
  const list = (await (await call(env, "/api/mentor-admin/intakes")).json()).intakes;
  assert.equal(list[0].photo_expires_at, before.photo_expires_at);
  assert.deepEqual({ ...row() }, before);
  const b = await submit(env);
  assert.equal((await (await call(env, `/api/mentor-admin/intakes/${b.id}`)).json()).intake.photo, false);
  assert.equal((await call(env, "/api/mentor-admin/intakes/999999")).status, 404);
  assert.doesNotMatch(workerSrc.slice(workerSrc.indexOf("async function adminDispatch"), workerSrc.indexOf("async function routeMentors")), /UPDATE mentor_intakes/);
});

test("GET intakes/<id>/photo: needs the Bearer token; returns the bytes, type from the bytes, nosniff, no-store, sandbox CSP; read-only", async () => {
  const env = mk();
  const a = await withPhoto(env);
  const before = { ...env.sqlite.prepare("SELECT * FROM mentor_intakes WHERE id = ?").get(a.id) };
  const p = `/api/mentor-admin/intakes/${a.id}/photo`;
  const r = await call(env, p);
  assert.equal(r.status, 200);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), Buffer.from(jpeg, "base64"), "exact bytes");
  assert.equal(r.headers.get("content-type"), "image/jpeg");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assertAdminHeaders(r, "photo");
  assert.deepEqual({ ...env.sqlite.prepare("SELECT * FROM mentor_intakes WHERE id = ?").get(a.id) }, before, "row unchanged");
  for (const c of [{ auth: null }, { auth: TOKEN.slice(0, -1) }, { auth: null, headers: { cookie: "t=" + TOKEN } }]) {
    const x = await call(env, p, c);
    assert.equal(x.status, 401, JSON.stringify(c)); assert.notEqual(x.headers.get("content-type"), "image/jpeg");
  }
  assert.equal((await call(env, p + "?token=" + TOKEN, { auth: null })).status, 401, "token in URL ignored");
  // type comes from the stored bytes, not the stored mime
  env.sqlite.prepare("UPDATE mentor_intake_files SET mime = 'text/html' WHERE intake_id = ?").run(a.id);
  assert.equal((await call(env, p)).headers.get("content-type"), "image/jpeg");
  // bytes that are not an image are never served
  env.sqlite.prepare("UPDATE mentor_intake_files SET data = ? WHERE intake_id = ?").run(btoa("<svg onload=alert(1)>"), a.id);
  assert.equal((await call(env, p)).status, 404);
  // works after the public link expired; no photo / unknown id: 404; other methods 405
  env.sqlite.prepare("UPDATE mentor_intakes SET photo_expires_at = datetime('now', '-1 day') WHERE id = ?").run(a.id);
  const c = await withPhoto(env);
  env.sqlite.prepare("UPDATE mentor_intakes SET photo_expires_at = datetime('now', '-1 day') WHERE id = ?").run(c.id);
  assert.equal((await call(env, `/api/mentor-admin/intakes/${c.id}/photo`)).status, 200);
  assert.equal((await call(env, `/api/mentor-admin/intakes/${(await submit(env)).id}/photo`)).status, 404);
  assert.equal((await call(env, "/api/mentor-admin/intakes/999999/photo")).status, 404);
  assert.equal((await call(env, `/api/mentor-admin/intakes/${c.id}/photo`, { method: "DELETE" })).status, 405);
  assert.equal(count(env, "mentor_intake_files"), 2);
});

test("DELETE intakes/<id> deletes the intake and its photo rows in one batch; others untouched", async () => {
  const env = mk();
  const a = await withPhoto(env), b = await withPhoto(env);
  assert.match(workerSrc, /env\.DB\.batch\(\[\s*env\.DB\.prepare\("DELETE FROM mentor_intake_files WHERE intake_id = \?"\)\.bind\(id\),\s*env\.DB\.prepare\("DELETE FROM mentor_intakes WHERE id = \?"\)\.bind\(id\),\s*\]\)/);
  const r = await call(env, `/api/mentor-admin/intakes/${a.id}`, { method: "DELETE" });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).deleted, { intakes: 1, photos: 1 });
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM mentor_intake_files WHERE intake_id = ?").get(a.id).n, 0, "photo row gone");
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes WHERE id = ?").get(a.id).n, 0);
  assert.equal((await worker.fetch(new Request(BASE + `/files/m/${a.token}/${a.files[0].id}`), env, {})).status, 404);
  assert.equal(count(env, "mentor_intakes"), 1); assert.equal(count(env, "mentor_intake_files"), 1, "b's photo kept");
  assert.equal((await call(env, `/api/mentor-admin/intakes/${a.id}`, { method: "DELETE" })).status, 404, "second delete");
  assert.equal((await call(env, `/api/mentor-admin/intakes/${b.id}`, { method: "DELETE", auth: null })).status, 401);
  assert.equal(count(env, "mentor_intakes"), 1);
});

test("POST purge {older_than_days: N}: N must be an integer 30..3650; deletes older intakes + photos, returns counts", async () => {
  const env = mk();
  const old1 = await withPhoto(env), old2 = await submit(env), mid = await withPhoto(env), fresh = await withPhoto(env);
  age(env, old1.id, 400); age(env, old2.id, 91); age(env, mid.id, 29);
  for (const body of [{}, { older_than_days: 29 }, { older_than_days: 3651 }, { older_than_days: "90" }, { older_than_days: 90.5 }, { older_than_days: -90 },
    { older_than_days: null }, [90], "90", "not json"]) {
    const r = await call(env, "/api/mentor-admin/purge", { method: "POST", body: typeof body === "string" && body !== "90" ? body : JSON.stringify(body) });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(count(env, "mentor_intakes"), 4, "bad requests delete nothing");
  assert.equal((await call(env, "/api/mentor-admin/purge", { method: "GET" })).status, 405);
  assert.equal((await call(env, "/api/mentor-admin/purge", { method: "POST", body: "x".repeat(2000) })).status, 413);
  const r = await call(env, "/api/mentor-admin/purge", { method: "POST", body: { older_than_days: 90 } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, older_than_days: 90, deleted: { intakes: 2, photos: 1 } });
  assert.deepEqual(env.sqlite.prepare("SELECT id FROM mentor_intakes ORDER BY id").all().map(x => x.id), [mid.id, fresh.id]);
  assert.equal(count(env, "mentor_intake_files"), 2);
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM mentor_intake_files WHERE intake_id NOT IN (SELECT id FROM mentor_intakes)").get().n, 0, "no orphan photos");
  const r2 = await call(env, "/api/mentor-admin/purge", { method: "POST", body: { older_than_days: 30 } });
  assert.deepEqual((await r2.json()).deleted, { intakes: 0, photos: 0 }, "29-day-old row is kept at N=30");
  for (const n of [30, 3650]) assert.equal((await call(env, "/api/mentor-admin/purge", { method: "POST", body: { older_than_days: n } })).status, 200, String(n));
});

/* ---------- scheduled ---------- */
test("scheduled(): does nothing without MENTOR_RETENTION_DAYS (or with an invalid value); purges with it", async () => {
  assert.equal(typeof worker.scheduled, "function");
  const seed = async extra => { const env = mk(extra); const a = await withPhoto(env), b = await withPhoto(env); age(env, a.id, 400); return { env, a, b }; };
  for (const v of [undefined, "", "0", "29", "3651", "abc", "90 days", "-90", "90.5"]) {
    const { env } = await seed({ MENTOR_RETENTION_DAYS: v });
    await worker.scheduled({ cron: "17 3 * * *", scheduledTime: Date.now() }, env, { waitUntil() {} });
    assert.equal(count(env, "mentor_intakes"), 2, "kept with " + v); assert.equal(count(env, "mentor_intake_files"), 2);
  }
  for (const v of ["365", 365, " 365 "]) {
    const { env, b } = await seed({ MENTOR_RETENTION_DAYS: v });
    await worker.scheduled({ cron: "17 3 * * *", scheduledTime: Date.now() }, env, { waitUntil() {} });
    assert.deepEqual(env.sqlite.prepare("SELECT id FROM mentor_intakes").all().map(x => x.id), [b.id], "purged with " + JSON.stringify(v));
    assert.equal(count(env, "mentor_intake_files"), 1);
  }
  // scheduled() does not need or use ADMIN_TOKEN
  const { env } = await seed({ MENTOR_RETENTION_DAYS: "30", ADMIN_TOKEN: undefined });
  await worker.scheduled({}, env, { waitUntil() {} });
  assert.equal(count(env, "mentor_intakes"), 1);
});

/* ---------- page ---------- */
test("/mentors/admin: served only when ADMIN_TOKEN is set; noindex, no-store, strict CSP; no token or storage in the source", async () => {
  const env = mk();
  const r = await worker.fetch(new Request(BASE + "/mentors/admin"), env, {});
  assert.equal(r.status, 200); assertAdminHeaders(r, "page");
  const csp = r.headers.get("content-security-policy");
  assert.match(csp, /default-src 'none'/); assert.match(csp, /connect-src 'self'/); assert.match(csp, /img-src blob:;/); assert.match(csp, /frame-ancestors 'none'/);
  const src = await r.text();
  assert.ok(src.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.ok(!src.includes(TOKEN));
  assert.doesNotMatch(src, /localStorage|sessionStorage|document\.cookie|indexedDB|https?:\/\//);
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});
