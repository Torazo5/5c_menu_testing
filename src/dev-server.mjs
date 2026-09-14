// Local stand-in for the Vercel deploy: serves public/ plus the /v1/getMenu rewrite
// from vercel.json, which a plain static server can't do. No deps.
// Run: node src/dev-server.mjs [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const PORT = Number(process.argv[2]) || 8731;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let path = decodeURIComponent(url.pathname);
  const headers = {};

  // Mirrors vercel.json: /v1/getMenu{/}? with ?diningHall=<a-z> -> /v1/getMenu/<hall>.json
  if (/^\/v1\/getMenu\/?$/.test(path)) {
    const hall = url.searchParams.get('diningHall');
    if (!/^[a-z]+$/.test(hall ?? '')) return send(res, 404, 'unknown diningHall');
    path = `/v1/getMenu/${hall}.json`;
  }
  if (path.startsWith('/v1/')) {
    headers['Access-Control-Allow-Origin'] = '*';
    headers['Cache-Control'] = 'public, max-age=0, must-revalidate';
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
