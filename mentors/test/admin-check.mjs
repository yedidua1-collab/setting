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
page.on("request", r => { if (!r.url().startsWith(BASE) && !/^(data|blob):/.test(r.url())) outside.push(r.url()); });
page.on("dialog", d => { dialogs.push(d.type() + ":" + d.message()); d.dismiss(); }); // native dialogs are not used; any one is recorded

const storage = () => page.evaluate(async () => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie,
  idb: indexedDB.databases ? (await indexedDB.databases()).length : 0, url: location.href, html: document.documentElement.outerHTML }));
const noToken = async label => {
  const s = await storage();
  const ck = await ctx.cookies();
  ok(s.ls === 0 && s.ss === 0 && s.cookie === "" && s.idb === 0 && ck.length === 0, `${label}: no localStorage / sessionStorage / cookies / IndexedDB`);
  ok(!s.url.includes(TOKEN) && !s.html.includes(TOKEN), `${label}: token not in the URL or the page`);
};

page.setDefaultTimeout(5000);
try { // a step that times out or throws counts as one failure; the summary line is always printed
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
const rowBefore = JSON.stringify(env.sqlite.prepare("SELECT * FROM mentor_intakes WHERE id = ?").get(a.id));
const seenBefore = seen.length;
await page.click(`#rows tr[data-id="${a.id}"]`);
await page.waitForSelector("#dPhoto img");
await page.waitForFunction(() => document.querySelector("#dPhoto img").complete);
ok(await page.evaluate(() => document.querySelector("#dPhoto img").naturalWidth > 0), "detail: photo shows");
ok(await page.evaluate(() => document.querySelector("#dPhoto img").src.startsWith("blob:")), "detail: photo comes from a blob: URL");
const photoReq = seen.slice(seenBefore).filter(x => x.url === `/api/mentor-admin/intakes/${a.id}/photo`);
ok(photoReq.length === 1 && photoReq[0].auth === "Bearer " + TOKEN, "detail: photo fetched from the owner route with the Bearer header");
ok(!seen.some(x => x.url.startsWith("/files/m/") || x.url.includes(TOKEN)), "no /files/m/ request and no token in any URL");
ok(JSON.stringify(env.sqlite.prepare("SELECT * FROM mentor_intakes WHERE id = ?").get(a.id)) === rowBefore, "opening a submission changes nothing in the row");
ok((await page.textContent("#dFields")).includes("מלווה לתואר שני"), "detail: answers shown");
await noToken("detail");

// 6. delete: in-page confirm dialog; cancel, Esc, then confirm
await page.click("#deleteBtn");
await page.waitForSelector("#confirmDlg[open]");
ok((await page.textContent("#confirmText")).includes(`#${a.id}`), "delete opens a confirm dialog naming the submission");
await page.click("#confirmNo");
await page.waitForTimeout(200);
ok(await page.isHidden("#confirmDlg") && await page.isVisible("#detail"), "cancel closes it and keeps the submission open");
await page.click("#deleteBtn");
await page.waitForSelector("#confirmDlg[open]");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
ok(env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes WHERE id = ?").get(a.id).n === 1 && !seen.some(x => x.method === "DELETE"), "cancel / Esc: nothing deleted, no DELETE sent");
await page.click("#deleteBtn");
await page.waitForSelector("#confirmDlg[open]");
await page.click("#confirmYes");
await page.waitForSelector("#list:not([hidden])");
await page.waitForFunction(n => document.querySelectorAll("#rows tr").length === n, 1);
ok(env.sqlite.prepare("SELECT count(*) n FROM mentor_intakes WHERE id = ?").get(a.id).n === 0
  && env.sqlite.prepare("SELECT count(*) n FROM mentor_intake_files WHERE intake_id = ?").get(a.id).n === 0, "confirm: intake and photo rows deleted");
ok(await page.evaluate(() => !document.querySelector("#dPhoto img")), "photo removed from the page after delete");
ok(dialogs.length === 0, "no native alert/confirm used");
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

} catch (e) { ok(false, "check stopped early: " + String(e.message).split("\n")[0]); }
await browser.close();
server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
