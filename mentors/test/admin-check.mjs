// Browser check for /mentors/admin. Self-contained: starts its own local server with the REAL worker, an in-memory SQLite D1
// and a random test ADMIN_TOKEN (never written anywhere). Nothing talks to Cloudflare.
// Run: node build.mjs && node mentors/test/admin-check.mjs
import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { makeD1 } from "./d1-sqlite.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const worker = (await import("../../worker/worker.js")).default;
const PHOTO = new URL("../../images/yedidya.jpg", import.meta.url).pathname;
const fs = await import("node:fs");

const TOKEN = crypto.randomBytes(24).toString("hex");
const env = { ...makeD1(), ADMIN_TOKEN: TOKEN, MENTOR_INTAKE_PER_IP_HOUR: "1000", MENTOR_INTAKES_PER_DAY: "1000" };
const seen = []; // every request the server got: method, path, authorization
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://" + req.headers.host);
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, cookie: req.headers.cookie || null });
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
    const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body }), env, {});
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let passed = 0, failed = 0;
const ok = (cond, msg) => { console.log((cond ? "  ✓ " : "  ✗ ") + msg); cond ? passed++ : failed++; };
const submit = extra => worker.fetch(new Request(BASE + "/api/mentor-intake", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ full_name: "נועה בדיקה", phone: "0501234567", email: "noa@example.com", consent: true, headline: "מלווה לתואר שני", ...extra }) }), env, {}).then(r => r.json());
const a = await submit({ files: [{ mime: "image/jpeg", name: "me.jpg", data: fs.readFileSync(PHOTO).toString("base64") }] });
const b = await submit({ full_name: "<img src=x onerror=\"window.__xss=1\">", headline: "<script>window.__xss=2</script>" });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "he-IL" });
const page = await ctx.newPage();
const errors = [], outside = [], dialogs = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error" && !/401|429/.test(m.text())) errors.push(m.text()); });
page.on("request", r => { if (!r.url().startsWith(BASE) && !r.url().startsWith("data:")) outside.push(r.url()); });
let confirmAnswer = false;
page.on("dialog", d => { dialogs.push(d.type() + ":" + d.message()); d.type() === "confirm" && confirmAnswer ? d.accept() : d.dismiss(); });

const storage = () => page.evaluate(async () => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie,
  idb: indexedDB.databases ? (await indexedDB.databases()).length : 0, url: location.href, html: document.documentElement.outerHTML }));
const noToken = async label => {
  const s = await storage();
  const ck = await ctx.cookies();
  ok(s.ls === 0 && s.ss === 0 && s.cookie === "" && s.idb === 0 && ck.length === 0, `${label}: no localStorage / sessionStorage / cookies / IndexedDB`);
  ok(!s.url.includes(TOKEN) && !s.html.includes(TOKEN), `${label}: token not in the URL or the page`);
};

// 1. page served, headers
const resp = await page.goto(BASE + "/mentors/admin", { waitUntil: "networkidle" });
ok(resp.status() === 200, "page loads (200)");
const h = resp.headers();
ok(h["cache-control"] === "no-store" && /noindex/.test(h["x-robots-tag"]) && /default-src 'none'/.test(h["content-security-policy"]), "page is no-store, noindex, strict CSP");
ok(await page.getAttribute("html", "dir") === "rtl" && await page.getAttribute("html", "lang") === "he", "Hebrew RTL");
ok(await page.isVisible("#tok") && await page.isHidden("#list"), "asks for the token first, list hidden");

// 2. wrong token
await page.fill("#tok", "wrong-token-wrong-token-wrong");
await page.click("#loginForm button[type=submit]");
await page.waitForSelector("#loginErr:not([hidden])");
ok(await page.isVisible("#loginErr") && await page.isHidden("#list"), "wrong token: error shown, no list");

// 3. right token
const before = seen.length;
await page.fill("#tok", TOKEN);
await page.click("#loginForm button[type=submit]");
await page.waitForSelector("#list:not([hidden])");
const rows = await page.$$eval("#rows tr", trs => trs.map(t => t.textContent));
ok(rows.length === 2 && rows[1].includes("נועה בדיקה") && rows[1].includes("יש") && rows[0].includes("אין"), "list shows both submissions with photo yes/no");
ok(await page.inputValue("#tok") === "", "token field cleared after login");
const apiCalls = seen.slice(before).filter(s => s.url.startsWith("/api/mentor-admin/"));
ok(apiCalls.length > 0 && apiCalls.every(s => s.auth === "Bearer " + TOKEN && !s.url.includes(TOKEN) && !s.cookie), "API calls carry the token only in Authorization: Bearer (not URL, not cookie)");
await noToken("after login");

// 4. XSS in stored answers is shown as text
ok(rows[0].includes("<img src=x"), "HTML in a name is shown as text");
await page.click(`#rows tr[data-id="${b.id}"]`);
await page.waitForSelector("#detail:not([hidden])");
ok(await page.evaluate(() => !window.__xss && !document.querySelector("#detail img, #detail script")), "HTML in answers is not executed or rendered");
await page.click("#backBtn");
await page.waitForSelector("#list:not([hidden])");

// 5. detail with photo
await page.click(`#rows tr[data-id="${a.id}"]`);
await page.waitForSelector("#dPhoto img");
await page.waitForFunction(() => document.querySelector("#dPhoto img").complete);
ok(await page.evaluate(() => document.querySelector("#dPhoto img").naturalWidth > 0), "detail: photo loads through a fresh /files/m/ link");
ok((await page.textContent("#dFields")).includes("מלווה לתואר שני"), "detail: answers shown");
await noToken("detail");

// 6. delete: cancel, then confirm
confirmAnswer = false;
await page.click("#deleteBtn");
await page.waitForTimeout(300);
ok(dialogs.some(d => d.startsWith("confirm:")) && await page.isVisible("#detail"), "delete asks to confirm; cancel keeps it");
ok(env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes WHERE id = ?").get(a.id).n === 1, "cancel: nothing deleted");
confirmAnswer = true;
await page.click("#deleteBtn");
await page.waitForSelector("#list:not([hidden])");
await page.waitForFunction(n => document.querySelectorAll("#rows tr").length === n, 1);
ok(env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes WHERE id = ?").get(a.id).n === 0
  && env.sqlite.prepare("SELECT count(*) n FROM mentor_intake_files WHERE intake_id = ?").get(a.id).n === 0, "confirm: intake and photo rows deleted");
const del = seen.find(s => s.method === "DELETE");
ok(del && del.auth === "Bearer " + TOKEN, "DELETE sent with the Bearer header");

// 7. reload forgets the token
await page.reload({ waitUntil: "networkidle" });
ok(await page.isVisible("#tok") && await page.isHidden("#list"), "after reload: token is gone, asks again");
await noToken("after reload");

// 8. lock button
await page.fill("#tok", TOKEN);
await page.click("#loginForm button[type=submit]");
await page.waitForSelector("#list:not([hidden])");
await page.click("#lockBtn");
ok(await page.isVisible("#tok") && await page.evaluate(() => document.querySelectorAll("#rows tr").length === 0), "lock: back to the token screen, list cleared");

ok(outside.length === 0, "no request outside this site " + outside.join(" "));
ok(errors.length === 0, "no page errors " + errors.join(" | "));

// 9. ADMIN_TOKEN unset: the page itself is 404
delete env.ADMIN_TOKEN;
const off = await page.goto(BASE + "/mentors/admin");
ok(off.status() === 404, "ADMIN_TOKEN unset: /mentors/admin is 404");

await browser.close();
server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
