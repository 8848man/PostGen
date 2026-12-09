import test from 'node:test';
import assert from 'node:assert/strict';
import { planAutoSchedule } from '../next/auto-schedule.mjs';

const SEOUL_OFFSET_MS = 9 * 60 * 60_000;
const now = new Date('2026-11-28T23:00:00.000Z'); // 08:00 on November 29 in Seoul
const account = { id: 'naver-1', channel: 'naver' };
const registry = { accounts: [account, { id: 'tistory-1', channel: 'tistory' }, { id: 'x-1', channel: 'x' }] };
const settings = { revision: 1, publishTimes: { naver: '14:20', tistory: '14:20' }, autoSchedule: { enabled: true, accounts: {} } };
const draft = (id, accountId = account.id, campaignId = id) => ({ id, accountId, campaignId, status: 'draft' });
const state = jobs => ({ revision: 1, jobs });
const plan = jobs => planAutoSchedule(state(jobs), registry, settings, jobs.map(job => job.id), now);
const seoul = iso => new Date(new Date(iso).getTime() + SEOUL_OFFSET_MS);
const seoulDate = iso => seoul(iso).toISOString().slice(0, 10);
const seoulTime = iso => { const date = seoul(iso); return `${date.getUTCHours()}:${String(date.getUTCMinutes()).padStart(2, '0')}`; };

test('backlog boundaries select one, two, or three slots and respect the channel cap', () => {
  for (const [count, expected] of [[3, 1], [4, 2], [9, 2], [10, 3]]) {
    const result = plan(Array.from({ length: count }, (_, index) => draft(`j${index}`)));
    assert.equal(result.assignments[0].slotsPerDay, expected);
    assert.equal(result.assignments.length, count);
    const firstDay = seoulDate(result.assignments[0].at);
    assert.equal(result.assignments.filter(entry => seoulDate(entry.at) === firstDay).length, expected);
  }
});

test('existing reservations stay fixed and block close slots', () => {
  const occupied = { ...draft('existing'), status: 'registered', schedule: { at: '2026-11-29T05:20:00.000Z' } };
  const jobs = [occupied, draft('new-1'), draft('new-2'), draft('new-3')];
  const result = planAutoSchedule(state(jobs), registry, settings, jobs.slice(1).map(job => job.id), now);
  assert.equal(seoulTime(result.assignments[0].at), '9:00');
  assert.equal(occupied.schedule.at, '2026-11-29T05:20:00.000Z');
});

test('unknown reservations continue to occupy their planned slot', () => {
  const occupied = { ...draft('uncertain'), status: 'unknown', schedule: { at: '2026-11-29T05:20:00.000Z' } };
  const result = planAutoSchedule(state([occupied, draft('new')]), registry, settings, ['new'], now);
  assert.notEqual(result.assignments[0].at, occupied.schedule.at);
  assert.notEqual(seoulDate(result.assignments[0].at), seoulDate(now));
  assert.equal(result.assignments[0].backlog, 2);
});

test('same campaign channels separate slots and Tistory requires a verified first reservation', () => {
  const jobs = [draft('n', 'naver-1', 'campaign'), draft('t', 'tistory-1', 'campaign')];
  let result = plan(jobs);
  assert.equal(result.assignments.length, 1);
  assert.match(result.warnings[0].reason, /첫 예약/);
  const verified = { ...draft('old', 'tistory-1'), status: 'registered', registration: { verified: true }, schedule: { at: '2026-12-01T05:20:00.000Z' } };
  result = planAutoSchedule(state([...jobs, verified]), registry, settings, jobs.map(job => job.id), now);
  assert.equal(result.assignments.length, 2);
  assert.notEqual(result.assignments[0].at, result.assignments[1].at);
  const later = planAutoSchedule(state([...jobs, verified]), registry, settings, jobs.map(job => job.id), new Date('2026-11-29T01:00:00.000Z'));
  assert.equal(seoulDate(later.assignments[0].at), seoulDate(later.assignments[1].at));
  assert.equal(seoulTime(later.assignments[1].at), '20:00');
});

test('manual overrides occupy a slot while social jobs remain excluded', () => {
  const jobs = [draft('manual'), draft('auto'), draft('social', 'x-1')];
  const result = planAutoSchedule(state(jobs), registry, settings, jobs.map(job => job.id), now, { manual: '2026-11-29T05:20:00.000Z' });
  assert.equal(result.assignments.find(entry => entry.jobId === 'manual'), undefined);
  assert.equal(seoulTime(result.assignments.find(entry => entry.jobId === 'auto').at), '14:20');
  assert.notEqual(seoulDate(result.assignments.find(entry => entry.jobId === 'auto').at), seoulDate(now));
  assert.match(result.warnings[0].reason, /예약 지원 채널/);
});

test('thirty-day limit leaves excess jobs for manual choice', () => {
  const jobs = Array.from({ length: 100 }, (_, index) => draft(`many-${index}`));
  const result = plan(jobs);
  assert.ok(result.assignments.length < jobs.length);
  assert.match(result.warnings.at(-1).reason, /30일/);
  assert.ok(result.assignments.every(entry => { const date = seoul(entry.at); return date.getUTCHours() >= 7 && date.getUTCHours() < 23 && date.getUTCMinutes() % 10 === 0; }));
});

test('automatic slots use the Seoul calendar across a UTC date boundary', () => {
  const at = new Date('2026-12-08T16:00:00.000Z'); // 01:00 on December 9 in Seoul
  const result = planAutoSchedule(state([draft('seoul')]), registry, settings, ['seoul'], at);
  assert.equal(result.assignments[0].at, '2026-12-09T05:20:00.000Z');
});
