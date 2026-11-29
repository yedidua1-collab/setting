# Setting for mentors (/mentors)

A separate landing page plus characterization questionnaire for a new service: landing pages and sites for master's-degree-in-psychology mentors (מלווים לתואר שני).
Hero line (from Yedidya's brief): "את התיאור העצמי של המועמד שלך אתה עוזר לכתוב. אבל מה עם שלך?"

**Status: draft on branch `mentors-landing`. Not wired into the Worker, not deployed.** Nothing in the existing files was changed.

## Files
| File | Route (planned) | What |
|---|---|---|
| `index.html` | `/mentors` | Landing page (full document). Masculine/feminine address toggle for the hero copy. |
| `start.html` | `/mentors/start` | שאלון אפיון: 4 steps, 24 questions, draft autosaved in localStorage, privacy note + consent. |
| `sample.html` | `/mentors/sample` | Fictional sample mentor page (נועה כרמי), labelled "דוגמה להמחשה" at the top and the bottom. noindex. |
| `schema.sql` | | Proposed D1 tables `mentor_intakes` and `mentor_intake_files` (not applied). |
| `preview-server.mjs` | | Local preview with the planned routes; fakes `/api/mentor-intake`. |
| `test/check.mjs` | | Playwright checks at 390px and 1280px. |

## Preview locally
```bash
node mentors/preview-server.mjs
```
Open http://localhost:8788/mentors. Note: submitting the questionnaire in a real browser sends a real FormSubmit email to the address in `LEAD_EMAIL`. The tests intercept that, but a manual click does not.

```bash
node mentors/test/check.mjs            # or: node mentors/test/check.mjs <dir> to also save screenshots
```

## Form handling (same pattern as /start)
1. `POST /api/mentor-intake` saves the answers (and the resized photo) and returns `{ok, id, token, files}`.
2. The browser emails the answers through FormSubmit (Cloudflare IPs get 429 from FormSubmit), then reports the result to `POST /api/mentor-intake/:id/email`.
3. The submission counts as sent if **either** step worked. If both fail, the answers stay in the draft, with a "copy all answers" + WhatsApp fallback.
Until the Worker route exists, step 1 returns 404 and only the email is sent (the photo then has to be sent over WhatsApp, and the success screen says so).

Honeypot field `website`. UTM parameters (`utm_source`, `utm_medium`, `utm_campaign`, `ref`) from the landing page are kept in sessionStorage and attached to the submission as "מקור הגעה".

## To go live (needs Yedidya's OK)
1. `build.mjs`: read the three files and export them as `MENTORS`, `MENTORS_START`, `MENTORS_SAMPLE`.
2. `worker/worker.js`: route `/mentors`, `/mentors/start` (noindex), `/mentors/sample` (noindex); add `handleMentorIntake` (copy `handleIntake`, store `answers` as JSON, max 1 photo) and the `/email` report route; serve `/files/m/<token>/<id>` for the photo.
3. Apply `schema.sql` to D1 `setting-leads`.
4. Merge to `main` (Workers Builds deploys automatically).

## Analytics hooks
No analytics exist on the current Setting pages, so this adds hooks only. **Nothing is sent anywhere by default.**
- Every page calls `track(name, props)`. Events: `page_view`, `section_view`, `faq_open`, every `data-track` click (CTAs, WhatsApp, sample), `gender_m/f`, `form_start`, `form_step`, `photo_added`, `form_submit` / `form_submit_failed`, `copy_answers`.
- No cookies and no personal data in events. Do Not Track and Global Privacy Control turn it off.
- To turn it on, pick one: Cloudflare Web Analytics (cookieless; add its beacon script with the site token), Plausible or Umami (their script is picked up automatically), or set `ANALYTICS_ENDPOINT` to our own Worker route.
- Debug: add `?debug-track` to the URL to log events to the console.
- No Facebook/TikTok pixel on purpose.

## Notes
- The original `/start` page has a small CSS collision: progress bars use class `done`, and the success section's `.done` rule gives the active bar extra padding (taller bar). Not touched there; avoided here with `.finish`.
- מערכת שי is not mentioned, per the decision in the main README.
