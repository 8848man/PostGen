import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { assertNaverBodyHasNoHashtags, enterNaverTags, verifyNaverTags } from '../next/browser-adapter.mjs';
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

test('Naver tags wait for late panel population before entering only missing tags', async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div class="tag-panel" id="tags"><input placeholder="태그"></div>');
    await page.evaluate(() => {
      const box = document.querySelector('#tags');
      const input = box.querySelector('input');
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        const chip = document.createElement('span'); chip.className = 'tag-chip'; chip.textContent = `#${input.value}`;
        box.insertBefore(chip, input); input.value = '';
      });
      setTimeout(() => {
        const chip = document.createElement('span'); chip.className = 'tag-chip'; chip.textContent = '#첫태그';
        box.insertBefore(chip, input);
      }, 300);
    });
    assert.deepEqual(await enterNaverTags(page, page, ['첫태그', '둘째태그']), ['첫태그', '둘째태그']);
  } finally { await browser.close(); }
});

test('Naver tags remove the trailing duplicate from delayed body synchronization', async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div class="tag-panel" id="tags"><input placeholder="태그"></div>');
    await page.evaluate(() => {
      const box = document.querySelector('#tags');
      const input = box.querySelector('input');
      const add = tag => {
        const chip = document.createElement('span'); chip.className = 'tag-chip';
        chip.append(document.createTextNode(`#${tag}`));
        const remove = document.createElement('button'); remove.className = 'tag-delete'; remove.textContent = '삭제';
        remove.addEventListener('click', () => chip.remove()); chip.append(remove);
        box.insertBefore(chip, input);
      };
      add('첫태그');
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        add(input.value); input.value = '';
        setTimeout(() => add('첫태그'), 220);
      });
    });
    assert.deepEqual(await enterNaverTags(page, page, ['첫태그', '둘째태그']), ['첫태그', '둘째태그']);
  } finally { await browser.close(); }
});

test('Naver tags stop when a duplicate has no delete control or an unapproved tag appears', async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div class="tag-panel"><span class="tag-chip">#첫태그</span><span class="tag-chip">#둘째태그</span><span class="tag-chip">#첫태그</span></div>');
    await assert.rejects(enterNaverTags(page, page, ['첫태그', '둘째태그']), /no identifiable delete control \(registered: 첫태그, 둘째태그, 첫태그\)/);
    await page.setContent('<div class="tag-panel"><span class="tag-chip">#첫태그</span><span class="tag-chip">#외부태그</span></div>');
    await assert.rejects(enterNaverTags(page, page, ['첫태그', '둘째태그']), /registered: 첫태그, 외부태그/);
  } finally { await browser.close(); }
});
