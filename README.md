# Setting – אתר הבית

Live: https://setting-site.yedidua1.workers.dev (Cloudflare Worker `setting-site`, account 9bedd28fad9d3aa1a51de14c64c3da60)

## Files
- `page.html` – the source of the page (no html/head wrapper; also used for the claude.ai preview).
- `images/` – images served by the Worker (`/images/...`).
- `build.mjs` – builds `index.html` and `worker/assets.js` from the above.
- `worker/worker.js` – the Worker: serves the site and handles `POST /api/lead`.
- `deploy.sh` – build + upload the Worker (with the D1 binding).
- `db/schema.sql` – the leads table.

## Deploying
- **Automatic:** Workers Builds (Cloudflare dashboard → Workers & Pages → setting-site → Settings → Builds) is connected to this repo. Every push to `main` runs build command `node build.mjs`, then deploy command `npx wrangler deploy` (config in `wrangler.jsonc`).
- **Manual (fallback):** `./deploy.sh` uploads straight through the Cloudflare API. A later push to `main` overwrites it, so commit and push manual changes too.

To update the site: edit `page.html` (or images), commit, push to `main`.

## Leads
Each form submission is:
1. Saved in D1 database `setting-leads` (id 0bfeed9a-fad5-4b71-9cd4-d4cd5f39a0f4), table `leads`.
2. Emailed to yedidua1@gmail.com via FormSubmit. The visitor's browser sends the email (FormSubmit rate-limits Cloudflare Workers' shared IPs with 429), then reports the result to `POST /api/lead/:id/email`, which sets `email_sent` / `email_error`. Address is `LEAD_EMAIL` in `page.html`.

`status` values: new / contacted / call_scheduled / won / lost. `notes` is free text.

Query from a session with Cloudflare API access:
```
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/9bedd28fad9d3aa1a51de14c64c3da60/d1/database/0bfeed9a-fad5-4b71-9cd4-d4cd5f39a0f4/query" \
  -H 'content-type: application/json' -d '{"sql":"SELECT * FROM leads WHERE status = '\''new'\'' ORDER BY created_at DESC"}'
```

## Onboarding questionnaire (/start)
`start.html` (full document, embedded by `build.mjs`). 3 steps, 12 questions, draft autosaved in localStorage.
Submit → `POST /api/intake` saves to D1 tables `intakes` + `intake_files` (images resized in the browser, stored as base64),
then the browser emails the answers via FormSubmit with image links `/files/<token>/<file id>` and reports to `POST /api/intake/:id/email`.
Read a submission: `SELECT * FROM intakes ORDER BY created_at DESC`; images: `SELECT id, kind, mime, data FROM intake_files WHERE intake_id = ?` (base64).

## Portfolio
Three works: עשירי (asiri-lxm4.netlify.app), פה שבת? (po-shabbat.netlify.app) and Setting itself. מערכת שי (shaipsy.com) is NOT shown until its official launch (Yedidya's decision 2026-11-09).

## Driving instructors service "הילוך" (/driving)
- `driving/index.html` – sales page for driving instructors (floating interactive phone demo, offer, X-vs-Y, accordion, pricing, FAQ + FAQPage JSON-LD). `WA_NUMBER` at the bottom script.
- `driving/start.html` – questionnaire (8 steps, autosaved in localStorage). Questions live in `SECTIONS`. Step "תמונות וקבצים" uploads photos (resized in the browser to ≤1600px) and PDFs.
- Flow (no WhatsApp): `POST /api/driving-brief` → row in `driving_briefs` (answers JSON, `ref` = source/CTA) and returns `{id, token}`; then one `POST /api/driving-brief/:id/file` per file (token required, type checked from bytes, ≤1.3MB, ≤12 files) → `driving_brief_files`. Email gets only a short "new brief #id" notice via FormSubmit.
- Read a brief (from a Claude session with the Cloudflare connector, D1 `setting-leads`):
  `SELECT id, created_at, full_name, phone, ref, answers FROM driving_briefs WHERE status='new' ORDER BY id DESC`
  `SELECT id, kind, mime, name, data FROM driving_brief_files WHERE brief_id = ?` (base64).
  Mark progress: `UPDATE driving_briefs SET status='in_progress' WHERE id = ?`.

## Avi Daniel – driving instructor page (/avi-daniel)
- `avi-daniel/index.html` – full document served as-is at `/avi-daniel` (noindex). Images are inline (data URIs). `avi-daniel/og.jpg` is served at `/avi-daniel/og.jpg`.
- WhatsApp number and message are in the bottom script (`wa`). The page collects no data.
- Added layer (`#fx-style` in head, `#fx-script` before `</body>`): tap feedback (15ms vibration + soft WebAudio pop), quiet generative ambient music after the first gesture with a floating toggle (choice in localStorage `avi-daniel-music`), gold shimmer/glow on the "קבע שיעור" CTAs, float on the strip, pulse on the header button. The "פחות תנועה" button and prefers-reduced-motion turn all of it off.
