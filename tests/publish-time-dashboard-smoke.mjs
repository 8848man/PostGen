import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { addAccount, emptyRegistry, saveRegistry } from '../skill/postgen/scripts/account-registry.mjs';
import { createCampaign, emptyState, saveState, setDraft } from '../next/core.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-publish-time-'));
process.env.POSTGEN_DATA_DIR = dir;
let browser, child;
try {
  let registry = emptyRegistry();
  for (const channel of ['naver', 'tistory', 'x', 'reddit']) {
    const revision = registry.revision;
    registry = addAccount(registry, { channel, handle: `${channel}-smoke`, defaultGoal: 'explain' });
    saveRegistry(registry, revision);
  }
  const accounts = registry.accounts.map(account => ({ id: account.id, handle: account.handle, goal: account.defaultGoal }));
  let state = createCampaign(emptyState(), { accounts, audience: 'reader', sources: [{ id: 'source', type: 'text', ref: 'user', text: 'Source text' }] });
  for (const job of state.jobs.filter(item => item.accountHandle !== 'reddit-smoke')) state = setDraft(state, job.id, { title: `Draft ${job.accountHandle}`, body: 'A complete paragraph', claims: [], images: [], standard: { set: 'blog', sha256: 'a'.repeat(64) } });
  state.revision = 1;
  saveState(state, 0);
  child = spawn(process.execPath, [path.resolve('next/server.mjs')], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const launch = await Promise.race([
    new Promise((resolve, reject) => { let output = ''; child.stdout.on('data', part => { output += part; if (output.includes('\n')) resolve(output.trim()); }); child.on('error', reject); child.on('exit', code => reject(new Error(`Server exited: ${code}`))); }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Server did not start')), 10_000))
  ]);
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  await page.route('**/api/activity', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ activities: [] }) }));
  await page.route('**/api/publish-reservation', route => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Test stops before editor preparation' }) }));
  await page.goto(launch);
  await page.locator('#channel-jobs .channel-pick').first().waitFor();
  await page.locator('#channel-settings-open').click();
  await page.locator('[name="publishTime:naver"]').fill('14:20');
  await page.locator('#channel-settings-form button[type="submit"]').click();
  await page.locator('.channel-bulk label input').check();
  await page.getByRole('button', { name: '선택 채널 발행' }).click();
  const dialog = page.getByRole('dialog', { name: '발행 시각 선택' });
  await dialog.waitFor();
  assert.match(await dialog.textContent(), /레딧.*발행할 초안이 아닙니다/);
  assert.match(await dialog.textContent(), /작성 창만 채움/);
  assert.equal(await dialog.getByRole('textbox', { name: '네이버 블로그 naver-smoke 발행 시각' }).inputValue().then(value => value.slice(-5)), '14:20');
  await dialog.getByRole('checkbox', { name: '일괄 발행' }).check();
  const bulk = dialog.getByRole('textbox', { name: '일괄 발행 시각' });
  const tomorrow = new Date(Date.now() + 24 * 60 * 60_000); tomorrow.setHours(16, 30, 0, 0);
  const pad = value => String(value).padStart(2, '0');
  const chosenBatchTime = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T16:30`;
  await bulk.fill(chosenBatchTime);
  await dialog.getByRole('button', { name: '발행 시작' }).click();
  await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('일부 채널 발행에 실패'));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'next', 'jobs.json'), 'utf8'));
  assert.equal(saved.jobs.filter(job => ['naver-smoke', 'tistory-smoke'].includes(job.accountHandle) && job.plannedPublishAt?.endsWith('Z')).length, 2);
  assert.equal(saved.jobs.find(job => job.accountHandle === 'x-smoke').plannedPublishAt, undefined);
  await page.reload();
  await page.locator('.channel-publish-time').first().waitFor();
  assert.equal(await page.locator('.channel-publish-time').count(), 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'next', 'settings.json'), 'utf8')).publishTimes.naver, '14:20');
  assert.equal(await page.evaluate(() => localStorage.getItem('postgen:last-batch-publish-time')), chosenBatchTime);
  await page.locator('.channel-bulk label input').check();
  await page.locator('.channel-bulk button').last().click();
  const rememberedDialog = page.locator('dialog.publish-time-dialog');
  assert.equal(await rememberedDialog.locator('input[aria-label="일괄 발행 시각"]').inputValue(), chosenBatchTime);
  assert.equal((await rememberedDialog.locator('input[aria-label$="발행 시각"]').nth(1).inputValue()).slice(-5), '16:30');
  await rememberedDialog.locator('button[type="button"]').last().click();
  await page.evaluate(() => localStorage.setItem('postgen:last-batch-publish-time', '2020-01-01T16:30'));
  await page.locator('.channel-bulk button').last().click();
  const rolledDialog = page.locator('dialog.publish-time-dialog');
  assert.equal(await rolledDialog.locator('input[aria-label="일괄 발행 시각"]').inputValue(), chosenBatchTime);
  await rolledDialog.locator('button[type="button"]').last().click();
  await page.locator('#channel-settings-open').click();
  await page.getByRole('switch', { name: '발행 시각 자동 배정 (기본 꺼짐)' }).check();
  await page.locator('#channel-settings-form button[type="submit"]').click();
  await page.locator('#channel-settings').waitFor({ state: 'hidden' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'next', 'settings.json'), 'utf8')).autoSchedule.enabled, true);
  await page.waitForFunction(() => cache?.settings?.autoSchedule?.enabled === true);
  await page.locator('.channel-bulk label input').check();
  await page.getByRole('button', { name: '선택 채널 발행' }).click();
  const autoDialog = page.getByRole('dialog', { name: '발행 시각 선택' });
  await autoDialog.getByRole('checkbox', { name: '자동 배정' }).check();
  await autoDialog.getByText(/사람이 정한 기존 시각/).waitFor();
  assert.match(await autoDialog.textContent(), /사람이 정한 기존 시각/);
  await autoDialog.getByRole('button', { name: '취소' }).click();
  await page.route('**/api/auto-schedule/preview', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '미리보기 서비스에 연결할 수 없습니다.' }) }));
  await page.getByRole('button', { name: '선택 채널 발행' }).click();
  const failedDialog = page.getByRole('dialog', { name: '발행 시각 선택' });
  await failedDialog.getByRole('checkbox', { name: '자동 배정' }).check();
  await failedDialog.getByRole('alert').getByText('미리보기 서비스에 연결할 수 없습니다.').waitFor();
  assert.equal(await failedDialog.getByRole('checkbox', { name: '자동 배정' }).isChecked(), false);
  await failedDialog.getByRole('button', { name: '취소' }).click();
  console.log('Publish time dashboard smoke passed: defaults, batch selection, exclusions, social channel, saved cards');
} finally {
  await browser?.close();
  child?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
