import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authorizeMobileDevice, tailnetAddress } from './mobile-access.mjs';

const webRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const files = { '/mobile': ['mobile.html', 'text/html; charset=utf-8'], '/mobile.js': ['mobile.js', 'text/javascript; charset=utf-8'], '/mobile.css': ['mobile.css', 'text/css; charset=utf-8'] };
function reply(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(JSON.stringify(value));
}
async function readInput(req) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 8192) throw new Error('Request too large'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function startMobileServer({ list, hold, cancel, stop, feedback }, options = {}) {
  const address = tailnetAddress(options.address || process.env.POSTGEN_TAILNET_IP);
  const port = Number(options.port || process.env.POSTGEN_MOBILE_PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid mobile port');
  const origin = `http://${address}:${port}`;
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.host !== `${address}:${port}`) return reply(res, 403, { error: 'Invalid host' });
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && files[url.pathname]) {
        const [name, type] = files[url.pathname];
        res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'", 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
        return res.end(fs.readFileSync(path.join(webRoot, name)));
      }
      const deviceId = authorizeMobileDevice(req.headers['x-postgen-mobile-token']);
      if (!deviceId) return reply(res, 403, { error: 'Unauthorized' });
      if (req.method === 'GET' && url.pathname === '/mobile/api/jobs') return reply(res, 200, { jobs: list() });
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return reply(res, 404, { error: 'Not found' });
      const input = await readInput(req);
      const handlers = { '/mobile/api/hold': hold, '/mobile/api/cancel': cancel, '/mobile/api/stop': stop, '/mobile/api/feedback': feedback };
      const handler = handlers[url.pathname];
      if (!handler) return reply(res, 404, { error: 'Not found' });
      const result = await handler(input, deviceId);
      return reply(res, 200, { result });
    } catch (error) { return reply(res, 400, { error: String(error.message || error).slice(0, 300) }); }
  });
  server.listen(port, address);
  return server;
}
