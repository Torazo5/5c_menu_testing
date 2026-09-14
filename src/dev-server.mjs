// Local stand-in for the Vercel deploy: serves public/ and applies vercel.json's rewrites
// and headers, which a plain static server can't do (and `vercel dev` doesn't either --
// it ignores query-based `has`). Reads vercel.json itself so the two can't drift.
// Supports the subset this project uses: literal rewrite sources, `has` on query
// (regex string or {inc}), and regex-style header sources. No deps.
// Run: node src/dev-server.mjs [port]
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const CONFIG = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const PORT = Number(process.argv[2]) || 8731;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

// Returns captured params when every `has` condition holds, else null.
function matchHas(has = [], query) {
  const params = {};
  for (const h of has) {
    if (h.type !== 'query') return null;
    const v = query.get(h.key);
    if (v == null) return null;
    if (h.value == null) continue;
    if (typeof h.value === 'object') {
      if (h.value.inc && !h.value.inc.includes(v)) return null;
      if (h.value.eq != null && h.value.eq !== v) return null;
      continue;
    }
    const m = new RegExp(`^(?:${h.value})$`).exec(v);
    if (!m) return null;
    Object.assign(params, m.groups);
  }
  return params;
}

function rewrite(path, query) {
  for (const r of CONFIG.rewrites ?? []) {
    if (r.source !== path) continue;
    const params = matchHas(r.has, query);
    if (params) return r.destination.replace(/:(\w+)/g, (_, k) => params[k] ?? '');
  }
  return null;
}

function headersFor(path) {
  const out = {};
  for (const rule of CONFIG.headers ?? []) {
    if (new RegExp(`^${rule.source}$`).test(path)) for (const { key, value } of rule.headers) out[key] = value;
  }
  return out;
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const requested = decodeURIComponent(url.pathname);
  // Headers match the request path, as on Vercel, before any rewrite.
  const headers = headersFor(requested);
  let path = requested;

  // Filesystem wins over rewrites on Vercel; getMenu has no file, so it falls through.
  if (!/\.[a-z0-9]+$/i.test(path)) {
    const dest = rewrite(path, url.searchParams);
    if (dest) path = dest;
  }
  if (path.endsWith('/')) path += 'index.html';

  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT)) return send(res, 403, 'forbidden');
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', ...headers });
    res.end(body);
  } catch {
    send(res, 404, 'not found');
  }
})
  .on('error', (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    console.error(`Port ${PORT} is already in use -- another dev server is probably running.\n` +
      `Use that one, stop it (lsof -ti :${PORT} | xargs kill), or pick a port: node src/dev-server.mjs ${PORT + 1}`);
    process.exit(1);
  })
  .listen(PORT, () => console.log(`http://localhost:${PORT}`));

function send(res, code, msg) {
  res.writeHead(code, { 'Content-Type': 'text/plain' });
  res.end(msg);
}
