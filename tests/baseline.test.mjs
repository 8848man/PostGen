import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, createJob, setDraft, reviewDraft, recordModelUsage } from '../next/core.mjs';
import { baselineCsv, parseCsv } from '../skill/postgen/scripts/baseline.mjs';

test('draft and review histories retain numeric summaries without copied text', () => {
  let state = createJob(emptyState(), { accountId: 'account', audience: '독자', goal: '안내', sources: [{ id: 's', type: 'text', ref: 'user', text: '원문' }] });
  const id = state.jobs[0].id;
  state = setDraft(state, id, { title: '첫 제목', body: '첫 문단', claims: [], images: [], headings: [] }, [], { origin: 'generate' });
  state = reviewDraft(state, id, 'improvement_requested', '민감할 수 있는 검토 의견');
  state = setDraft(state, id, { title: '둘째 제목', body: '새 문단\n\n다음 문단', claims: [{ text: '주장', sourceIds: ['s'] }], images: [], headings: [] }, [], { origin: 'edit' });
  const job = state.jobs[0];
  assert.equal(job.draftHistory.length, 2);
  assert.deepEqual(job.draftHistory.map(item => item.origin), ['generate', 'edit']);
  assert.equal(job.draftHistory[1].titleChanged, true);
  assert.equal(job.draftHistory[1].paragraphCount, 2);
  assert.equal(job.draftHistory[1].claimCount, 1);
  assert.equal(job.review, null);
  assert.equal(job.reviewHistory[0].decision, 'improvement_requested');
  assert.equal(JSON.stringify({ draftHistory: job.draftHistory, reviewHistory: job.reviewHistory }).includes('문단'), false);
  assert.equal(JSON.stringify(job.reviewHistory).includes('검토 의견'), false);
});

test('baseline CSV filters creation dates, joins manual numbers, and leaves state untouched', () => {
  let state = createJob(emptyState(), { accountId: 'account', audience: '독자', goal: '안내', sources: [{ id: 's', type: 'text', ref: 'user', text: '원문' }] });
  state.jobs[0].createdAt = '2026-12-15T01:00:00.000Z';
  const id = state.jobs[0].id;
  state = setDraft(state, id, { title: '제목', body: '본문', claims: [], images: [], headings: [] }, [], { origin: 'generate' });
  state = recordModelUsage(state, id, 'plan-and-draft', { known: false }, { durationMs: 123.6 });
  const original = JSON.stringify(state);
  const manual = parseCsv(`jobId,humanMinutes,bigEdits,note\n${id},15,2,비공개 메모\n`);
  const csv = baselineCsv(state, [{ id: 'account', channel: 'naver' }], '2026-12-15', '2026-12-28', manual);
  assert.equal(csv.split('\n').length, 3);
  assert.match(csv, /,124,15,2,/);
  assert.equal(csv.includes('본문') || csv.includes('비공개'), false);
  assert.equal(JSON.stringify(state), original);
  assert.equal(baselineCsv(state, [], '2026-12-16', '2026-12-28').split('\n').length, 2);
  assert.throws(() => baselineCsv(state, [], '../x', '2026-12-28'), /Usage/);
});
