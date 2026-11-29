// Local preview of the whole site with the REAL worker (worker/worker.js) and an in-memory SQLite stand-in for D1.
// Run: node build.mjs && node mentors/preview-server.mjs  →  http://localhost:8788/mentors
// Nothing here talks to Cloudflare. The page itself still sends the email copy to FormSubmit from the browser,
// so a manual submit in a real browser WOULD send a real email; mentors/test/check.mjs intercepts it.
// Dev-only endpoint (not part of the worker): GET /__dev/mentor-intakes lists what was stored.
import http from "node:http";
import { makeD1 } from "./test/d1-sqlite.mjs";
const worker = (await import("../worker/worker.js")).default;
const env = makeD1();
// Optional, for trying /mentors/admin locally: ADMIN_TOKEN=<24+ chars> node mentors/preview-server.mjs (kept in this process only).
if (process.env.ADMIN_TOKEN) env.ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const port = Number(process.env.PORT || 8788);

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname === "/__dev/mentor-intakes") {
      const rows = env.sqlite.prepare("SELECT i.*, (SELECT count(*) FROM mentor_intake_files f WHERE f.intake_id = i.id) AS photos FROM mentor_intakes i ORDER BY id").all();
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify(rows.map(r => ({ ...r, answers: JSON.parse(r.answers), source: r.source && JSON.parse(r.source) })), null, 2));
    }
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
    const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body }), env, {});
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.writeHead(500); res.end(String(e)); }
}).listen(port, () => console.log(`preview (real worker, in-memory DB): http://localhost:${port}/mentors`));
