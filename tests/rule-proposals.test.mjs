import test from 'node:test';
import assert from 'node:assert/strict';
import { recordFeedback, eligibleFeedback, proposeRules, approveRuleProposal } from '../next/rule-proposals.mjs';
import { validateRegistry } from '../skill/postgen/scripts/account-registry.mjs';

const at = new Date('2026-12-19T00:00:00Z');
const registry = { schemaVersion: 'account-registry/v1', revision: 0, updatedAt: null,
  accounts: [{ schemaVersion: 'account-profile/v1', id: 'account-1', revision: 0, createdAt: at.toISOString(), updatedAt: at.toISOString(), channel: 'naver', handle: 'writer', defaultGoal: '설명', defaultSampleId: 'sample-1' }],
  samples: [{ schemaVersion: 'golden-sample/v1', id: 'sample-1', revision: 1, createdAt: at.toISOString(), updatedAt: at.toISOString(), accountId: 'account-1', sourceType: 'text', sourceRef: '내 글', rights: 'owned', status: 'approved', rules: [{ key: 'tone', value: '담백하게', priority: 'preferred' }] }], assets: [] };
const job = (id, status = 'published') => ({ id, accountId: 'account-1', status, draft: { title: id }, publication: status === 'published' ? { finalTitle: id, source: 'implicit' } : null });

test('feedback is limited to published jobs and validated ratings', () => {
  const state = { revision: 0, jobs: [job('a'), job('b', 'draft')] };
  const next = recordFeedback(state, 'a', 'good', '좋았음', at);
  assert.deepEqual(next.jobs[0].feedback, { rating: 'good', note: '좋았음', at: at.toISOString() });
  assert.equal(state.jobs[0].feedback, undefined);
  assert.throws(() => recordFeedback(state, 'b', 'good'), /공개된 글/);
  assert.throws(() => recordFeedback(state, 'a', 'excellent'), /평가/);
});

test('five ratings or one week opens proposal generation', () => {
  const state = { jobs: Array.from({ length: 5 }, (_, i) => ({ ...job(String(i)), feedback: { rating: 'ok', note: '', at: at.toISOString() } })) };
  assert.equal(eligibleFeedback({ jobs: state.jobs.slice(0, 4) }, 'account-1').ready, false);
  assert.equal(eligibleFeedback(state, 'account-1').ready, true);
  assert.equal(eligibleFeedback({ jobs: state.jobs.slice(0, 1) }, 'account-1', [], new Date(at.getTime() + 7 * 86_400_000)).ready, true);
});

test('proposal records evidence and approval creates a new sample version only after review', async () => {
  const state = { jobs: Array.from({ length: 5 }, (_, i) => ({ ...job(String(i)), feedback: { rating: 'bad', note: '길다', at: at.toISOString() } })) };
  let prompt;
  const proposal = await proposeRules(state, registry, { proposals: [] }, 'account-1', at, async text => { prompt = text; return { summary: '짧게', changes: [{ action: 'modify', key: 'tone', value: '짧고 담백하게', priority: 'preferred', reason: '길다는 평가', jobIds: ['0'] }] }; });
  assert.equal(prompt.includes('post body'), true);
  assert.equal(proposal.proposedRules[0].value, '짧고 담백하게');
  assert.equal(registry.samples.length, 1);
  assert.throws(() => approveRuleProposal(registry, { jobs: [] }, proposal, proposal.proposedRules), /근거 평가/);
  const approved = approveRuleProposal(registry, state, proposal, proposal.proposedRules, at);
  assert.equal(approved.registry.samples.length, 2);
  assert.equal(approved.registry.revision, registry.revision + 1);
  assert.doesNotThrow(() => validateRegistry(approved.registry));
  assert.equal(approved.registry.accounts[0].defaultSampleId, approved.sampleId);
  assert.equal(registry.accounts[0].defaultSampleId, 'sample-1');
});

test('proposal rejects unknown evidence and stale sample revision', async () => {
  const state = { jobs: Array.from({ length: 5 }, (_, i) => ({ ...job(String(i)), feedback: { rating: 'bad', note: '', at: at.toISOString() } })) };
  await assert.rejects(proposeRules(state, registry, { proposals: [] }, 'account-1', at, async () => ({ summary: '', changes: [{ action: 'remove', key: 'tone', value: '', priority: 'preferred', reason: 'bad', jobIds: ['missing'] }] })), /근거/);
  const proposal = await proposeRules(state, registry, { proposals: [] }, 'account-1', at, async () => ({ summary: '', changes: [{ action: 'modify', key: 'tone', value: '짧게', priority: 'preferred', reason: 'bad', jobIds: ['0'] }] }));
  const changed = structuredClone(registry); changed.samples[0].revision++;
  assert.throws(() => approveRuleProposal(changed, state, proposal, proposal.proposedRules), /대표 샘플/);
});
