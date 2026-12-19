// The automatic runner reads only snapshots explicitly placed in this queue.
// It never walks a Vault directory or reopens the source path at slot time.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir } from '../skill/postgen/scripts/profile.mjs';

const HOUR = 3_600_000;
const KST = 9 * HOUR;
const queueFile = () => path.join(process.env.POSTGEN_NEXT_DIR || path.join(dataDir(), 'next'), 'auto-publish-queue.json');
export const defaultSlots = ['07:00', '15:00'];
export function loadAutoQueue() {
  if (!fs.existsSync(queueFile())) return { version: 1, entries: [], events: [] };
  const value = JSON.parse(fs.readFileSync(queueFile(), 'utf8'));
  if (value?.version !== 1 || !Array.isArray(value.entries) || !Array.isArray(value.events)) throw new Error('Invalid automatic publication queue');
  return value;
}
function saveAutoQueue(value) {
  const file = queueFile(), dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.auto-publish-${crypto.randomUUID()}.tmp`);
  try { fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, file); }
  finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}
export function enqueueSource({ source, audience, projectName = null }) {
  if (!source || !['text', 'file'].includes(source.type) || typeof source.text !== 'string' || !source.text.trim() || typeof audience !== 'string' || !audience.trim() || audience.length > 500) throw new Error('Queue one selected text or file snapshot and an audience');
  const queue = loadAutoQueue();
  if (queue.entries.filter(item => item.status === 'waiting').length >= 100) throw new Error('Automatic publication queue is full');
  const entry = { id: crypto.randomUUID(), status: 'waiting', source: structuredClone(source), audience: audience.trim(), projectName: projectName?.trim() || null, enqueuedAt: new Date().toISOString() };
  queue.entries.push(entry); saveAutoQueue(queue);
  return { id: entry.id, status: entry.status, source: { type: source.type, ref: source.ref }, enqueuedAt: entry.enqueuedAt };
}
export function removeQueuedSource(id) {
  const queue = loadAutoQueue(), entry = queue.entries.find(item => item.id === id && item.status === 'waiting');
  if (!entry) throw new Error('Waiting source not found');
  entry.status = 'removed'; entry.removedAt = new Date().toISOString(); saveAutoQueue(queue);
}
export function queueView() {
  return loadAutoQueue().entries.map(({ id, status, source, audience, enqueuedAt, jobIds, reason }) => ({ id, status, source: { type: source.type, ref: source.ref }, audience, enqueuedAt, jobIds, reason }));
}
export function kstMinute(date) {
  return new Date(date.getTime() + KST).toISOString().slice(0, 16);
}
export function nextSlotAt(date, slots) {
  const local = new Date(date.getTime() + KST);
  const day = local.toISOString().slice(0, 10);
  const times = [...slots].sort();
  for (const time of times) {
    const at = Date.parse(`${day}T${time}:00+09:00`);
    if (at > date.getTime()) return new Date(at).toISOString();
  }
  const tomorrow = new Date(Date.parse(`${day}T00:00:00+09:00`) + 24 * HOUR);
  return new Date(tomorrow.getTime() + (Number(times[0].slice(0, 2)) * 60 + Number(times[0].slice(3))) * 60_000).toISOString();
}
export function dueDryRunAccounts(now, settings, registry) {
  const minute = kstMinute(now).slice(11);
  return registry.accounts.filter(account => account.channel === 'naver' && settings.channels?.naver !== false && settings.autoPublish.accounts?.[account.id]?.enabled === true && (settings.autoPublish.accounts[account.id].slots || defaultSlots).includes(minute));
}
// claim is written before any model call. A restart after a partial run skips that slot.
export function claimDryRunSlot(now, accountIds) {
  const queue = loadAutoQueue(), key = kstMinute(now);
  const pending = accountIds.filter(id => !queue.events.some(event => event.slot === key && event.accountId === id));
  if (!pending.length) return null;
  const entry = queue.entries.find(item => item.status === 'waiting');
  for (const accountId of pending) queue.events.push({ slot: key, accountId, status: entry ? 'claimed' : 'empty', at: now.toISOString(), entryId: entry?.id || null });
  if (entry) { entry.status = 'claimed'; entry.claimedAt = now.toISOString(); }
  saveAutoQueue(queue);
  return entry ? { entry, accountIds: pending } : { entry: null, accountIds: pending };
}
export function finishDryRunSlot(entryId, { jobIds = [], reason = null } = {}) {
  const queue = loadAutoQueue(), entry = queue.entries.find(item => item.id === entryId && item.status === 'claimed');
  if (!entry) throw new Error('Claimed queue entry not found');
  entry.status = reason ? 'blocked' : 'drafted'; entry.jobIds = jobIds; entry.reason = reason;
  for (const event of queue.events.filter(item => item.entryId === entryId && item.status === 'claimed')) { event.status = entry.status; event.reason = reason; }
  saveAutoQueue(queue);
}

// Live publication is gated separately from the account switches. Existing installations
// stay in dry-run mode until the first live account and trial scope are approved.
export function liveAutoPublishEnabled(settings) {
  return settings.autoPublish?.dryRun === false && settings.autoPublish?.liveApproval?.enabled === true;
}

export function dueHeldJobs(state, settings, now = new Date()) {
  if (!liveAutoPublishEnabled(settings)) return [];
  return state.jobs.filter(job => ['approved', 'awaiting_registration', 'preparing'].includes(job.status) && job.autoPublish?.source === 'auto-publish' && !job.autoPublish.dryRun && !job.autoPublish.blocked &&
    settings.autoPublish.accounts?.[job.accountId]?.enabled === true &&
    settings.autoPublish.liveApproval.accountId === job.accountId &&
    Number.isFinite(Date.parse(job.autoPublish.holdUntil)) && Date.parse(job.autoPublish.holdUntil) <= now.getTime() &&
    Date.parse(job.autoPublish.slotAt) > now.getTime() + 10 * 60_000);
}

export function holdAutoJob(state, id, note = '', now = new Date()) {
  const next = structuredClone(state), job = next.jobs.find(item => item.id === id);
  if (job?.status !== 'approved' || job.autoPublish?.source !== 'auto-publish' || job.autoPublish.dryRun || Date.parse(job.autoPublish.holdUntil) <= now.getTime()) throw new Error('Automatic publication hold window has closed');
  job.status = 'draft'; job.approval = null;
  job.autoPublish = { ...job.autoPublish, heldAt: now.toISOString(), blocked: { reason: 'held', note: String(note).slice(0, 2000) } };
  return next;
}

export function recordAutoFailure(state, id, reason, now = new Date()) {
  const next = structuredClone(state), job = next.jobs.find(item => item.id === id);
  if (!job?.autoPublish || job.autoPublish.source !== 'auto-publish') throw new Error('Not an automatic publication job');
  job.autoPublish = { ...job.autoPublish, failedAt: now.toISOString(), blocked: { reason: String(reason).slice(0, 300) } };
  if (!job.submission?.startedAt && ['approved', 'awaiting_registration', 'preparing', 'review_required', 'ready_to_register'].includes(job.status)) {
    job.status = 'draft'; job.approval = null; job.schedule = null; job.editor = null;
  }
  return next;
}
