# Setting for mentors (/mentors)

A landing page plus characterization questionnaire for a new service: landing pages and sites for master's-degree-in-psychology mentors (מלווים לתואר שני).
Hero line (from Yedidya's brief): "את התיאור העצמי של המועמד שלך אתה עוזר לכתוב. אבל מה עם שלך?"

**Status: built and tested locally on branch `mentors-landing`. NOT deployed.** Nothing has been pushed, applied to D1 or published.

## Files
| File | Route | What |
|---|---|---|
| `index.html` | `/mentors` | Landing page. Masculine/feminine address toggle for the hero copy. |
| `start.html` | `/mentors/start` (noindex) | שאלון אפיון: 4 steps, 24 questions, draft autosaved in localStorage, privacy note + consent. |
| `sample.html` | `/mentors/sample` (noindex) | Fictional sample mentor page (נועה כרמי), labelled "דוגמה להמחשה" at the top and the bottom. |
| `preview-server.mjs` | | Local preview: the real `worker/worker.js` + an in-memory SQLite stand-in for D1. |
| `test/worker.test.mjs` | | Worker tests (node:test), including a byte-for-byte comparison of every therapist route against the previous worker. |
| `test/security.test.mjs` | | Photo route, upload validation, email report and rate-limit tests. |
| `test/d1-sqlite.mjs` | | The D1 stand-in (node:sqlite), loads `db/schema.sql`. |
| `test/check.mjs` | | Playwright checks at 390px and 1280px against the preview server. |

Backend pieces outside this folder: `worker/worker.js` (`routeMentors`, `handleMentorIntake`, `mentorGate`, `readCapped`), `build.mjs` (exports `MENTORS`, `MENTORS_START`, `MENTORS_SAMPLE`), `db/schema.sql` (tables `mentor_intakes` incl. `photo_expires_at`, `mentor_intake_files`, `mentor_rate`). `test/d1-sqlite.mjs` loads `db/schema.sql` as is, so the test DB always has the same columns.

## Run locally
```bash
node build.mjs
```
```bash
npm test
```
```bash
node mentors/preview-server.mjs
```
Then, in another terminal:
```bash
node mentors/test/check.mjs
```
Open http://localhost:8788/mentors. `GET /__dev/mentor-intakes` (preview server only, not in the worker) shows what was stored.
Warning: a manual submit in a real browser sends a real FormSubmit email to `LEAD_EMAIL`. The Playwright checks intercept it; nothing in the tests contacts formsubmit.co.

## How a submission works
1. `POST /api/mentor-intake` → `handleMentorIntake`, in this order:
   - cross-site: `Origin` present and not this host (including `Origin: null`), or `Sec-Fetch-Site: cross-site` → 403;
   - `Content-Type` not `application/json` (parameters like `; charset=utf-8` are fine) → 415;
   - per-IP limit: 5 requests per hour; every request that got past the two checks above counts (invalid, oversize and honeypot ones too) → 429;
   - body read as a stream with a hard cap of 2.5 MB: reading stops and the stream is cancelled as soon as the cap is passed → 413. A declared `content-length` over the cap is refused without reading; a small or missing one is not trusted;
   - JSON parse; honeypot `website` filled → fake `{ok:true}`, nothing stored;
   - required: name, phone (9+ digits), email, `consent: true` → else 400;
   - global cap: 100 stored submissions per day (only valid ones count) → 429;
   - only known fields are kept, each clipped (text up to 6000 chars, lists up to 12 items), stored as JSON in `mentor_intakes.answers`; UTM source (`utm_source/medium/campaign`, `ref`) in `source`;
   - at most 1 photo, see "Photos" below. A rejected photo never blocks the text answers.
2. The browser emails the answers through FormSubmit (Cloudflare IPs get 429 from FormSubmit), with a link to the photo at `/files/m/<token>/<id>` (the link works for 30 days by default, see "Photo link expiry"), then reports to `POST /api/mentor-intake/:id/email`.
3. Sent = at least one of the two worked. Email only (including when the worker answered 429): the success screen asks for the photo on WhatsApp. Neither: error + "copy all answers".

Read submissions: `SELECT id, created_at, full_name, phone, email, answers, source, status, email_sent FROM mentor_intakes ORDER BY created_at DESC`.

## Security notes (what the code does today)
**Token.** Each submission gets a 128-bit token from `crypto.getRandomValues` (32 hex chars). It is the only secret: anyone who has the token and the photo id can see the photo, and it is sent only in the email to Yedidya and to the browser that submitted.

**Photo route `/files/m/<token>/<id>`.** The path must match `^/files/m/[0-9a-f]{32}/[1-9]\d{0,14}$`; anything else under `/files/m/` is a plain 404 (never the homepage). The row is looked up by photo id, then the stored token is compared to the one in the URL with a constant-time compare (`safeEqual`). Wrong token, other intake's id, unknown id or expired link: the same 404. Headers: `content-type` = the stored type (set from the file bytes, re-checked against jpeg/png/webp), `x-content-type-options: nosniff`, `cache-control: private, no-store`, `x-robots-tag: noindex`, `content-security-policy: default-src 'none'; sandbox`, `referrer-policy: no-referrer`. The therapist route `/files/<token>/<id>` reads only `intake_files`/`intakes`, the mentor route only `mentor_intake_files`/`mentor_intakes`, so neither can read the other's photos (tested both ways). `../` in a URL is resolved by the URL parser before the worker sees it.

**Photos (upload).** Claimed MIME must be image/jpeg, png or webp; base64 must be strict (length multiple of 4, only `A-Z a-z 0-9 + /`, padding only at the end); decoded size at most 1,100,000 bytes; the first bytes must be a JPEG, PNG or WEBP signature, and the stored type is the one detected from the bytes, not the claimed one. SVG, HTML, GIF, PDF or anything else with an image MIME is dropped. Only the first file is looked at. This does not decode the whole image, so a file with a valid signature and junk after it is stored; it is still served only as an image with `nosniff` and a sandbox CSP.

**Photo link expiry.** Each intake row gets `photo_expires_at` = now + `MENTOR_PHOTO_TTL_DAYS` days (Worker var; **default 30, for Yedidya to confirm**; whole days 1 to 365, anything else falls back to 30). After that the photo route answers 404. A row with `photo_expires_at` NULL is never served (fails closed). Expiry only stops the link: the photo stays in D1 until it is deleted (see "Retention"). To reopen one link by hand: `UPDATE mentor_intakes SET photo_expires_at = datetime('now', '+7 days') WHERE id = 42;`. The email itself does not say when the link expires.

**Cross-site and content-type gate.** Both mentor POST routes (`/api/mentor-intake` and `/api/mentor-intake/:id/email`) refuse cross-site requests with 403 and non-JSON content types with 415, before anything is counted, read or stored. A request with no `Origin` header (curl, server-side tools) is allowed, so these checks are against browsers on other sites, not a substitute for the rate limits. The questionnaire posts same-origin `application/json` with `fetch`, which also works on the local preview server (`Origin: http://localhost:8788` to host `localhost:8788`). The worker never answers CORS preflights, so another site can't send a JSON POST from a visitor's browser.

**Body size.** Both routes read the body as a stream with a byte cap (2.5 MB for the questionnaire, 4 KB for the email report) and cancel the stream as soon as it is passed. No mentor route calls `request.text()` / `request.json()` on the raw body.

**Email report `POST /api/mentor-intake/:id/email`.** Needs the intake's token (constant-time compare). Single use: only the first report changes the row (`email_sent = 0 AND email_error IS NULL`). It always answers `{ok:true}`, so it says nothing about whether the id or token exists. With only the id an attacker can do nothing except use up their own per-IP limit (30 per hour).

**Rate limiting.** Fixed windows in D1 table `mentor_rate`, one atomic upsert per hit. Keys are `intake:<hash>`, `report:<hash>` and `global:intakes`, where hash = first 32 hex of SHA-256(`RATE_SALT` + `|` + IP). Raw IPs are never stored. Rows older than 2 days are deleted on each intake. Limits can be changed with Worker vars `MENTOR_INTAKE_PER_IP_HOUR`, `MENTOR_REPORT_PER_IP_HOUR`, `MENTOR_INTAKES_PER_DAY`. **Set `RATE_SALT` as a Worker secret before launch**: without it the hash of an IPv4 address can be reversed by trying all addresses.

## Existing risk
- The therapist routes (`/api/lead`, `/api/intake` and their `/email` reports, `/files/<token>/<id>`) are unchanged by this branch: they have no rate limits, no origin or content-type checks, no streamed body cap, and their photo links never expire.

## Retention and deletion
There is no automatic deletion: answers and photos stay in D1 until they are deleted by hand. Photo *links* stop working after 30 days, but the photo itself stays. Rate-limit rows go away after 2 days by themselves.

### Decision needed: how long to keep submissions
Nothing below runs by itself. Whichever is chosen, someone runs the SQL by hand (D1 console or query API), or a scheduled job is added later as a separate, reviewed change. Photos are deleted first because `mentor_intake_files` references `mentor_intakes`. Also delete the FormSubmit email copies in the inbox for the same period.

**A. 90 days after the submission.** Smallest footprint; enough time to build the page and send a sketch. Tradeoff: if a mentor comes back after 3 months, their answers are gone and they fill the questionnaire again.
```sql
DELETE FROM mentor_intake_files WHERE intake_id IN (SELECT id FROM mentor_intakes WHERE created_at < datetime('now', '-90 days'));
DELETE FROM mentor_intakes WHERE created_at < datetime('now', '-90 days');
```

**B. 12 months after the submission.** Covers a full admissions season and later edits to the page. Tradeoff: a year of personal data (name, phone, email, photo, free text about their work) sitting in D1 and in the inbox.
```sql
DELETE FROM mentor_intake_files WHERE intake_id IN (SELECT id FROM mentor_intakes WHERE created_at < datetime('now', '-12 months'));
DELETE FROM mentor_intakes WHERE created_at < datetime('now', '-12 months');
```

**C. Until the mentor asks.** Simplest to operate; matches today's privacy note ("אפשר לבקש לראות או למחוק ... בכל רגע"). Tradeoff: data grows without bound, and it relies on mentors knowing they can ask. Per-person deletion SQL is right below. (The privacy note would need a sentence added for A or B, saying how long answers are kept.)

Delete one mentor's data on request (run in the D1 console or the D1 query API; there is deliberately no deletion endpoint in the worker, since there is no admin login):
```sql
-- 1. find the submission(s)
SELECT id, created_at, full_name, email, phone FROM mentor_intakes WHERE email = 'name@example.com' OR phone LIKE '%1234567';
-- 2. delete the photo(s), then the answers (replace 42 with the id from step 1)
DELETE FROM mentor_intake_files WHERE intake_id = 42;
DELETE FROM mentor_intakes WHERE id = 42;
-- 3. check
SELECT (SELECT count(*) FROM mentor_intakes WHERE id = 42) AS intakes, (SELECT count(*) FROM mentor_intake_files WHERE intake_id = 42) AS photos;
```
Also delete the copy outside D1: the FormSubmit email in Yedidya's inbox (and check FormSubmit's own retention), and any WhatsApp messages.

