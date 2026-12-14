import test from 'node:test';
import assert from 'node:assert/strict';
import { runImageAttempts } from '../next/host-image-flow.mjs';
import { createJob, emptyState, setDraft, approveImagePlan, recordImageCandidate, recordImageGenerationFailure } from '../next/core.mjs';

function draftState() {
  const source = { id: 's1', type: 'text', ref: 'selected', text: 'fact' };
  let state = createJob(emptyState(), { accountId: 'a1', audience: 'reader', goal: 'explain', sources: [source], imageProvider: 'codex' });
  const id = state.jobs[0].id;
  state = setDraft(state, id, { title: 'title', body: 'body', images: [{ id: 'i1', afterParagraph: 1, description: 'scene' }] });
  return { state: approveImagePlan(state, id), id };
}

test('a missing host result retries once and records both attempts when recovered', async () => {
  let calls = 0;
  const result = await runImageAttempts({ scene: 'scene' }, { remaining: 3, autoCheck: false }, {
    generate: async () => { if (++calls === 1) throw new Error('Codex image run did not complete'); return { path: 'generated.png', usage: { totalTokens: 2 } }; },
    importImage: async () => 'managed.png'
  });
  assert.equal(calls, 2);
  assert.equal(result.storedPath, 'managed.png');
  assert.equal(result.attempts[0].failure.stage, 'host');
  const { state, id } = draftState();
  const updated = recordImageCandidate(state, id, 'i1', result.storedPath, result.attempts).jobs[0].draft.images[0];
  assert.equal(updated.generationAttempts, 2);
  assert.equal(updated.generationHistory[0].failure.stage, 'host');
});

test('failed imports exhaust two attempts and persist the missing scene cause', async () => {
  let calls = 0;
  let failure;
  try {
    await runImageAttempts({ scene: 'scene' }, { remaining: 3, autoCheck: false }, {
      generate: async () => { calls++; return { path: 'generated.png', usage: { totalTokens: 2 } }; },
      importImage: async () => { throw new Error('Generated image content does not match its extension'); }
    });
  } catch (error) { failure = error; }
  assert.equal(calls, 2);
  assert.equal(failure.attempts.length, 2);
  assert.equal(failure.attempts[1].failure.stage, 'import');
  const { state, id } = draftState();
  const updated = recordImageGenerationFailure(state, id, 'i1', failure.attempts).jobs[0].draft.images[0];
  assert.equal(updated.generationAttempts, 2);
  assert.equal(updated.pendingPath, undefined);
  assert.match(updated.generationHistory[1].failure.reason, /content does not match/);
});

test('automatic check retries a failed candidate and keeps only the last one', async () => {
  const discarded = [];
  const feedback = [];
  const result = await runImageAttempts({ scene: 'chart', referencePaths: [], request: null }, { remaining: 3, autoCheck: true }, {
    generate: async input => { feedback.push(input.feedback); return { path: `source-${feedback.length}`, usage: { known: true, totalTokens: 2 }, imageUsage: { known: false } }; },
    importImage: async file => `managed-${file}`,
    check: async ({ generatedPath }) => ({ check: { passed: generatedPath.endsWith('2'), reason: generatedPath.endsWith('2') ? '맞음' : '장면이 다름' }, usage: { known: true, totalTokens: 3 } }),
    discard: async file => discarded.push(file)
  });
  assert.deepEqual(feedback, ['', '장면이 다름']);
  assert.deepEqual(discarded, ['managed-source-1']);
  assert.equal(result.storedPath, 'managed-source-2');
  assert.deepEqual(result.attempts.map(a => a.check.passed), [false, true]);
  assert.equal(result.attempts[1].checkUsage.totalTokens, 3);
});

test('check errors fail closed and the last candidate remains for human review', async () => {
  let count = 0;
  const result = await runImageAttempts({ scene: 'diagram', referencePaths: [] }, { remaining: 2, autoCheck: true }, {
    generate: async () => ({ path: `source-${++count}`, usage: null, imageUsage: { known: false } }),
    importImage: async file => file,
    check: async () => { throw new Error('unavailable'); },
    discard: async () => {}
  });
  assert.equal(count, 2);
  assert.equal(result.storedPath, 'source-2');
  assert.equal(result.attempts.at(-1).check.passed, false);
  assert.match(result.attempts.at(-1).check.reason, /unavailable/);
});
