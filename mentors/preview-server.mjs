// Local preview of the /mentors pages, with the same routes the Worker would use.
// Run: node mentors/preview-server.mjs  →  http://localhost:8788/mentors
// /api/mentor-intake is answered with a fake "ok" here so the questionnaire flow can be tried end to end;
// the email step (FormSubmit) is NOT stubbed: in a real browser it would really send. Tests block it.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pages = { "/mentors": "mentors/index.html", "/mentors/start": "mentors/start.html", "/mentors/sample": "mentors/sample.html" };
const types = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const port = Number(process.env.PORT || 8788);
http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/\/$/, "") || "/";
  if (p === "/") { res.writeHead(302, { location: "/mentors" }); return res.end(); }
  if (pages[p]) { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(fs.readFileSync(path.join(root, pages[p]))); }
  if (p.startsWith("/images/") && fs.existsSync(path.join(root, p))) {
    res.writeHead(200, { "content-type": types[p.split(".").pop()] || "application/octet-stream" }); return res.end(fs.readFileSync(path.join(root, p)));
  }
  if (p === "/api/mentor-intake" && req.method === "POST") { req.resume(); res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, id: 1, token: "0".repeat(32), files: [] })); }
  if (/^\/api\/mentor-intake\/\d+\/email$/.test(p)) { req.resume(); res.writeHead(200, { "content-type": "application/json" }); return res.end('{"ok":true}'); }
  res.writeHead(404); res.end("Not found");
}).listen(port, () => console.log(`preview: http://localhost:${port}/mentors`));
