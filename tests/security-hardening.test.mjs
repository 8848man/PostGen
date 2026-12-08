import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSensitiveText } from '../next/redact.mjs';
import { privateIp, collectSelected } from '../next/sources.mjs';
import { validatedImageUploadPath } from '../next/images.mjs';
import { createJob, emptyState, setDraft, approveDraft, scheduleJob } from '../skill/postgen/scripts/next-core.mjs';

const standard = { set: 'naver-blog-post', sha256: 'a'.repeat(64) };

test('source and draft secrets are redacted before persistence and old unredacted jobs cannot be approved or scheduled', async () => {
  const source = (await collectSelected([{ type: 'text', text: 'Contact writer@example.com or 010-1234-5678. API_KEY=abcdefghijk' }]))[0];
  assert.match(source.text, /\[REDACTED:email\]/);
  assert.match(source.text, /\[REDACTED:phone\]/);
  assert.match(source.text, /\[REDACTED:secret\]/);
  assert.equal(source.text.includes('abcdefghijk'), false);
  let state = createJob(emptyState(), { accountId: 'account', audience: 'reader', goal: 'explain', sources: [source] });
  const id = state.jobs[0].id;
  state = setDraft(state, id, { title: 'Title', body: 'Send to writer@example.com', claims: [], images: [], standard });
  assert.match(state.jobs[0].draft.body, /\[REDACTED:email\]/);
  const approved = approveDraft(state, id);
  const old = structuredClone(state);
  old.jobs[0].draft.body = 'Send to writer@example.com';
  assert.throws(() => approveDraft(old, id), /Sensitive content/);
  const approvedOld = structuredClone(approved);
  approvedOld.jobs[0].draft.body = 'Send to writer@example.com';
  assert.throws(() => scheduleJob(approvedOld, id, '2030-01-01T00:00:00Z', new Date('2029-01-01')), /Sensitive content/);
  assert.equal(redactSensitiveText('[REDACTED:email]'), '[REDACTED:email]');
});

test('draft image objects retain only supported fields', () => {
  let state = createJob(emptyState(), { accountId: 'account', audience: 'reader', goal: 'explain', sources: [{ id: 's', type: 'text', ref: 'selected', text: 'fact' }] });
  state = setDraft(state, state.jobs[0].id, { title: 'Title', body: 'Body', claims: [], images: [{ id: 'one', kind: 'diagram', afterParagraph: 1, description: 'scene', generatedPath: 'C:/outside.png', unexpected: 'untrusted' }], standard });
  assert.equal(Object.hasOwn(state.jobs[0].draft.images[0], 'unexpected'), false);
  assert.equal(Object.hasOwn(state.jobs[0].draft.images[0], 'generatedPath'), false);
});

test('SSRF guard rejects special IPv4, mapped IPv6 and documentation IPv6 ranges', () => {
  for (const ip of ['100.64.0.1', '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '::ffff:7f00:1', '2001:0db8::1', '2002::1']) assert.equal(privateIp(ip), true, ip);
  assert.equal(privateIp('8.8.8.8'), false);
  assert.equal(privateIp('2606:4700:4700::1111'), false);
});

test('image upload path is rechecked against managed storage and file content', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-image-upload-'));
  const previous = process.env.POSTGEN_NEXT_DIR;
  process.env.POSTGEN_NEXT_DIR = root;
  try {
    fs.mkdirSync(path.join(root, 'images'));
    const valid = path.join(root, 'images', 'valid.png');
    fs.writeFileSync(valid, Buffer.from('89504e470d0a1a0a00000000', 'hex'));
    assert.equal(await validatedImageUploadPath(valid), valid);
    const outside = path.join(root, 'outside.png');
    fs.writeFileSync(outside, Buffer.from('89504e470d0a1a0a00000000', 'hex'));
    await assert.rejects(validatedImageUploadPath(outside), /outside PostGen storage/);
    fs.writeFileSync(valid, 'replaced');
    await assert.rejects(validatedImageUploadPath(valid), /content changed/);
  } finally {
    if (previous === undefined) delete process.env.POSTGEN_NEXT_DIR;
    else process.env.POSTGEN_NEXT_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
