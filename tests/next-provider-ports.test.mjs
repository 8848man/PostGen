import test from 'node:test';
import assert from 'node:assert/strict';
import { addAccount, emptyRegistry } from '../skill/postgen/scripts/account-registry.mjs';
import { createCampaign, emptyState, approveDraft, scheduleJob, setTextProvider, setDraft, setCampaignPlan } from '../next/core.mjs';
import { prepareHandoffRequest, acceptHandoffResult, parseHandoffResult } from '../next/provider-ports.mjs';
import { acceptProviderObject } from '../next/provider-result.mjs';

function fixture(channels = ['x']) {
  let registry = emptyRegistry();
  for (const channel of channels) registry = addAccount(registry, { channel, handle: channel === 'x' ? 'x_test' : `${channel}-test`, defaultGoal: '사실을 설명' });
  const state = createCampaign(emptyState(), { accounts: registry.accounts.map(account => ({ id: account.id, handle: account.handle, goal: account.defaultGoal })), audience: '독자', sources: [{ id: 'S1', type: 'text', ref: 'selected', text: '검증된 사실 하나' }] });
  return { registry, state };
}
const plan = { angle: '사실 설명', keyClaims: [{ text: '검증된 사실 하나', sourceIds: ['S1'] }], conflicts: [] };
const draft = { title: '사실 설명', tags: ['설명'], body: '검증된 사실 하나', headings: [], claims: [{ text: '검증된 사실 하나', sourceIds: ['S1'] }], images: [], diagnostics: [] };
const fenced = value => `답변입니다.\n\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

test('one article can reach an acknowledged reservation through handoff without Codex or Assets Manager', async () => {
  const { registry, state } = fixture();
  const jobId = state.jobs[0].id;
  const request = await prepareHandoffRequest(state, registry, jobId, async () => null);
  assert.equal(request.stage, 'plan-and-draft');
  assert.equal(request.provider, 'handoff');
  state.jobs[0].providerRequest = request;
  const accepted = await acceptHandoffResult(state, registry, request.id, fenced({ plan, draft, unexpected: 'discard me' }));
  assert.equal(accepted.resultFormat, 'json');
  const job = accepted.state.jobs[0];
  assert.equal(job.status, 'draft');
  assert.equal(job.draft.standard, null);
  assert(job.diagnostics.some(item => item.code === 'standard_missing'));
  assert.equal(job.modelUsage[0].usage.known, false);
  assert.equal(job.modelUsage[0].usage.reason, 'handoff');
  assert.equal(job.draft.unexpected, undefined);
  assert.throws(() => approveDraft(accepted.state, jobId, { channel: 'x' }), /표준|standard/i);
  const approved = approveDraft(accepted.state, jobId, { channel: 'x', standardUnverifiedAcknowledged: true });
  const scheduled = scheduleJob(approved, jobId, null, new Date(), { channel: 'x' });
  assert.equal(scheduled.jobs[0].status, 'awaiting_registration');
});

test('handoff keeps an existing standard-based draft when a new request lacks the standard', async () => {
  const { registry, state } = fixture();
  const jobId = state.jobs[0].id;
  const standard = { set: 'x-post', sha256: 'a'.repeat(64) };
  const written = setDraft(state, jobId, { ...draft, standard });
  await assert.rejects(prepareHandoffRequest(written, registry, jobId, async () => null), /standard is unavailable/);
  const request = await prepareHandoffRequest(state, registry, jobId, async () => null);
  written.jobs[0].providerRequest = { ...request, draftRevision: written.jobs[0].draft.revision };
  await assert.rejects(acceptHandoffResult(written, registry, request.id, fenced({ plan, draft })), /standard is unavailable/);
  assert.equal(written.jobs[0].draft.standard.sha256, standard.sha256);
});

test('multi-account handoff shares one plan and keeps independent drafts', async () => {
  const { registry, state } = fixture(['x', 'linkedin']);
  const first = state.jobs[0], second = state.jobs[1];
  const planRequest = await prepareHandoffRequest(state, registry, first.id, async () => null);
  assert.equal(planRequest.stage, 'shared-plan');
  first.providerRequest = planRequest;
  const planned = await acceptHandoffResult(state, registry, planRequest.id, fenced({ plan }));
  assert.deepEqual(planned.state.jobs.map(job => job.plan), [plan, plan]);
  const draftRequest = await prepareHandoffRequest(planned.state, registry, second.id, async () => null);
  assert.equal(draftRequest.stage, 'draft');
  planned.state.jobs[1].providerRequest = draftRequest;
  const written = await acceptHandoffResult(planned.state, registry, draftRequest.id, fenced({ draft }));
  assert.equal(written.state.jobs[0].status, 'selected');
  assert.equal(written.state.jobs[1].status, 'draft');
});

test('handoff rejects ambiguous code blocks and unselected source IDs', async () => {
  assert.throws(() => parseHandoffResult(`${fenced({ draft })}\n${fenced({ draft })}`, 'draft'), /2개 이상/);
  const { registry, state } = fixture();
  const request = await prepareHandoffRequest(state, registry, state.jobs[0].id, async () => null);
  state.jobs[0].providerRequest = request;
  const wrong = { ...draft, claims: [{ text: '다른 주장', sourceIds: ['S9'] }] };
  await assert.rejects(acceptHandoffResult(state, registry, request.id, fenced({ plan, draft: wrong })), /unselected source/);
  assert.equal(state.jobs[0].status, 'selected');
});

test('all content providers discard unknown nested fields and redact secrets', () => {
  const schema = { type: 'object', properties: { title: { type: 'string' }, claims: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } }, required: ['title', 'claims'] };
  const clean = acceptProviderObject({ title: '제목', hidden: 'discard', claims: [{ text: '연락처 010-1234-5678', extra: 'discard' }] }, schema);
  assert.deepEqual(clean, { title: '제목', claims: [{ text: '연락처 [REDACTED:phone]' }] });
  assert.throws(() => acceptProviderObject({ title: '제목', claims: Array(101).fill({ text: 'a' }) }, schema), /개수/);
});

test('provider selection cancels an open handoff request without changing an existing draft', async () => {
  const { registry, state } = fixture();
  const jobId = state.jobs[0].id;
  state.jobs[0].providerRequest = await prepareHandoffRequest(state, registry, jobId, async () => null);
  const changed = setTextProvider(state, jobId, 'codex');
  assert.equal(changed.jobs[0].textProvider, 'codex');
  assert.equal(changed.jobs[0].providerRequest.status, 'cancelled');
  assert.equal(state.jobs[0].providerRequest.status, 'open');
});

test('handoff evaluation uses the same schema boundary and keeps the draft', async () => {
  const { registry, state } = fixture();
  const jobId = state.jobs[0].id;
  const standard = { set: 'x-post', title: 'X standard', sha256: 'a'.repeat(64), text: 'Write clearly', checks: [], files: [], length: null };
  const written = setDraft(state, jobId, { ...draft, standard: { set: standard.set, sha256: standard.sha256 } });
  const request = await prepareHandoffRequest(written, registry, jobId, async () => standard, 'evaluation');
  written.jobs[0].providerRequest = request;
  const accepted = await acceptHandoffResult(written, registry, request.id, fenced({ evaluation: { ruleScores: [], warnings: [], standardChecks: [], ignored: true } }));
  assert.deepEqual(accepted.state.jobs[0].draft.evaluation.standardChecks, []);
  assert.equal(accepted.state.jobs[0].draft.evaluation.ignored, undefined);
  assert.equal(accepted.state.jobs[0].draft.title, draft.title);
});

test('fixed-title Markdown keeps its subheading and source citation', async () => {
  const { registry, state } = fixture(['x', 'linkedin']);
  const planned = setCampaignPlan(state, state.jobs[0].campaignId, plan);
  const request = await prepareHandoffRequest(planned, registry, planned.jobs[0].id, async () => null);
  planned.jobs[0].providerRequest = request;
  const markdown = '## 제목\n사실 정리\n## 본문\n### 개요\n확인된 사실\n## 태그\n- 사실\n## 출처 ID\n- [S1] 확인된 사실';
  const accepted = await acceptHandoffResult(planned, registry, request.id, markdown);
  assert.equal(accepted.resultFormat, 'markdown');
  assert.deepEqual(accepted.state.jobs[0].draft.headings, ['개요']);
  assert.match(accepted.state.jobs[0].draft.body, /### 개요/);
});
