import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { normalize, dashboard } from './usage.js';

const root = new URL('../', import.meta.url);
export const dataset = normalize(JSON.parse(await readFile(new URL('data/service-usage.json', root), 'utf8')));
const assets = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['public/style.css', 'text/css; charset=utf-8']]
]);
export function createApp() {
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); return json(405, { error: 'Method not allowed.' }); }
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/usage') {
        let result;
        try { result = dashboard(dataset, url.searchParams); } catch (error) { return json(400, { error: error.message }); }
        return json(200, result);
      }
      if (url.pathname === '/api/health') return json(200, { status: 'ok' });
      const asset = assets.get(url.pathname);
      if (!asset) return json(404, { error: 'Not found.' });
      const content = await readFile(new URL(asset[0], root));
      res.writeHead(200, { 'Content-Type': asset[1] });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (error) {
      console.error(error); json(500, { error: 'Unable to load dashboard data.' });
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 4317), host = process.env.HOST || '127.0.0.1';
  createApp().on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Try PORT=${port + 1} npm start.` : error.message);
    process.exitCode = 1;
  }).listen(port, host, () => console.log(`Morning Signal is ready at http://${host}:${port}`));
}
