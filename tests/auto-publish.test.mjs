import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enqueueSource, loadAutoQueue, queueView, removeQueuedSource, claimDryRunSlot, finishDryRunSlot, nextSlotAt, dueDryRunAccounts, liveAutoPublishEnabled, dueHeldJobs, holdAutoJob, recordAutoFailure } from '../next/auto-publish.mjs';
import { defaultSettings, validateSettings } from '../next/settings.mjs';

test('automatic publication defaults off and validates model transfer scope', () => {
  const settings = defaultSettings();
  assert.equal(settings.autoPublish.dryRun, true);
  assert.deepEqual(settings.autoPublish.accounts, {});
  assert.equal(settings.autoPublish.modelTransfer, null);
  assert.throws(() => validateSettings({ ...settings, autoPublish: { ...settings.autoPublish, modelTransfer: { service: 'claude', scope: 'all-vault-files', approvedAt: new Date().toISOString() } } }));
  assert.throws(() => validateSettings({ ...settings, autoPublish: { ...settings.autoPublish, accounts: { a: { enabled: true, slots: ['07:00', '07:00'] } } } }));
});

test('the queue stores a snapshot and claims each slot once', () => {
  const previous = process.env.POSTGEN_NEXT_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-auto-'));
  process.env.POSTGEN_NEXT_DIR = dir;
  try {
    const source = { id: 'source', type: 'file', ref: 'selected-note.md', text: 'original snapshot', capturedAt: new Date().toISOString() };
    const entry = enqueueSource({ source, audience: 'readers' });
    source.text = 'changed after queueing';
    assert.equal(loadAutoQueue().entries[0].source.text, 'original snapshot');
    assert.equal(queueView()[0].source.text, undefined);
    const at = new Date('2026-12-16T06:00:00Z');
    assert.equal(claimDryRunSlot(at, ['a']).entry.id, entry.id);
    assert.equal(claimDryRunSlot(at, ['a']), null);
    finishDryRunSlot(entry.id, { jobIds: ['job'] });
    assert.equal(queueView()[0].status, 'drafted');
    assert.throws(() => removeQueuedSource(entry.id));
  } finally {
    if (previous === undefined) delete process.env.POSTGEN_NEXT_DIR; else process.env.POSTGEN_NEXT_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Korean slots advance to the next configured time without catch-up', () => {
  const settings = defaultSettings();
  settings.autoPublish.accounts.a = { enabled: true, slots: ['07:00', '15:00'] };
  const registry = { accounts: [{ id: 'a', channel: 'naver' }, { id: 'b', channel: 'naver' }] };
  const at = new Date('2026-12-16T06:00:00Z');
  assert.deepEqual(dueDryRunAccounts(at, settings, registry).map(item => item.id), ['a']);
  assert.equal(nextSlotAt(at, settings.autoPublish.accounts.a.slots), '2026-12-16T22:00:00.000Z');
  assert.deepEqual(dueDryRunAccounts(new Date('2026-12-16T06:01:00Z'), settings, registry), []);
});

test('live reservation stays off until both switches and one account approval are present', () => {
  const settings = defaultSettings();
  const now = new Date('2026-12-16T05:00:00.000Z');
  const job = { id: 'j', accountId: 'a', status: 'approved', approval: { source: 'auto-publish' }, autoPublish: { source: 'auto-publish', dryRun: false, slotAt: '2026-12-16T06:00:00.000Z', holdUntil: '2026-12-16T05:00:00.000Z' } };
  const state = { jobs: [job] };
  settings.autoPublish.accounts.a = { enabled: true, slots: ['15:00'] };
  assert.equal(liveAutoPublishEnabled(settings), false);
  assert.deepEqual(dueHeldJobs(state, settings, now), []);
  settings.autoPublish.dryRun = false;
  settings.autoPublish.liveApproval = { enabled: true, accountId: 'a', approvedAt: now.toISOString() };
  assert.deepEqual(dueHeldJobs(state, settings, now).map(item => item.id), ['j']);
  assert.deepEqual(dueHeldJobs(state, settings, new Date('2026-12-16T05:51:00.000Z')), []);
  settings.autoPublish.accounts.a.enabled = false;
  assert.deepEqual(dueHeldJobs(state, settings, now), []);
});

test('hold returns only an automatic approved job to draft before deadline', () => {
  const state = { jobs: [{ id: 'j', status: 'approved', approval: { source: 'auto-publish' }, autoPublish: { source: 'auto-publish', dryRun: false, holdUntil: '2026-12-16T05:00:00.000Z' } }] };
  const before = new Date('2026-12-16T04:59:00.000Z');
  const held = holdAutoJob(state, 'j', 'check wording', before);
  assert.equal(held.jobs[0].status, 'draft');
  assert.equal(held.jobs[0].autoPublish.blocked.reason, 'held');
  assert.equal(state.jobs[0].status, 'approved');
  assert.throws(() => holdAutoJob(state, 'j', '', new Date('2026-12-16T05:00:00.000Z')));
  const failed = recordAutoFailure(state, 'j', 'login expired');
  assert.equal(failed.jobs[0].autoPublish.blocked.reason, 'login expired');
  assert.equal(failed.jobs[0].status, 'draft');
  const uncertain = { jobs: [{ ...state.jobs[0], status: 'unknown', submission: { startedAt: before.toISOString() } }] };
  assert.equal(recordAutoFailure(uncertain, 'j', 'uncertain').jobs[0].status, 'unknown');
});
