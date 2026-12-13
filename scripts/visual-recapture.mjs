// Visual critique capture: synthetic data in a temp folder, all side-effect APIs intercepted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2];
const out = process.argv[3];
fs.mkdirSync(out, { recursive: true });
const imp = rel => import(pathToFileURL(path.join(repo, rel)).href);
const { chromium } = await import(pathToFileURL(path.join(repo, 'node_modules/playwright-core/index.mjs')).href);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-critique-'));
process.env.POSTGEN_DATA_DIR = dir;
process.env.POSTGEN_NEXT_DIR = path.join(dir, 'next');
const { addAccount, emptyRegistry, saveRegistry } = await imp('skill/postgen/scripts/account-registry.mjs');
const core = await imp('next/core.mjs');
const { createCampaign, emptyState, saveState, setDraft, markManualPublication } = core;

let browser, child;
const shot = async (page, name, opts = {}) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true, ...opts }); console.log('shot', name); };
async function guard(page) {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/login-status') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ statuses: [] }) });
    if (route.request().method() === 'POST' && url.pathname !== '/api/images/preview') return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    return route.continue();
  });
}
async function startServer() {
  child = spawn(process.execPath, [path.join(repo, 'next/server.mjs')], { cwd: repo, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return Promise.race([
    new Promise((resolve, reject) => { let o = ''; child.stdout.on('data', p => { o += p; if (o.includes('\n')) resolve(o.trim().split('\n')[0]); }); child.on('exit', c => reject(new Error('exit ' + c))); }),
    new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 10000))
  ]);
}
try {
  // 1) Empty first run
  fs.mkdirSync(path.join(dir, 'next'), { recursive: true });
  let launch = await startServer();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  let page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await guard(page);
  await page.goto(launch);
  await page.waitForTimeout(1200);
  await shot(page, '01-empty-first-run');
  await shot(page, '01b-empty-viewport', { fullPage: false });
  child.kill();

  // 2) Seed realistic data
  let registry = emptyRegistry(); let rev = 0;
  for (const [channel, handle, goal] of [['naver', 'devlog-naver', '실무 사례를 쉽게 설명'], ['tistory', 'devlog', '깊이 있는 기술 설명'], ['x', 'devlog_x', '핵심만 짧게 공유']]) { registry = addAccount(registry, { channel, handle, defaultGoal: goal }); saveRegistry(registry, rev++); }
  const accounts = registry.accounts.map(a => ({ id: a.id, handle: a.handle, goal: a.defaultGoal }));
  const src = (id, text) => ({ id, type: 'text', ref: `posts/${id}.md`, text, capturedAt: new Date().toISOString() });
  const longBody = Array.from({ length: 9 }, (_, i) => `${i + 1}번째 문단입니다. 로컬 검토 화면에서 원본을 고르고 채널별 초안을 비교한 뒤 발행 시각을 정하는 흐름을 설명합니다. 실제 사용자는 하루에 여러 원본을 처리하므로 한 화면에서 상태를 빠르게 읽을 수 있어야 합니다.`).join('\n');
  let state = emptyState(); let sr = 0;
  const save = next => { saveState(next, sr); sr = next.revision; state = next; };
  save(createCampaign(state, { accounts, audience: '처음 접하는 실무자', sources: [src('src-a', '# Orca 워커로 비평 자동화하기\n오늘은 여러 에이전트를 나눠 실행해 비평을 자동화한 과정을 정리한다. 워커는 작업 트리에서 서버를 띄우고 화면을 캡처한다.')], projectName: 'Orca' }));
  save(createCampaign(state, { accounts, audience: '사이드 프로젝트 개발자', sources: [src('src-b', '# PostGen 예약 발행 안정화\n예약 제출 뒤 결과가 불확실하면 작업이 submitting에 머무는 문제를 고쳤다. 상태 저장 revision 정규화와 중단 복구를 넣었다.')], projectName: 'PostGen' }));
  save(createCampaign(state, { accounts: accounts.slice(0, 2), audience: '블로그 운영자', sources: [src('src-c', '# 11월 회고\n한 달 동안 만든 기능과 실패한 실험을 정리한다.')], projectName: 'Retro' }));
  const std = set => ({ set, sha256: 'b'.repeat(64) });
  const jobs = state.jobs;
  const B = jobs.filter(j => j.sources[0].id === 'src-b');
  const C = jobs.filter(j => j.sources[0].id === 'src-c');
  save(setDraft(state, B[0].id, { title: '예약 발행이 멈추던 문제, 이렇게 고쳤습니다', body: longBody, tags: ['PostGen', '예약발행', '버그수정'], claims: [], headings: [], images: [{ id: 'img-1', kind: 'diagram', description: '상태 전이 다이어그램: draft → submitting → registered', afterParagraph: 2 }, { id: 'img-2', kind: 'screenshot', description: '검토 화면의 예약 패널', afterParagraph: 5 }], standard: std('naver-blog-post') }, [], { channel: 'naver' }));
  save(setDraft(state, B[1].id, { title: 'submitting 고착 버그 분석', body: '짧은 티스토리 초안 본문입니다.\n두 번째 문단.', tags: ['버그'], claims: [], images: [], standard: { ...std('tistory-blog-post'), length: { rule: '본문 3,000~5,000자(공백 제외)', min: 3000, max: 5000, excludeSpaces: true } } }, [{ code: 'source_conflict', message: '원본 두 곳의 revision 설명이 서로 다릅니다.' }]));
  save(setDraft(state, B[2].id, { title: '예약 발행 버그 수정 요약', body: '예약 제출 뒤 결과가 불확실하면 멈추던 문제를 고쳤습니다. revision 정규화 + 중단 복구.', tags: [], claims: [], images: [] }));
  save(setDraft(state, C[0].id, { title: '11월 회고: 만든 것과 버린 것', body: longBody, tags: ['회고'], claims: [], images: [], standard: std('naver-blog-post') }, [], { channel: 'naver' }));
  save(setDraft(state, C[1].id, { title: '11월 회고', body: longBody, tags: ['회고'], claims: [], images: [], standard: std('tistory-blog-post') }));
  save(markManualPublication(state, C[0].id));
  // Add reservation states and a completed image using only synthetic records.
  save(createCampaign(state, { accounts, audience: '예약 진행 상황을 확인하는 운영자', sources: [src('src-d', '# 예약 상태별 작업\n예약 대기와 결과 불명확 상태를 함께 확인한다.')], projectName: 'Reservations' }));
  const D = state.jobs.filter(j => j.sources[0].id === 'src-d');
  for (const job of D) save(setDraft(state, job.id, { title: `${job.accountHandle} 예약 상태`, body: longBody, tags: ['예약'], claims: [], images: [], standard: std(`${job.channel || 'blog'}-post`) }));
  const scheduledAt = new Date(Math.ceil((Date.now() + 2 * 86400_000) / 600_000) * 600_000).toISOString();
  const expiresAt = new Date(Date.parse(scheduledAt) + 86400_000).toISOString();
  const imageDir = path.join(dir, 'next', 'images'); fs.mkdirSync(imageDir, { recursive: true });
  const fixtureImage = path.join(imageDir, 'synthetic-preview.png');
  fs.copyFileSync(path.join(repo, 'tests/fixtures/postgen-editor-test.png'), fixtureImage);
  save({ ...state, revision: state.revision + 1, jobs: state.jobs.map(job => {
    if (job.id === B[0].id) return { ...job, draft: { ...job.draft, imagePlanApproved: true, images: job.draft.images.map((image, index) => index === 0 ? { ...image, generatedPath: fixtureImage, check: { passed: true, reason: 'Synthetic fixture' } } : image) } };
    const index = D.findIndex(item => item.id === job.id);
    if (index < 0) return job;
    const status = ['registered', 'unknown', 'awaiting_registration'][index];
    return { ...job, status, approval: { at: new Date().toISOString() }, schedule: { at: scheduledAt, expiresAt }, registration: status === 'registered' ? { verified: true, accountHandle: job.accountHandle, publishAt: scheduledAt, remoteId: 'synthetic-reservation' } : status === 'unknown' ? { verified: false, reason: '합성 영수증을 확인할 수 없음' } : null };
  }) });
  launch = await startServer();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await guard(page);
  page.on('pageerror', e => console.log('PAGEERROR', e.message));
  await page.goto(launch);
  await page.locator('.campaign-card').first().waitFor();
  await page.waitForTimeout(800);
  await shot(page, '02-overview-default');
  await shot(page, '02b-overview-viewport', { fullPage: false });

  // 3) Campaign A: no drafts yet (draft generation screen)
  await page.locator('.campaign-card').filter({ hasText: 'Orca' }).first().click();
  await page.waitForTimeout(500);
  await page.locator('.channel-card').first().click();
  await page.waitForTimeout(500);
  await shot(page, '03-draft-generation-before');
  await page.getByText('글·이미지 편집 옵션').click();
  await shot(page, '03b-draft-generation-options-open');

  // 4) Campaign B: final review (naver with images, tistory with conflict + length, x without standard)
  await page.locator('.campaign-card').filter({ hasText: 'PostGen' }).first().click();
  await page.waitForTimeout(500);
  await page.locator('.channel-card').filter({ hasText: '네이버' }).click();
  await shot(page, '04-final-review-naver-images');
  await page.locator('.channel-card').filter({ hasText: '티스토리' }).click();
  await shot(page, '05-final-review-tistory-conflict-length');
  const panel = page.locator('.publish-panel');
  if (await panel.count()) await panel.screenshot({ path: path.join(out, '05b-publish-panel-crop.png') });
  await page.locator('.channel-card').filter({ hasText: 'X' }).click();
  await shot(page, '06-final-review-x-no-standard');

  // 5) U-07: checkbox triggers network refresh?
  let stateCalls = 0; page.on('request', r => { if (r.url().includes('/api/state')) stateCalls++; });
  const boxes = page.locator('.channel-pick > input');
  await boxes.nth(0).check(); await boxes.nth(1).check(); await page.waitForTimeout(800);
  console.log('U07 /api/state calls after 2 checkbox clicks:', stateCalls);
  await shot(page, '07-channels-checked');

  // 6) Publish time dialog (batch) — tick conflict ack first so tistory is ready
  await page.locator('.channel-pick > input').nth(2).check();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: '선택 채널 발행' }).click();
  await page.waitForTimeout(800);
  await shot(page, '08-publish-time-dialog', { fullPage: false });
  const dlg = page.locator('dialog[open]');
  if (await dlg.count()) await dlg.first().screenshot({ path: path.join(out, '08b-publish-time-dialog-crop.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await shot(page, '08c-after-dialog-cancel', { fullPage: false });

  // 7) Error / disabled reason: click publish on naver (missing images)
  await page.locator('.channel-card').filter({ hasText: '네이버' }).click();
  await page.waitForTimeout(300);
  const pub = page.getByRole('button', { name: '발행', exact: true });
  console.log('naver publish disabled:', await pub.isDisabled(), 'title:', await pub.getAttribute('title'));
  await pub.click({ force: true }).catch(() => {});
  await page.waitForTimeout(500);
  await shot(page, '09-error-missing-images', { fullPage: false });

  // 8) Campaign C: manual published + U-10
  await page.locator('.campaign-card').filter({ hasText: '11월 회고' }).first().click();
  await page.waitForTimeout(400);
  await page.locator('.channel-card').first().click();
  await shot(page, '10-manual-published');

  // 9) Channel settings dialog
  await page.locator('.page-tab[data-target="settings"]').click();
  await page.locator('#channel-settings-open').click();
  await page.waitForTimeout(400);
  await shot(page, '11-channel-settings-dialog', { fullPage: false });
  await page.locator('#channel-settings-cancel').click();

  // 10) Management (settings) open
  await page.waitForTimeout(500);
  await shot(page, '12-management-open');

  // 11) Activity panel
  await page.locator('#activity-fab').click();
  await page.waitForTimeout(400);
  await shot(page, '13-activity-panel', { fullPage: false });
  await page.locator('#activity-fab').click();

  // New workflow pages and the states missing from the original critique.
  await page.locator('.page-tab[data-target="inbox"]').click();
  await shot(page, '17-inbox-page', { fullPage: false });
  await page.locator('.page-tab[data-target="source"]').click();
  await shot(page, '18-new-source-page', { fullPage: false });
  await page.locator('.page-tab[data-target="schedule"]').click();
  await shot(page, '19-schedule-page', { fullPage: false });
  for (const [index, name] of ['registered', 'unknown', 'awaiting-registration'].entries()) {
    const target = new URL(page.url()); const hash = new URLSearchParams(target.hash.slice(1));
    hash.set('job', D[index].id); hash.set('page', 'review'); target.hash = hash.toString();
    await page.goto(target.href);
    await page.reload();
    await page.locator('.job').waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, `20-${name}`);
  }
  const imageTarget = new URL(page.url()); const imageHash = new URLSearchParams(imageTarget.hash.slice(1));
  imageHash.set('job', B[0].id); imageHash.set('page', 'review'); imageTarget.hash = imageHash.toString();
  await page.goto(imageTarget.href);
  await page.reload();
  await page.locator('.image-preview').waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, '21-generated-image');

  // 12) Responsive
  await page.setViewportSize({ width: 1024, height: 800 });
  await shot(page, '14-tablet-1024');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, '15-mobile-390');
  // 13) wide
  await page.setViewportSize({ width: 1920, height: 1080 });
  await shot(page, '16-wide-1920', { fullPage: false });
} catch (e) { console.error('FAIL', e); process.exitCode = 1; }
finally {
  if (browser) await browser.close();
  if (child) child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
