import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyRegistry, addAccount, addSample, setSampleBasis, addStyleImage } from '../skill/postgen/scripts/account-registry.mjs';
import { cleanPastedSample, localTraits, sampleBasis } from '../next/sample-basis.mjs';
import { draftPrompt } from '../next/generate.mjs';
import { createCampaign, emptyState, approveDraft, setCampaignPlan } from '../next/core.mjs';
import { prepareHandoffRequest, acceptHandoffResult } from '../next/provider-ports.mjs';
import { styleImageRequest } from '../next/style-image-request.mjs';
import { importStyleImageBytes } from '../next/images.mjs';

const text = '검증 가능한 원문입니다. '.repeat(25);
const plan = { angle: '원문 설명', keyClaims: [{ text: '원문', sourceIds: ['S1'] }], conflicts: [] };
const draft = { title: '원문 설명', body: '원문 설명입니다.', headings: [], tags: [], claims: [{ text: '원문', sourceIds: ['S1'] }], images: [], diagnostics: [] };
function fixture() {
  let registry = addAccount(emptyRegistry(), { channel: 'x', handle: 'first', defaultGoal: '설명' });
  registry = addAccount(registry, { channel: 'x', handle: 'second', defaultGoal: '설명' });
  const created = createCampaign(emptyState(), { accounts: registry.accounts.map(account => ({ id: account.id, handle: account.handle, goal: account.defaultGoal })), audience: '독자', sources: [{ id: 'S1', type: 'text', ref: 'selected', text: '원문' }] });
  const state = setCampaignPlan(created, created.jobs[0].campaignId, plan);
  return { registry, state };
}

test('paste cleanup is repeatable, redacts secrets, and an unapproved local basis reaches only its account', async () => {
  const cleaned = cleanPastedSample(`공감 3\n${text}\nURL 복사\n010-1234-5678`);
  assert.equal(cleaned.removed, 2);
  assert.match(cleaned.text, /\[REDACTED:phone\]/);
  assert.deepEqual(localTraits(cleaned.text), localTraits(cleaned.text));
  let { registry, state } = fixture();
  registry = addSample(registry, { accountId: registry.accounts[0].id, sourceType: 'text', sourceRef: cleaned.text, rights: 'owned', origin: 'paste', basis: true, localTraits: localTraits(cleaned.text) });
  const first = await prepareHandoffRequest(state, registry, state.jobs[0].id, async () => null);
  const second = await prepareHandoffRequest(state, registry, state.jobs[1].id, async () => null);
  assert.equal(first.sampleBasis.sampleIds.length, 1);
  assert.equal(second.sampleBasis, null);
  assert.match(first.prompt, /Sample ranges:/);
  assert.match(first.prompt, /SAMPLE 1/);
  assert.doesNotMatch(second.prompt, /SAMPLE 1/);
  assert.doesNotMatch(first.prompt, /Approved style rules: \[\{"/);
  const standard = { set: 'x-post', text: 'Use standard', sha256: 'a'.repeat(64), files: [], checks: [] };
  const standardRequest = await prepareHandoffRequest(state, registry, state.jobs[0].id, async () => standard);
  assert.equal(standardRequest.sampleBasis, null);
  assert.doesNotMatch(standardRequest.prompt, /SAMPLE 1/);
});

test('public samples never expose text and handoff records the request basis, ignoring returned metadata', async () => {
  let { registry, state } = fixture();
  registry = addSample(registry, { accountId: registry.accounts[0].id, sourceType: 'text', sourceRef: `UNIQUE_PRIVATE_SENTENCE ${text}`, rights: 'public_style', origin: 'paste', basis: true });
  const request = await prepareHandoffRequest(state, registry, state.jobs[0].id, async () => null);
  assert.doesNotMatch(request.prompt, /UNIQUE_PRIVATE_SENTENCE/);
  assert.equal(request.scope.samples.length, 0);
  state.jobs[0].providerRequest = request;
  registry = setSampleBasis(registry, registry.samples[0].id, false);
  const response = { draft: { ...draft, sampleBasis: { sampleIds: ['forged'] }, standard: { set: 'forged' } } };
  const accepted = await acceptHandoffResult(state, registry, request.id, `\`\`\`json\n${JSON.stringify(response)}\n\`\`\``);
  const job = accepted.state.jobs[0];
  assert.deepEqual(job.draft.sampleBasis, request.sampleBasis);
  assert.equal(job.draft.standard, null);
  assert.equal(approveDraft(accepted.state, job.id, { channel: 'x' }).jobs[0].status, 'approved');
});

test('style request supports one image and chart fallback while keeping asset and previous image attachment room', () => {
  let { registry } = fixture();
  registry = addStyleImage(registry, { accountId: registry.accounts[0].id, kind: 'illustration', rights: 'public_style', storedPath: '/managed/style.png', sha256: 'a'.repeat(64) });
  const job = { accountId: registry.accounts[0].id };
  const illustration = styleImageRequest(null, registry, job, { afterParagraph: 2, description: '새 장면', kind: 'illustration' });
  assert.equal(illustration.referencePaths.length, 1);
  assert.match(illustration.text, /구도·인물·캐릭터를 따라 그리지/);
  const chart = styleImageRequest(null, registry, job, { afterParagraph: 3, description: '수치 비교', kind: 'chart' });
  assert.match(chart.text, /색감만 참고/);
  assert.match(chart.text, /단순한 평면 도식/);
  assert.equal(chart.referencePaths.length, 1);
  const recorded = { ...job, draft: { sampleBasis: { imageStyles: [{ id: registry.styleImages[0].id, sha256: registry.styleImages[0].sha256 }] } } };
  registry.styleImages[0].active = false;
  assert.equal(styleImageRequest(null, registry, recorded, { afterParagraph: 1, description: '새 장면' }).referencePaths.length, 1);
  assert.equal(styleImageRequest(null, emptyRegistry(), job, { afterParagraph: 1, description: '장면' }).referencePaths.length, 0);
});

test('three writing samples respect per-sample and total excerpt budgets, and a fourth needs replacement', () => {
  let registry = addAccount(emptyRegistry(), { channel: 'naver', handle: 'writer', defaultGoal: '설명' });
  const accountId = registry.accounts[0].id;
  for (let index = 0; index < 3; index++) registry = addSample(registry, { accountId, sourceType: 'text', sourceRef: String(index).repeat(9_000), rights: 'owned', basis: true, origin: 'paste' });
  const basis = sampleBasis(registry, accountId);
  assert.deepEqual(basis.excerpts.map(item => item.text.length), [4_000, 4_000]);
  assert.throws(() => addSample(registry, { accountId, sourceType: 'text', sourceRef: 'a'.repeat(300), rights: 'owned', basis: true }), /3편/);
});

test('style image import refuses mismatched signatures and oversized files before storing', async () => {
  await assert.rejects(importStyleImageBytes(Buffer.from('not a PNG'), '.png'), /형식과 파일 내용/);
  await assert.rejects(importStyleImageBytes(Buffer.alloc(15_000_001), '.png'), /15MB/);
});
