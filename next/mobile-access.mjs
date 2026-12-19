import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { dataDir } from '../skill/postgen/scripts/profile.mjs';

const file = () => path.join(process.env.POSTGEN_NEXT_DIR || path.join(dataDir(), 'next'), 'mobile-devices.json');
const digest = token => crypto.createHash('sha256').update(token).digest('hex');
function read() {
  if (!fs.existsSync(file())) return { version: 1, devices: [] };
  const value = JSON.parse(fs.readFileSync(file(), 'utf8'));
  if (value?.version !== 1 || !Array.isArray(value.devices)) throw new Error('Invalid mobile devices');
  return value;
}
function write(value) {
  const target = file(); fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const temp = path.join(path.dirname(target), `.mobile-${crypto.randomUUID()}.tmp`);
  try { fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, target); }
  finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}
export function listMobileDevices() { return read().devices.map(({ id, name, createdAt, revokedAt }) => ({ id, name, createdAt, revokedAt })); }
export function createMobileDevice(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('Device name is required (80 characters maximum)');
  const token = crypto.randomBytes(32).toString('base64url');
  const data = read(), device = { id: crypto.randomUUID(), name: name.trim(), tokenHash: digest(token), createdAt: new Date().toISOString(), revokedAt: null };
  data.devices.push(device); write(data);
  return { device: { id: device.id, name: device.name, createdAt: device.createdAt }, token };
}
export function revokeMobileDevice(id) {
  const data = read(), device = data.devices.find(item => item.id === id && !item.revokedAt);
  if (!device) throw new Error('Active device not found');
  device.revokedAt = new Date().toISOString(); write(data);
  return { id: device.id, revokedAt: device.revokedAt };
}
export function authorizeMobileDevice(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hash = Buffer.from(digest(token), 'hex');
  return read().devices.find(item => !item.revokedAt && crypto.timingSafeEqual(Buffer.from(item.tokenHash, 'hex'), hash))?.id || null;
}
export function tailnetAddress(value, interfaces = os.networkInterfaces()) {
  if (typeof value !== 'string' || !/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(?:\d{1,3})\.(?:\d{1,3})$/.test(value) || value.split('.').some(part => Number(part) > 255)) throw new Error('POSTGEN_TAILNET_IP must be a Tailscale IPv4 address');
  if (!Object.entries(interfaces).some(([name, addresses]) => /tailscale/i.test(name) && addresses.some(item => item?.address === value && !item.internal))) throw new Error('POSTGEN_TAILNET_IP is not assigned to a Tailscale interface');
  return value;
}

// Send a fixed, small envelope. Job text, source, title and notes never enter the payload.
export async function sendN8nNotice({ event, account, slot, reason, action }, endpoint = process.env.POSTGEN_N8N_WEBHOOK_URL) {
  if (!endpoint) return false;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('n8n webhook must use HTTPS or local HTTP');
  if (!['failure', 'hold-deadline', 'feedback-request'].includes(event)) throw new Error('Invalid notification event');
  const body = { event, account: String(account || '').slice(0, 80), slot: String(slot || '').slice(0, 40), reason: String(reason || '').slice(0, 80), action: String(action || '').slice(0, 80) };
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`n8n notification failed: HTTP ${response.status}`);
  return true;
}
