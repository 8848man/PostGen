import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaultSettings, updateSettings, loadSettings } from '../next/settings.mjs';
import { emptyState, createJob, setDraft, approveImagePlan, attachGeneratedImage, acceptImageCheck, approveDraft } from '../next/core.mjs';

test('operating settings enforce one to three months and image attempts', () => {
  const previous = process.env.POSTGEN_NEXT_DIR;
  const dir = fs.mkdtempSync(path.join(path.resolve('tests'), '.postgen-settings-'));
  process.env.POSTGEN_NEXT_DIR = dir;
  try {
    assert.equal(loadSettings().retentionMonths, defaultSettings().retentionMonths);
    const saved = updateSettings({ retentionMonths: 1, backgroundNotifications: true, autoImageCheck: true, maxImageGenerations: 2 });
    assert.equal(loadSettings().revision, saved.revision);
    assert.throws(() => updateSettings({ maxImageGenerations: 4 }), /Invalid next settings/);
    assert.throws(() => updateSettings({ retentionMonths: 0 }), /Invalid next settings/);
    assert.equal(loadSettings().codexImageModel, 'gpt-6-sol');
    assert.equal(updateSettings({ codexImageModel: 'gpt-6.2-sol' }).codexImageModel, 'gpt-6.2-sol');
    assert.equal(updateSettings({ codexImageModel: '' }).codexImageModel, '');
    assert.throws(() => updateSettings({ codexImageModel: '--sandbox' }), /Invalid next settings/);
    assert.equal(updateSettings({ publishTimes: { naver: '14:20' } }).publishTimes.naver, '14:20');
    assert.equal(updateSettings({ channels: { tistory: false } }).publishTimes.naver, '14:20');
    assert.throws(() => updateSettings({ publishTimes: { naver: '14:25' } }), /Invalid next settings/);
    assert.throws(() => updateSettings({ publishTimes: { x: '14:20' } }), /Invalid next settings/);
    const legacy = { ...loadSettings() }; delete legacy.codexImageModel;
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(legacy));
    assert.equal(loadSettings().codexImageModel, 'gpt-6-sol');
  } finally {
    if (previous === undefined) delete process.env.POSTGEN_NEXT_DIR; else process.env.POSTGEN_NEXT_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('approval accepts a failed image check only when its file exists', () => {
  const source = { id: 'source-1', type: 'text', ref: 'selected', text: 'fact' };
  let state = createJob(emptyState(), { accountId: 'a', audience: 'reader', goal: 'inform', sources: [source] });
  const id = state.jobs[0].id;
  state = setDraft(state, id, { title: 'title', body: 'body', claims: [], images: [{ id: 'image-1', afterParagraph: 1, description: 'scene' }], standard: { set: 'naver-blog-post', sha256: 'a'.repeat(64) } });
  state = approveImagePlan(state, id);
  const imagePath = path.join(fs.mkdtempSync(path.join(path.resolve('tests'), '.postgen-image-')), 'image.png');
  try {
    state = attachGeneratedImage(state, id, 'image-1', imagePath, { passed: false, reason: 'artifacts', attempts: 2 });
    assert.throws(() => approveDraft(state, id), /Image file is missing/);
    fs.writeFileSync(imagePath, 'image fixture');
    const approved = approveDraft(state, id);
    assert.equal(approved.jobs[0].status, 'approved');
    assert.equal(approved.jobs[0].draft.images[0].check.manualAccepted, true);
  } finally { fs.rmSync(path.dirname(imagePath), { recursive: true, force: true }); }
});
