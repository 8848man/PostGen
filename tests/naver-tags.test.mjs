import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { assertNaverBodyHasNoHashtags, verifyNaverTags } from '../next/browser-adapter.mjs';
import { draftPrompt } from '../next/generate.mjs';

test('Naver body rejects text that the editor can interpret as a tag', () => {
  for (const body of ['PR #15 기록', '본문 #프로젝트', '#태그\n다음 문단', '내용 (#검토)']) {
    assert.throws(() => assertNaverBodyHasNoHashtags(body), /hashtag-like/);
  }
  for (const body of ['PR 15번 기록', 'C# 언어', '제목 # 기호']) {
    assert.doesNotThrow(() => assertNaverBodyHasNoHashtags(body));
  }
  assert.doesNotThrow(() => assertNaverBodyHasNoHashtags('#태그1 #태그2\n본문', ['태그1', '태그2']));
  assert.throws(() => assertNaverBodyHasNoHashtags('#태그1 #태그2\n본문 #15', ['태그1', '태그2']), /unapproved/);
});

test('draft prompt keeps hashtag-like references out of the body', () => {
  const prompt = draftPrompt({ sources: [], account: { channel: 'naver', handle: 'test' }, sample: null });
  assert.match(prompt, /Do not write hashtag-like # words or # numbers in the body/);
  assert.match(prompt, /PR 15번/);
});

test('Naver tag chips retain screen order and duplicate entries', async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div class="tag-panel"><span class="tag-chip">#첫태그</span><span class="tag-chip">#둘째태그</span><span class="tag-chip">#첫태그</span></div>');
    await assert.rejects(verifyNaverTags(page, ['첫태그', '둘째태그']), /registered: 첫태그, 둘째태그, 첫태그/);
    assert.deepEqual(await verifyNaverTags(page, ['첫태그', '둘째태그', '첫태그']), ['첫태그', '둘째태그', '첫태그']);
    await assert.rejects(verifyNaverTags(page, ['둘째태그', '첫태그', '첫태그']), /Naver tags differ/);
  } finally {
    await browser.close();
  }
});
