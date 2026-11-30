// Worker tests against an in-memory SQLite D1. No network: global fetch is replaced and fails the test if used.
// Run: node build.mjs && node --test mentors/test/
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeD1 } from "./d1-sqlite.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const worker = (await import(pathToFileURL(path.join(root, "worker/worker.js")))).default;
globalThis.fetch = async (u) => { throw new Error("network call in test: " + u); };

const BASE = "https://setting.test";
const req = (p, init) => new Request(BASE + p, init);
const post = (p, body, headers = {}) => req(p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const tinyJpeg = fs.readFileSync(path.join(root, "images/yedidya.jpg")).toString("base64");
const good = () => ({ full_name: "נועה בדיקה", phone: "050-1234567", email: "noa@example.com", consent: true,
  headline: "מלווה לתואר שני", services: ["כתיבת התיאור העצמי", "הכנה לראיונות קבלה"], tracks: ["קלינית"], format: ["בזום"],
  path: "טקסט", tone: "חם ואישי", source: { utm_source: "ig", evil: "x" }, website: "",
  files: [{ kind: "photo", mime: "image/jpeg", name: "me.jpg", data: tinyJpeg }] });

let env;
// The functional tests below send many submissions from one (missing) IP, so limits are raised here;
// the limits themselves are tested in security.test.mjs.
before(() => { env = { ...makeD1(), MENTOR_INTAKE_PER_IP_HOUR: "1000", MENTOR_REPORT_PER_IP_HOUR: "1000", MENTOR_INTAKES_PER_DAY: "1000" }; });

/* ---------- therapist site: behaviour identical to the previous commit ---------- */
test("existing routes respond exactly like the previous worker", async () => {
  // Load the worker code from the commit before the mentors backend into a temp dir, with TODAY's assets.js:
  // routing, status and headers must be identical, while page content comes from the current therapist source files
  // (therapist copy keeps changing on main; that is not a routing change).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oldworker-"));
  fs.writeFileSync(path.join(dir, "worker.js"), execFileSync("git", ["show", "29b0c7c:worker/worker.js"], { cwd: root }));
  fs.copyFileSync(path.join(root, "worker/assets.js"), path.join(dir, "assets.js"));
  const old = (await import(pathToFileURL(path.join(dir, "worker.js")))).default;
  const envOld = makeD1();
  const cases = [
    () => req("/"), () => req("/start"), () => req("/start/"), () => req("/explore"), () => req("/some/unknown/page"),
    () => req("/images/yedidya.jpg"), () => req("/images/og.jpg"), () => req("/api/lead"),
    () => post("/api/lead", { name: "x" }), () => post("/api/lead", "not json"), () => post("/api/lead", { name: "בדיקה", phone: "0501234567", website: "bot" }),
    () => post("/api/intake", { full_name: "a" }), () => req("/files/" + "0".repeat(32) + "/1"),
    () => req("/mentorsX"), // starts with /mentors but is not a mentors route: falls through like before
  ];
  for (const mk of cases) {
    const a = await old.fetch(mk(), envOld, {}), b = await worker.fetch(mk(), env, {});
    const r = mk(); const label = r.method + " " + new URL(r.url).pathname;
    assert.equal(b.status, a.status, label + " status");
    assert.deepEqual([...b.headers], [...a.headers], label + " headers");
    assert.deepEqual(Buffer.from(await b.arrayBuffer()), Buffer.from(await a.arrayBuffer()), label + " body");
  }
});

test("served therapist and mentors pages equal their source files", async () => {
  for (const [p, f] of [["/", "index.html"], ["/start", "start.html"], ["/explore", "explore.html"],
    ["/mentors", "mentors/index.html"], ["/mentors/start", "mentors/start.html"], ["/mentors/sample", "mentors/sample.html"]]) {
    const r = await worker.fetch(req(p), env, {});
    assert.equal(r.status, 200, p);
    assert.equal(await r.text(), fs.readFileSync(path.join(root, f), "utf8"), p + " == " + f);
  }
});

test("therapist lead + intake still save to their own tables", async () => {
  const r1 = await worker.fetch(post("/api/lead", { name: "בדיקה", phone: "0501234567", field: "קליני" }), env, {});
  assert.equal(r1.status, 200); const j1 = await r1.json(); assert.ok(j1.ok && j1.id);
  const r2 = await worker.fetch(post("/api/intake", { full_name: "בדיקה", phone: "0501234567", email: "a@b.co", locations: ["אונליין (זום)"],
    files: [{ kind: "photo", mime: "image/jpeg", data: tinyJpeg }] }), env, {});
  const j2 = await r2.json(); assert.ok(j2.ok && j2.token && j2.files.length === 1);
  const img = await worker.fetch(req(`/files/${j2.token}/${j2.files[0].id}`), env, {});
  assert.equal(img.status, 200);
  assert.equal(env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes").get().n, 0, "therapist intake did not touch mentor tables");
});

/* ---------- mentors pages ---------- */
test("mentors pages are served, start/sample are noindex", async () => {
  for (const [p, noindex, needle] of [["/mentors", false, "אבל מה עם שלך?"], ["/mentors/", false, "אבל מה עם שלך?"],
    ["/mentors/start", true, "שאלון אפיון"], ["/mentors/start/", true, "שאלון אפיון"], ["/mentors/sample", true, "דוגמה להמחשה"]]) {
    const r = await worker.fetch(req(p), env, {});
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get("content-type"), /text\/html/);
    assert.equal(r.headers.get("x-robots-tag"), noindex ? "noindex" : null, p + " robots");
    assert.ok((await r.text()).includes(needle), p + " content");
  }
  const photo = await worker.fetch(req("/images/yedidya.jpg"), env, {});
  assert.equal(photo.status, 200); assert.equal(photo.headers.get("content-type"), "image/jpeg");
});

test("served mentors pages never mention FormSubmit; FAQ: database only, no notification, WhatsApp for urgent", async () => {
  const e = { ...env, ADMIN_TOKEN: "x".repeat(40) };
  for (const p of ["/mentors", "/mentors/start", "/mentors/sample", "/mentors/admin"]) {
    const r = await worker.fetch(req(p), e, {});
    assert.equal(r.status, 200, p);
    assert.doesNotMatch(await r.text(), /formsubmit/i, p);
  }
  const faq = await (await worker.fetch(req("/mentors"), env, {})).text();
  const ans = faq.slice(faq.indexOf("מה קורה עם התשובות שלי בשאלון?"), faq.indexOf("</details>", faq.indexOf("מה קורה עם התשובות שלי בשאלון?")));
  assert.ok(ans.includes("נשמרות רק במאגר הפניות של Setting, בלי שום שירות מייל חיצוני"), "FAQ: database only, no external mail service");
  assert.ok(ans.includes("אין התראה אוטומטית"), "FAQ: says there is no automatic notification");
  assert.match(ans, /<a class="js-wa" href="#"[^>]*>בוואטסאפ<\/a>/, "FAQ: WhatsApp link for urgent things (href set by the page script)");
  for (const stale of ["מגיע אליי במייל", "ממשק ניהול", "FormSubmit"]) assert.ok(!ans.includes(stale), "FAQ: no '" + stale + "'");
});

/* ---------- mentors questionnaire API ---------- */
test("valid submission is stored with whitelisted answers, source and one photo", async () => {
  const r = await worker.fetch(post("/api/mentor-intake", { ...good(), unknown_field: "drop me", files: [...good().files, ...good().files] }), env, {});
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(j.ok && j.id && /^[0-9a-f]{32}$/.test(j.token));
  assert.equal(j.files.length, 1, "max one photo");
  const row = env.sqlite.prepare("SELECT * FROM mentor_intakes WHERE id = ?").get(j.id);
  assert.equal(row.full_name, "נועה בדיקה"); assert.equal(row.status, "new"); assert.equal(row.email_sent, 0);
  const a = JSON.parse(row.answers);
  assert.deepEqual(a.services, ["כתיבת התיאור העצמי", "הכנה לראיונות קבלה"]);
  assert.equal(a.tone, "חם ואישי"); assert.equal(a.unknown_field, undefined); assert.equal(a.full_name, undefined);
  assert.deepEqual(JSON.parse(row.source), { utm_source: "ig" });
  const img = await worker.fetch(req(`/files/m/${j.token}/${j.files[0].id}`), env, {});
  assert.equal(img.status, 200); assert.equal(img.headers.get("content-type"), "image/jpeg"); assert.equal(img.headers.get("x-robots-tag"), "noindex");
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), Buffer.from(tinyJpeg, "base64"));
  assert.equal((await worker.fetch(req(`/files/m/${"f".repeat(32)}/${j.files[0].id}`), env, {})).status, 404, "wrong token");
  assert.equal((await worker.fetch(req(`/files/${j.token}/${j.files[0].id}`), env, {})).status, 404, "therapist file route can't read mentor photos");
});

