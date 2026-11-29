// Security tests for the mentors backend: photo route, upload validation, email report, rate limiting.
// In-memory SQLite D1, no network (global fetch fails the test if used).
// Run: node build.mjs && node --test mentors/test/security.test.mjs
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
const req = (p, init = {}) => new Request(BASE + p, init);
const post = (p, body, ip = "203.0.113.1", headers = {}) => req(p, { method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const jpeg = fs.readFileSync(path.join(root, "images/yedidya.jpg"));
const png = fs.readFileSync(path.join(root, "images/apple-touch-icon.png"));
const b64 = buf => Buffer.from(buf).toString("base64");
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([20, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(8)]);
const person = (extra = {}) => ({ full_name: "בדיקה", phone: "0501234567", email: "a@b.co", consent: true, website: "", ...extra });
const open = () => ({ ...makeD1(), MENTOR_INTAKE_PER_IP_HOUR: "1000", MENTOR_REPORT_PER_IP_HOUR: "1000", MENTOR_INTAKES_PER_DAY: "1000" });
const submit = async (env, extra, ip) => (await worker.fetch(post("/api/mentor-intake", person(extra), ip), env, {})).json();
const photoOf = (env, files) => submit(env, { files });

/* ---------- 1. photo route ---------- */
test("tokens: 128 bits from crypto.getRandomValues, unique", async () => {
  assert.match(workerSrc, /const newToken = \(\) => \[\.\.\.crypto\.getRandomValues\(new Uint8Array\(16\)\)\]/);
  assert.doesNotMatch(workerSrc.slice(workerSrc.indexOf("// ---- Mentors")), /Math\.random/);
  const env = open(), seen = new Set();
  for (let i = 0; i < 50; i++) { const j = await submit(env); assert.match(j.token, /^[0-9a-f]{32}$/); seen.add(j.token); }
  assert.equal(seen.size, 50);
});

test("photo access needs the exact token; comparison is constant-time code", async () => {
  assert.match(workerSrc, /function safeEqual\(a, b\)[\s\S]*?r \|= a\.charCodeAt\(i\) \^ b\.charCodeAt\(i\)/);
  assert.match(workerSrc, /!safeEqual\(f\.token, token\)/);
  const env = open();
  const a = await photoOf(env, [{ mime: "image/jpeg", data: b64(jpeg) }]);
  const other = await photoOf(env, [{ mime: "image/jpeg", data: b64(jpeg) }]);
  const ok = await worker.fetch(req(`/files/m/${a.token}/${a.files[0].id}`), env, {});
  assert.equal(ok.status, 200);
  const flip = a.token.slice(0, 31) + (a.token[31] === "0" ? "1" : "0");
  for (const p of [`/files/m/${flip}/${a.files[0].id}`, `/files/m/${other.token}/${a.files[0].id}`, `/files/m/${a.token}/${other.files[0].id}`,
    `/files/m/${a.token.toUpperCase()}/${a.files[0].id}`, `/files/m/${a.token}/999999`]) {
    const r = await worker.fetch(req(p), env, {});
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

test("photo route: id parsing and traversal attempts are 404, never the homepage", async () => {
  const env = open();
  const a = await photoOf(env, [{ mime: "image/jpeg", data: b64(jpeg) }]);
  for (const p of [`/files/m/${a.token}/0`, `/files/m/${a.token}/01`, `/files/m/${a.token}/-1`, `/files/m/${a.token}/1e3`, `/files/m/${a.token}/1.0`,
    `/files/m/${a.token}/99999999999999999999`, `/files/m/${a.token}/${a.files[0].id}/`, `/files/m/${a.token}/${a.files[0].id}%2F..`,
    `/files/m/${a.token}%2F..%2F..%2Fstart/1`, "/files/m/..%2F..%2Fdb%2Fschema.sql", "/files/m/", "/files/m/x"]) {
    const r = await worker.fetch(req(p), env, {});
    assert.equal(r.status, 404, p);
    assert.doesNotMatch(await r.text(), /<html/i, p);
  }
  // A literal "../" is resolved by the URL parser before the worker sees it: it lands on another route, not on a file.
  assert.equal(new URL(BASE + `/files/m/${a.token}/../../../start`).pathname, "/start");
});

test("photo response headers", async () => {
  const env = open();
  const a = await photoOf(env, [{ mime: "image/jpeg", data: b64(jpeg) }]);
  const r = await worker.fetch(req(`/files/m/${a.token}/${a.files[0].id}`), env, {});
  assert.equal(r.headers.get("content-type"), "image/jpeg");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  assert.equal(r.headers.get("x-robots-tag"), "noindex");
  assert.equal(r.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), jpeg);
});

test("therapist and mentor file routes can't read each other's photos", async () => {
  const env = open();
  const m = await photoOf(env, [{ mime: "image/jpeg", data: b64(jpeg) }]);
  const t = await (await worker.fetch(post("/api/intake", { full_name: "בדיקה", phone: "0501234567", email: "a@b.co",
    files: [{ kind: "photo", mime: "image/jpeg", data: b64(jpeg) }] }), env, {})).json();
  assert.equal((await worker.fetch(req(`/files/${m.token}/${m.files[0].id}`), env, {})).status, 404, "therapist route, mentor photo");
  assert.equal((await worker.fetch(req(`/files/m/${t.token}/${t.files[0].id}`), env, {})).status, 404, "mentor route, therapist photo");
  assert.equal((await worker.fetch(req(`/files/${t.token}/${t.files[0].id}`), env, {})).status, 200, "therapist route still works");
});

/* ---------- 2. upload validation ---------- */
test("uploads: type comes from the bytes; SVG/HTML/GIF/bad base64/oversize are dropped; max one photo", async () => {
  const env = open();
  const stored = async (files) => {
    const j = await photoOf(env, files);
    if (!j.files.length) return null;
    return env.sqlite.prepare("SELECT mime, length(data) n FROM mentor_intake_files WHERE id = ?").get(j.files[0].id).mime;
  };
  assert.equal(await stored([{ mime: "image/jpeg", data: b64(jpeg) }]), "image/jpeg");
  assert.equal(await stored([{ mime: "image/png", data: b64(png) }]), "image/png");
  assert.equal(await stored([{ mime: "image/webp", data: b64(webp) }]), "image/webp");
  assert.equal(await stored([{ mime: "image/jpeg", data: b64(png) }]), "image/png", "stored type follows the bytes, not the claim");
  const svg = b64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'));
  const htmlDoc = b64(Buffer.from("<!doctype html><script>alert(1)</script>"));
  const gif = b64(Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1"));
  for (const [name, files] of [
    ["svg as png", [{ mime: "image/png", data: svg }]], ["svg mime", [{ mime: "image/svg+xml", data: svg }]],
    ["html as jpeg", [{ mime: "image/jpeg", data: htmlDoc }]], ["gif as jpeg", [{ mime: "image/jpeg", data: gif }]],
    ["jpeg bytes, mime text/html", [{ mime: "text/html", data: b64(jpeg) }]],
    ["base64 with junk", [{ mime: "image/jpeg", data: b64(jpeg).slice(0, 100) + "!" + b64(jpeg).slice(101) }]],
    ["base64 bad length", [{ mime: "image/jpeg", data: b64(jpeg).slice(0, -1) }]],
    ["base64 padding in the middle", [{ mime: "image/jpeg", data: "/9j/=AAA" + b64(jpeg).slice(8) }]],
    ["empty", [{ mime: "image/jpeg", data: "" }]], ["not a string", [{ mime: "image/jpeg", data: 12345 }]],
    ["oversize decoded", [{ mime: "image/jpeg", data: b64(Buffer.concat([jpeg.subarray(0, 4), Buffer.alloc(1_200_000)])) }]],
  ]) assert.equal(await stored(files), null, name);
  const two = await photoOf(env, [{ mime: "image/jpeg", data: b64(jpeg) }, { mime: "image/png", data: b64(png) }]);
  assert.equal(two.files.length, 1);
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM mentor_intake_files WHERE intake_id = ?").get(two.id).n, 1);
  // A dropped photo never blocks the text answers.
  const j = await photoOf(env, [{ mime: "image/png", data: svg }]);
  assert.ok(j.ok && j.id && j.files.length === 0);
});

/* ---------- 3. email report ---------- */
test("email report: token required (constant-time), single use, id alone does nothing", async () => {
  assert.match(workerSrc, /!safeEqual\(row\.token, r\.token\)/);
  const env = open();
  const j = await submit(env);
  const state = () => ({ ...env.sqlite.prepare("SELECT email_sent, email_error FROM mentor_intakes WHERE id = ?").get(j.id) });
  for (const body of [{ ok: true }, { ok: true, token: "" }, { ok: true, token: "0".repeat(32) }, { ok: true, token: j.token.toUpperCase() },
    { ok: true, token: j.token + "0" }, { ok: true, token: [j.token] }, "not json"]) {
    const r = await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, body), env, {});
    assert.deepEqual(await r.json(), { ok: true }, "same answer whatever happened");
  }
  assert.deepEqual(state(), { email_sent: 0, email_error: null }, "no change without the right token");
  await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, { ok: "yes", token: j.token }), env, {});
  assert.deepEqual(state(), { email_sent: 0, email_error: "unknown" }, "ok must be exactly true");
  await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, { ok: true, token: j.token }), env, {});
  assert.deepEqual(state(), { email_sent: 0, email_error: "unknown" }, "single use: the second report is ignored");
  for (const p of ["/api/mentor-intake/0/email", "/api/mentor-intake/01/email", "/api/mentor-intake/abc/email", "/api/mentor-intake/1/email/x"])
    assert.equal((await worker.fetch(post(p, { ok: true, token: j.token }), env, {})).status, 404, p);
});

