import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMobileDevice, authorizeMobileDevice, listMobileDevices, revokeMobileDevice, sendN8nNotice, tailnetAddress } from '../next/mobile-access.mjs';

test('mobile device tokens are stored as hashes and can be revoked individually', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-mobile-'));
  const previous = process.env.POSTGEN_NEXT_DIR; process.env.POSTGEN_NEXT_DIR = dir;
  try {
    const first = createMobileDevice('phone'), second = createMobileDevice('tablet');
    const stored = fs.readFileSync(path.join(dir, 'mobile-devices.json'), 'utf8');
    assert.ok(!stored.includes(first.token));
    assert.equal(authorizeMobileDevice(first.token), first.device.id);
    assert.equal(listMobileDevices().length, 2);
    revokeMobileDevice(first.device.id);
    assert.equal(authorizeMobileDevice(first.token), null);
    assert.equal(authorizeMobileDevice(second.token), second.device.id);
  } finally { if (previous === undefined) delete process.env.POSTGEN_NEXT_DIR; else process.env.POSTGEN_NEXT_DIR = previous; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('tailnet binding accepts only an assigned Tailscale IPv4 address', () => {
  const interfaces = { tailscale: [{ address: '100.101.2.3', internal: false }] };
  assert.equal(tailnetAddress('100.101.2.3', interfaces), '100.101.2.3');
  assert.throws(() => tailnetAddress('0.0.0.0', interfaces));
  assert.throws(() => tailnetAddress('100.101.2.4', interfaces));
  assert.throws(() => tailnetAddress('100.128.0.1', interfaces));
});

test('n8n receives only the notification envelope', async () => {
  const seen = [];
  const server = (await import('node:http')).createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; seen.push(JSON.parse(body)); res.writeHead(200); res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await sendN8nNotice({ event: 'failure', account: 'naver-account', slot: '2026-12-20T07:00:00Z', reason: 'failed', action: 'review', body: 'PRIVATE ARTICLE', source: 'PRIVATE SOURCE' }, `http://127.0.0.1:${server.address().port}/hook`);
    assert.deepEqual(Object.keys(seen[0]).sort(), ['account', 'action', 'event', 'reason', 'slot']);
    assert.ok(!JSON.stringify(seen[0]).includes('PRIVATE'));
  } finally { server.close(); }
});
