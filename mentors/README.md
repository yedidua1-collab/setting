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
| `test/d1-sqlite.mjs` | | The D1 stand-in (node:sqlite), loads `db/schema.sql`. |
| `test/check.mjs` | | Playwright checks at 390px and 1280px against the preview server. |

Backend pieces outside this folder: `worker/worker.js` (`routeMentors`, `handleMentorIntake`), `build.mjs` (exports `MENTORS`, `MENTORS_START`, `MENTORS_SAMPLE`), `db/schema.sql` (tables `mentor_intakes`, `mentor_intake_files`).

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
1. `POST /api/mentor-intake` → `handleMentorIntake`: body limit 2.5MB (413 above it), honeypot `website` (fake `{ok:true}`, nothing stored), required: name, phone (9+ digits), email, `consent: true`.
   Only known fields are kept, each clipped (text up to 6000 chars, lists up to 12 items), stored as JSON in `mentor_intakes.answers`. UTM source (`utm_source/medium/campaign`, `ref`) goes into `source`. At most 1 photo (jpeg/png/webp, < 1.5MB base64) in `mentor_intake_files`.
2. The browser emails the answers through FormSubmit (Cloudflare IPs get 429 from FormSubmit), with a link to the photo at `/files/m/<token>/<id>`, then reports to `POST /api/mentor-intake/:id/email` (sets `email_sent` / `email_error`, first report wins, token required).
3. Sent = at least one of the two worked. Email only: the success screen asks for the photo on WhatsApp. Neither: error + "copy all answers".
No rate limiting: the existing therapist endpoints don't have any either. Worth adding before promoting the page (e.g. Cloudflare WAF rate-limit rule on `/api/*`).

Read submissions: `SELECT id, created_at, full_name, phone, email, answers, source, status, email_sent FROM mentor_intakes ORDER BY created_at DESC`.

## What is stored where (matches the privacy note in start.html)
- Setting's D1 database: answers + photo. Yedidya's inbox via FormSubmit: answers + photo link.
- Visitor's browser: questionnaire draft in localStorage (`setting-mentor-intake-draft-v1`, removed after a successful send), masculine/feminine choice in localStorage (`setting-mentors-g`), UTM source in sessionStorage (`setting-utm`, this tab only).
- No cookies set by the pages, no social pixels. Fonts load from Google Fonts (Google sees the visitor's IP).

## Deploy (NOT done; needs Yedidya's OK)
1. Apply the new tables to D1 `setting-leads` (only the two `mentor_*` statements are new; the whole file is idempotent): run `db/schema.sql` through the D1 query API or `npx wrangler d1 execute setting-leads --remote --file db/schema.sql`.
2. Merge `mentors-landing` into `main` and push. Workers Builds runs `node build.mjs` + `npx wrangler deploy`.
   (The worker queries `mentor_intakes` only on mentor routes, but do step 1 first so the first submission doesn't fail.)
3. Smoke test on the live URL: `/mentors`, `/mentors/start`, `/mentors/sample` load; `/`, `/start`, `/explore` unchanged; one test submission with a real email arrives and shows `email_sent = 1`; then delete that test row.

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
