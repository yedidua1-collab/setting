// Checks for the /mentors pages. Needs the preview server running (node mentors/preview-server.mjs).
// Run: node mentors/test/check.mjs [screenshot-dir]
// Never sends real email: formsubmit.co is intercepted.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const BASE = process.env.BASE || "http://localhost:8788";
const shots = process.argv[2];
const PHOTO = new URL("../../images/yedidya.jpg", import.meta.url).pathname;
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? "  ✓ " : "  ✗ ") + msg); if (!cond) fails++; };

const browser = await chromium.launch();
async function open(url, width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: shots ? 2 : 1, locale: "he-IL" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error" && !/fonts\.g|404/.test(m.text())) errors.push(m.text()); });
  const mails = [];
  await page.route("https://formsubmit.co/**", r => { mails.push(JSON.parse(r.request().postData() || "{}")); r.fulfill({ status: 200, contentType: "application/json", body: '{"success":"true"}' }); });
  await page.goto(BASE + url, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  return { ctx, page, errors, mails };
}
async function layout(page, label) {
  const r = await page.evaluate(() => {
    const doc = document.documentElement;
    const wide = [...document.querySelectorAll("body *")].filter(el => { const b = el.getBoundingClientRect(); return b.width && (b.right > doc.clientWidth + 1 || b.left < -1) && getComputedStyle(el).position !== "fixed"; })
      .filter(el => !el.closest(".papers,.ex-ribbon,.skip,[aria-hidden=true]") && el.name !== "website").map(el => el.tagName + "." + el.className).slice(0, 5);
    const imgs = [...document.images].filter(i => i.getAttribute("src") && i.complete && !i.naturalWidth).map(i => i.src);
    const small = [...document.querySelectorAll("a.btn,button.btn,summary,.choice")].filter(el => el.offsetParent && el.getBoundingClientRect().height < 40).map(el => el.textContent.trim().slice(0, 30));
    return { sw: doc.scrollWidth, cw: doc.clientWidth, wide, imgs, small, h1: document.querySelectorAll("h1").length };
  });
  ok(r.sw <= r.cw, `${label}: no horizontal scroll (${r.sw} <= ${r.cw})`);
  ok(r.wide.length === 0, `${label}: nothing sticks out of the page ${r.wide.join(" ")}`);
  ok(r.imgs.length === 0, `${label}: images load ${r.imgs.join(" ")}`);
  ok(r.small.length === 0, `${label}: tap targets >= 40px ${r.small.join(" | ")}`);
  ok(r.h1 === 1, `${label}: exactly one h1`);
}
async function shot(page, name) {
  if (!shots) return;
  await page.evaluate(() => { document.querySelectorAll(".rv").forEach(e => e.classList.add("in")); const d = document.querySelector(".faq details"); if (d) d.open = true; });
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
  await page.screenshot({ path: `${shots}/${name}-fold.png` });
}

for (const [w, h, tag] of [[390, 844, "mobile"], [1280, 860, "desktop"]]) {
  console.log(`\n${tag} ${w}px`);
  {
    const { ctx, page, errors } = await open("/mentors", w, h);
    await layout(page, "landing");
    const h1 = await page.textContent("h1");
    ok(h1.includes("אתה עוזר") && h1.includes("אבל מה עם שלך?"), "landing: slogan in the hero (masculine default)");
    await page.click('[data-set-g="f"]');
    ok((await page.textContent("h1")).includes("את עוזרת"), "landing: gender toggle switches to feminine");
    await page.click('[data-set-g="m"]');
    ok((await page.getAttribute(".js-wa", "href")).startsWith("https://wa.me/972"), "landing: WhatsApp link set");
    ok((await page.$$("a[href='/mentors/start']")).length >= 3, "landing: several CTAs to the questionnaire");
    ok(await page.isVisible("text=דוגמה להמחשה"), "landing: sample is labelled as an example");
    const text = await page.evaluate(() => document.body.innerText);
    ok(!/₪|\d+\s*%|\d{2,}\+/.test(text), "landing: no prices, percentages or counters in the copy");
    await shot(page, `landing-${tag}`);
    const ev = await page.evaluate(() => window.__events.map(e => e.name));
    ok(ev.includes("page_view"), "landing: analytics page_view fired");
    ok(await page.evaluate(() => { const i = document.querySelector(".me img"); return !!i && i.naturalWidth > 0; }), "landing: Yedidya's photo loads from /images/yedidya.jpg");
    ok(errors.length === 0, "landing: no JS errors " + errors.join(" | "));
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await open("/mentors/sample", w, h);
    await layout(page, "sample");
    ok(await page.isVisible(".demo-bar"), "sample: example banner visible");
    await shot(page, `sample-${tag}`);
    ok(errors.length === 0, "sample: no JS errors " + errors.join(" | "));
    await ctx.close();
  }
  {
    const { ctx, page, errors, mails } = await open("/mentors/start?utm_source=test", w, h);
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.reload({ waitUntil: "networkidle" });
    await layout(page, "start step 1");
    await shot(page, `start-${tag}`);
    await page.click("#nextBtn");
    ok(await page.isVisible("#full_name_err"), "start: name required on step 1");
    await page.fill("#full_name", "בדיקה אוטומטית");
    await page.fill("#studies", "B.A. בפסיכולוגיה");
    await page.setInputFiles("#file_photo", PHOTO);
    await page.waitForSelector(".drop .preview:not([hidden])", { timeout: 5000 }).catch(() => {});
    ok(await page.isVisible(".drop .preview"), "start: photo resized and previewed");
    await page.click("#nextBtn");
    await page.check('input[name=services][value="כתיבת התיאור העצמי"]', { force: true });
    await page.check("#fmt_f2f", { force: true });
    ok(await page.isVisible("#city"), "start: city appears for face-to-face");
    await page.fill("#city", "חיפה");
    await layout(page, "start step 2");
    await page.click("#nextBtn");
    await page.fill("#path", "טקסט בדיקה");
    await page.click("#nextBtn");
    await layout(page, "start step 4");
    await page.fill("#phone", "050-0000000");
    await page.fill("#email", "test@example.com");
    const ev1 = await page.evaluate(() => window.__events.map(e => e.name));
    ok(ev1.includes("form_start") && ev1.includes("form_step"), "start: form_start / form_step events fired");
    await page.click("#submitBtn");
    ok(await page.isVisible("#consent_err"), "start: privacy consent required");
    ok(await page.isVisible("#privacy"), "start: privacy note visible");
    await page.reload({ waitUntil: "networkidle" });
    ok((await page.inputValue("#city")) === "חיפה" && await page.isVisible("#submitBtn"), "start: draft restored after reload");
    await page.setInputFiles("#file_photo", PHOTO); // the photo lives in memory only, so it is re-attached after the reload
    await page.waitForFunction(() => !document.querySelector(".drop .preview").hidden, null, { timeout: 5000 }).catch(() => {});
    await page.check("#consent");
    await page.click("#submitBtn");
    await page.waitForSelector("#done:not([hidden])", { timeout: 5000 }).catch(() => {});
    ok(await page.isVisible("#done"), "start: success screen shown");
    ok(mails.length === 1 && mails[0]["1. שם"] === "בדיקה אוטומטית" && mails[0]["10. עיר/אזור"] === "חיפה", "start: email payload has the answers");
    ok(mails[0] && /utm_source=test/.test(mails[0]["מקור הגעה"] || ""), "start: traffic source (captured on this page) attached");
    ok(await page.isHidden("#photoNote"), "start: no 'send the photo on WhatsApp' note when the server saved it");
    await page.waitForTimeout(600);
    const rows = await (await fetch(BASE + "/__dev/mentor-intakes")).json();
    const row = rows[rows.length - 1] || {};
    ok(row.full_name === "בדיקה אוטומטית" && row.answers.city === "חיפה" && row.answers.services?.includes("כתיבת התיאור העצמי"), "start: stored in the (local) database with answers JSON");
    ok(row.photos === 1 && row.source?.utm_source === "test", "start: photo + source stored");
    ok(row.email_sent === 1, "start: email report reached the worker (email_sent = 1)");
    const link = mails[0] && mails[0]["5. תמונה"];
    const img = link && link.includes("/files/m/") ? await fetch(link) : null;
    ok(img && img.status === 200 && img.headers.get("content-type") === "image/jpeg", "start: photo link in the email works " + link);
    const ev = await page.evaluate(() => window.__events.map(e => e.name));
    ok(ev.includes("form_submit"), "start: form_submit event fired");
    ok(await page.evaluate(() => !localStorage.getItem("setting-mentor-intake-draft-v1")), "start: draft cleared after sending");
    await shot(page, `start-done-${tag}`);
    ok(errors.length === 0, "start: no JS errors " + errors.join(" | "));
    await ctx.close();
  }
  {
    const { ctx, page } = await open("/mentors/start", w, h);
    await page.unroute("https://formsubmit.co/**");
    await page.route("https://formsubmit.co/**", r => r.abort());
    await page.route("**/api/mentor-intake", r => r.fulfill({ status: 404, body: "Not found" }));
    await page.evaluate(() => localStorage.setItem("setting-mentor-intake-draft-v1", JSON.stringify({ step: 3, v: { full_name: "x y", phone: "0500000000", email: "a@b.co" } })));
    await page.reload({ waitUntil: "networkidle" });
    await page.check("#consent");
    await page.click("#submitBtn");
    await page.waitForSelector("#sendErr:not([hidden])", { timeout: 5000 }).catch(() => {});
    ok(await page.isVisible("#sendErr"), "start: error + copy fallback when nothing could be sent");
    await ctx.close();
  }
  {
    // Server save fails, email works: still counts as sent, and asks for the photo on WhatsApp.
    const { ctx, page, mails } = await open("/mentors/start", w, h);
    await page.route("**/api/mentor-intake", r => r.fulfill({ status: 500, contentType: "application/json", body: '{"ok":false}' }));
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "networkidle" });
    await page.fill("#full_name", "רק מייל");
    await page.setInputFiles("#file_photo", PHOTO);
    await page.waitForSelector(".drop .preview:not([hidden])", { timeout: 5000 }).catch(() => {});
    for (let i = 0; i < 3; i++) await page.click("#nextBtn");
    await page.fill("#phone", "0500000000"); await page.fill("#email", "a@b.co"); await page.check("#consent");
    await page.click("#submitBtn");
    await page.waitForSelector("#done:not([hidden])", { timeout: 5000 }).catch(() => {});
    ok(await page.isVisible("#done") && await page.isVisible("#photoNote"), "start: email-only fallback shows success + WhatsApp photo note");
    ok(mails.length === 1 && /לא נשמרה/.test(mails[0]["5. תמונה"]), "start: email says the photo was not stored");
    await ctx.close();
  }
}
await browser.close();
console.log(fails ? `\n${fails} check(s) failed` : "\nall checks passed");
process.exit(fails ? 1 : 0);
