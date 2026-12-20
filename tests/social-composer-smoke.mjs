// Composer filling for X, LinkedIn, Instagram and Reddit on stand-in pages that use the same selectors as the sites.
// Each page has a post button that records clicks: PostGen must never press it.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { chromium } from 'playwright-core';
import { fillSocialComposer } from '../next/social-composer.mjs';
import { addAccount, emptyRegistry, loadRegistry, saveRegistry } from '../skill/postgen/scripts/account-registry.mjs';
import { socialPostText } from '../skill/postgen/scripts/channel-rules.mjs';
import { managedSmokeImage } from './managed-image.mjs';

const managed = managedSmokeImage(path.resolve('tests/fixtures/postgen-editor-test.png'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-x-id-'));
process.env.POSTGEN_DATA_DIR = dataDir;
const registry = addAccount(emptyRegistry(), { channel: 'x', handle: 'Lattatui', defaultGoal: 'Synthetic X check' });
saveRegistry(registry, 0);
const accountId = registry.accounts[0].id;
const image = managed.file;
const draft = (overrides = {}) => ({ title: '[PostGen] 내부 제목', body: '첫 문단입니다.\n\n둘째 문단입니다.', tags: ['AI 협업', 'PostGen'], images: [{ id: 'img-1', afterParagraph: 1, generatedPath: image }], ...overrides });
const job = (channel, overrides) => ({ id: 'job', channel, accountId, accountHandle: channel === 'x' ? 'Lattatui' : 'me', draft: draft(overrides) });

// File inputs add a thumbnail; a "post" button counts clicks.
const common = `<script>
window.postClicks = 0;
function thumbs(input, target) { input.addEventListener('change', () => { for (const file of input.files) { const img = document.createElement('img'); img.src = 'blob:local/' + file.name; document.querySelector(target).append(img); } }); }
</script>`;
const pages = {
  x: `${common}<nav><button data-testid="SideNav_AccountSwitcher_Button">Email on screen</button><a data-testid="AppTabBar_Profile_Link" href="/Lattatui">Profile</a></nav>
    <div data-testid="tweetTextarea_0" role="textbox" contenteditable="true" style="min-height:40px"></div>
    <input type="file" data-testid="fileInput" multiple hidden><div data-testid="attachments"></div>
    <button data-testid="tweetButton" onclick="postClicks++">Post</button>
    <script>thumbs(document.querySelector('[data-testid=fileInput]'), '[data-testid=attachments]')</script>`,
  linkedin: `${common}<button class="share-box-feed-entry__trigger" onclick="document.querySelector('#dialog').hidden=false">Start a post</button>
    <div id="dialog" role="dialog" hidden>
      <div class="ql-editor" contenteditable="true" style="min-height:40px"></div>
      <button aria-label="Add media" onclick="document.querySelector('#file').click()">media</button><input id="file" type="file" multiple hidden>
      <div class="share-media"></div><button onclick="this.hidden=true">Next</button>
      <button class="share-actions__primary-action" onclick="postClicks++">Post</button>
    </div><script>thumbs(document.querySelector('#file'), '.share-media')</script>`,
  instagram: `${common}<a href="/me/">profile</a><a href="#" onclick="document.querySelector('#dialog').hidden=false"><svg aria-label="New post" width="20" height="20"><rect width="20" height="20"/></svg></a>
    <div id="dialog" role="dialog" hidden>
      <button onclick="document.querySelector('#file').click()">Select from computer</button><input id="file" type="file" multiple hidden>
      <div id="steps"></div>
      <div aria-label="Write a caption..." role="textbox" contenteditable="true" style="min-height:40px"></div>
      <div role="button" onclick="postClicks++">Share</div>
    </div>
    <script>document.querySelector('#file').addEventListener('change', () => { const steps = document.querySelector('#steps'); for (let i = 0; i < 2; i++) { const next = document.createElement('div'); next.setAttribute('role', 'button'); next.textContent = 'Next'; next.onclick = () => next.remove(); steps.append(next); } });</script>`,
  reddit: `${common}<textarea name="title"></textarea><div name="body" contenteditable="true" style="min-height:40px"></div><button onclick="postClicks++">Post</button>`
};

const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const unbound = await browser.newPage();
  await unbound.context().addCookies([{ name: 'twid', value: 'u%3D12345', url: 'https://x.com' }]);
  await unbound.setContent(pages.x.replace('/Lattatui', '/someone'));
  await assert.rejects(fillSocialComposer(unbound, job('x')), /profile link: \/someone/);
  assert.equal(loadRegistry().accounts[0].xUserId, undefined);
  for (const channel of ['x', 'linkedin', 'instagram', 'reddit']) {
    const page = await browser.newPage();
    if (channel === 'x') await page.context().addCookies([{ name: 'twid', value: 'u%3D12345', url: 'https://x.com' }]);
    await page.setContent(pages[channel]);
    const target = job(channel, channel === 'reddit' ? { images: [] } : {});
    const editor = await fillSocialComposer(page, target);
    assert.equal(editor.body, target.draft.body, `${channel}: the record keeps the approved body`);
    assert.equal(editor.postedBy, 'user');
    assert.deepEqual(editor.uploadedImages, target.draft.images.map(item => item.id));
    assert.equal(await page.evaluate(() => window.postClicks), 0, `${channel}: the post button must not be pressed`);
    if (channel === 'x') {
      assert.equal(editor.accountVerified, true);
      assert.equal(loadRegistry().accounts[0].xUserId, '12345');
    }
    if (channel === 'reddit') {
      assert.equal(await page.locator('textarea[name=title]').inputValue(), target.draft.title);
      assert.ok(!(await page.locator('div[name=body]').innerText()).includes('#'), 'Reddit has no hashtags');
    }
    const typed = await page.locator('[contenteditable="true"]').first().innerText();
    assert.ok(typed.replace(/\n+/g, '\n').includes(socialPostText(channel, target.draft.body, target.draft.tags).split('\n\n').at(-1)), `${channel}: text with hashtags typed`);
    await page.close();
  }

  // Once bound, the session ID wins over changed screen text and profile names.
  const other = await browser.newPage();
  await other.context().addCookies([{ name: 'twid', value: 'u%3D67890', url: 'https://x.com' }]);
  await other.setContent(pages.x);
  await assert.rejects(fillSocialComposer(other, job('x')), /X account user ID mismatch.*67890/);
  assert.equal(await other.locator('[data-testid="tweetTextarea_0"]').innerText(), '');
  const renamed = await browser.newPage();
  await renamed.context().addCookies([{ name: 'twid', value: 'u=12345', url: 'https://x.com' }]);
  await renamed.setContent(pages.x.replace('/Lattatui', '/new_name'));
  assert.equal((await fillSocialComposer(renamed, job('x'))).accountVerified, true);
  const fallback = await browser.newPage();
  await fallback.setContent(pages.x);
  assert.equal((await fillSocialComposer(fallback, job('x'))).accountVerified, true);
  const malformed = await browser.newPage();
  await malformed.context().addCookies([{ name: 'twid', value: 'invalid', url: 'https://x.com' }]);
  await malformed.setContent(pages.x);
  assert.equal((await fillSocialComposer(malformed, job('x'))).accountVerified, true);
  const unknown = await browser.newPage();
  await unknown.setContent(pages.x.replace('/Lattatui', '/someone'));
  await assert.rejects(fillSocialComposer(unknown, job('x')), /profile link: \/someone/);
  await assert.rejects(fillSocialComposer(fallback, { ...job('x'), accountHandle: 'name@example.com' }), /Invalid registered X username/);
  // A missing composer stops with its name.
  const empty = await browser.newPage();
  await empty.setContent('<p>signed out</p>');
  const started = Date.now();
  await assert.rejects(fillSocialComposer(empty, job('reddit', { images: [] })), /Reddit title box was not found/);
  assert.ok(Date.now() - started < 30_000);
  // Reddit with images and Instagram without images are refused before touching the page.
  await assert.rejects(fillSocialComposer(empty, job('reddit')), /text only/);
  await assert.rejects(fillSocialComposer(empty, job('instagram', { images: [] })), /at least one image/);
  console.log('Social composer smoke passed: X, LinkedIn, Instagram and Reddit filled and read back, post buttons untouched');
} finally { await browser.close(); managed.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