test("email report updates once, and only with the right token", async () => {
  const j = await (await worker.fetch(post("/api/mentor-intake", { ...good(), files: [] }), env, {})).json();
  await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, { ok: true, token: "0".repeat(32) }), env, {});
  assert.equal(env.sqlite.prepare("SELECT email_sent FROM mentor_intakes WHERE id = ?").get(j.id).email_sent, 0, "wrong token ignored");
  await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, { ok: false, error: "429 too many", token: j.token }), env, {});
  await worker.fetch(post(`/api/mentor-intake/${j.id}/email`, { ok: true, token: j.token }), env, {});
  const row = env.sqlite.prepare("SELECT email_sent, email_error FROM mentor_intakes WHERE id = ?").get(j.id);
  assert.deepEqual({ ...row }, { email_sent: 0, email_error: "429 too many" }, "first report wins");
});

test("rejects invalid input, honours the honeypot and size limits", async () => {
  const count = () => env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes").get().n;
  const before = count();
  for (const bad of [{ ...good(), full_name: "x" }, { ...good(), phone: "123" }, { ...good(), email: "nope" }, { ...good(), consent: false }, { ...good(), consent: "true" }]) {
    const r = await worker.fetch(post("/api/mentor-intake", bad), env, {});
    assert.equal(r.status, 400);
  }
  assert.equal((await worker.fetch(post("/api/mentor-intake", "{not json"), env, {})).status, 400);
  assert.equal((await worker.fetch(post("/api/mentor-intake", "null"), env, {})).status, 400);
  const hp = await worker.fetch(post("/api/mentor-intake", { ...good(), website: "http://spam" }), env, {});
  assert.deepEqual(await hp.json(), { ok: true }, "honeypot: fake ok, no id");
  assert.equal((await worker.fetch(req("/api/mentor-intake"), env, {})).status, 405);
  const big = JSON.stringify({ ...good(), extra: "x".repeat(2_600_000) });
  assert.equal((await worker.fetch(post("/api/mentor-intake", big), env, {})).status, 413);
  assert.equal((await worker.fetch(post("/api/mentor-intake", "{}", { "content-length": "9999999" }), env, {})).status, 413);
  assert.equal(count(), before, "nothing stored");
  // bad photo is skipped, text is still stored; long text is clipped
  const r = await worker.fetch(post("/api/mentor-intake", { ...good(), why: "א".repeat(9000), services: Array(30).fill("x"),
    files: [{ mime: "image/gif", data: tinyJpeg }] }), env, {});
  const j = await r.json(); assert.equal(j.files.length, 0);
  const a = JSON.parse(env.sqlite.prepare("SELECT answers FROM mentor_intakes WHERE id = ?").get(j.id).answers);
  assert.equal(a.why.length, 6000); assert.equal(a.services.length, 12);
});