### Decision needed: how the notification email is sent
Today (unchanged in this branch) the visitor's browser posts the answers to FormSubmit (`formsubmit.co/ajax/<LEAD_EMAIL>`), because FormSubmit refuses Cloudflare Worker IPs with 429. The privacy note in `start.html` describes exactly this: answers stored in Setting's database, a copy sent to Yedidya's email through FormSubmit, the photo only as a link. If the option chosen changes that, the note must change in the same commit.

**A. Keep FormSubmit, with its captcha on and a rotated address.** Replace the plain address in `LEAD_EMAIL` with a FormSubmit random alias (and rotate it if it gets spammed), and stop sending `_captcha: "false"` (it is sent today). Tradeoff: almost no code; but the alias is still public in the page source, anyone can post to it, a third party keeps a copy of every submission, and the captcha adds a step for the mentor in the AJAX flow (needs checking).
**B. Move the notification server-side, with an email provider key as a Worker secret.** The worker sends the email after saving to D1; the page stops calling FormSubmit; no address in the page. Tradeoff: needs an account with a provider whose API accepts Worker traffic, a secret to manage, a little code, and the provider still gets a copy. Delivery no longer depends on the visitor's browser staying open.
**C. No email at all; read submissions from D1 only.** Nothing leaves Cloudflare, no third party. Tradeoff: Yedidya has to check D1 (or a small admin view that doesn't exist yet and would need real auth) to see new submissions; nothing tells him one arrived; and if the D1 save fails the submission is lost (today the email is the fallback).

## What is stored where (matches the privacy note in start.html)
- Setting's D1 database: answers + photo (the photo link expires after 30 days; the photo stays until deleted); for up to 2 days, a salted hash of the IP with a request count. Yedidya's inbox via FormSubmit: answers + photo link.
- Visitor's browser: questionnaire draft in localStorage (`setting-mentor-intake-draft-v1`, removed after a successful send), masculine/feminine choice in localStorage (`setting-mentors-g`), UTM source in sessionStorage (`setting-utm`, this tab only).
- No cookies set by the pages, no social pixels. Fonts load from Google Fonts (Google sees the visitor's IP).

## Deploy (NOT done; needs Yedidya's OK)
1. Apply the new tables to D1 `setting-leads` (only the three `mentor_*` statements are new; the whole file is idempotent): run `db/schema.sql` through the D1 query API or `npx wrangler d1 execute setting-leads --remote --file db/schema.sql`.
2. Set the Worker secret `RATE_SALT` (a long random string): `npx wrangler secret put RATE_SALT`. Optionally set the var `MENTOR_PHOTO_TTL_DAYS` (default 30) once confirmed.
3. Merge `mentors-landing` into `main` and push. Workers Builds runs `node build.mjs` + `npx wrangler deploy`.
   (The worker queries `mentor_*` tables only on mentor routes, but do step 1 first so the first submission doesn't fail.)
4. Smoke test on the live URL: `/mentors`, `/mentors/start`, `/mentors/sample` load; `/`, `/start`, `/explore` unchanged; one test submission with a real email arrives and shows `email_sent = 1`; then delete that test row with the SQL above.

## Analytics hooks
No analytics exist on the current Setting pages, so this adds hooks only. **Nothing is sent anywhere by default.**
- Every page calls `track(name, props)`. Events: `page_view`, `section_view`, `faq_open`, every `data-track` click (CTAs, WhatsApp, sample), `gender_m/f`, `form_start`, `form_step`, `photo_added`, `form_submit` / `form_submit_failed`, `copy_answers`. Events hold no personal data.
- Do Not Track and Global Privacy Control turn it off.
- To turn it on, pick one: Cloudflare Web Analytics (add its beacon script with the site token), Plausible or Umami (their script is picked up automatically), or set `ANALYTICS_ENDPOINT` to our own route.
- Debug: add `?debug-track` to the URL to log events to the console.

## Notes
- The photo is kept in memory only: if the page is reloaded mid-questionnaire the text draft comes back but the photo has to be attached again (same as /start).
- The original `/start` page has a small CSS collision: progress bars use class `done`, and the success section's `.done` rule gives the active bar extra padding. Not touched there; avoided here with `.finish`.
- מערכת שי is not mentioned, per the decision in the main README.