/* ---------- 5. rate limiting ---------- */
test("rate limit: per IP per hour, other IPs unaffected, window resets", async () => {
  const env = { ...makeD1(), MENTOR_INTAKE_PER_IP_HOUR: "3", MENTOR_INTAKES_PER_DAY: "1000", MENTOR_REPORT_PER_IP_HOUR: "1000" };
  const realNow = Date.now;
  const t0 = Date.UTC(2026, 10, 29, 10, 5, 0);
  Date.now = () => t0;
  try {
    for (let i = 0; i < 3; i++) assert.equal((await worker.fetch(post("/api/mentor-intake", person(), "198.51.100.7"), env, {})).status, 200);
    const blocked = await worker.fetch(post("/api/mentor-intake", person(), "198.51.100.7"), env, {});
    assert.equal(blocked.status, 429);
    assert.deepEqual(await blocked.json(), { ok: false, error: "rate_limited" });
    // invalid and honeypot requests count too (they still cost the attacker a slot)
    assert.equal((await worker.fetch(post("/api/mentor-intake", { website: "x" }, "198.51.100.7"), env, {})).status, 429);
    assert.equal((await worker.fetch(post("/api/mentor-intake", person(), "198.51.100.8"), env, {})).status, 200, "another IP");
    Date.now = () => t0 + 3600_000;
    assert.equal((await worker.fetch(post("/api/mentor-intake", person(), "198.51.100.7"), env, {})).status, 200, "next window");
  } finally { Date.now = realNow; }
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes").get().n, 5);
});

test("rate limit: global daily cap counts stored submissions only", async () => {
  const env = { ...makeD1(), MENTOR_INTAKE_PER_IP_HOUR: "1000", MENTOR_INTAKES_PER_DAY: "2", MENTOR_REPORT_PER_IP_HOUR: "1000" };
  assert.equal((await worker.fetch(post("/api/mentor-intake", { full_name: "x" }, "192.0.2.1"), env, {})).status, 400, "invalid: not counted");
  assert.equal((await worker.fetch(post("/api/mentor-intake", person({ website: "bot" }), "192.0.2.2"), env, {})).status, 200, "honeypot: not counted");
  assert.equal((await worker.fetch(post("/api/mentor-intake", person(), "192.0.2.3"), env, {})).status, 200);
  assert.equal((await worker.fetch(post("/api/mentor-intake", person(), "192.0.2.4"), env, {})).status, 200);
  assert.equal((await worker.fetch(post("/api/mentor-intake", person(), "192.0.2.5"), env, {})).status, 429, "cap reached, any IP");
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes").get().n, 2);
});

test("rate limit: email report per IP", async () => {
  const env = { ...makeD1(), MENTOR_INTAKE_PER_IP_HOUR: "1000", MENTOR_INTAKES_PER_DAY: "1000", MENTOR_REPORT_PER_IP_HOUR: "2" };
  const j = await submit(env);
  for (let i = 0; i < 2; i++) assert.equal((await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, { ok: true, token: "0".repeat(32) }, "192.0.2.9"), env, {})).status, 200);
  assert.equal((await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, { ok: true, token: j.token }, "192.0.2.9"), env, {})).status, 429);
  assert.equal((await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, { ok: true, token: j.token }, "192.0.2.10"), env, {})).status, 200);
  assert.equal(env.sqlite.prepare("SELECT email_sent FROM mentor_intakes WHERE id = ?").get(j.id).email_sent, 1);
});

test("rate table: no raw IPs, salted keys, old rows pruned", async () => {
  const env = { ...open(), RATE_SALT: "test-salt" };
  env.sqlite.prepare("INSERT INTO mentor_rate (key, window_start, count) VALUES ('intake:old', ?, 9)").run(Math.floor(Date.now() / 1000) - 3 * 86400);
  await submit(env, {}, "203.0.113.77");
  const keys = env.sqlite.prepare("SELECT key FROM mentor_rate").all().map(r => r.key);
  assert.ok(!keys.includes("intake:old"), "rows older than 2 days are deleted");
  assert.ok(keys.every(k => !k.includes("203.0.113.77")), "raw IP not stored");
  assert.ok(keys.some(k => /^intake:[0-9a-f]{32}$/.test(k)));
  const unsalted = { ...open() };
  await submit(unsalted, {}, "203.0.113.77");
  const k2 = unsalted.sqlite.prepare("SELECT key FROM mentor_rate WHERE key LIKE 'intake:%'").get().key;
  assert.ok(!keys.includes(k2), "salt changes the key");
});

test("the therapist endpoints are not rate limited or otherwise changed by this", async () => {
  const env = { ...makeD1(), MENTOR_INTAKE_PER_IP_HOUR: "1" };
  for (let i = 0; i < 3; i++) assert.equal((await worker.fetch(post("/api/lead", { name: "בדיקה", phone: "0501234567" }, "192.0.2.50"), env, {})).status, 200);
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM mentor_rate").get().n, 0);
});
