import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { addAccount, emptyRegistry, saveRegistry } from '../skill/postgen/scripts/account-registry.mjs';
import { createCampaign, emptyState, saveState } from '../next/core.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-selection-notice-'));
process.env.POSTGEN_DATA_DIR = dir;
let browser, child;
try {
  const registry = addAccount(emptyRegistry(), { channel: 'naver', handle: 'notice-smoke', defaultGoal: 'explain' });
  saveRegistry(registry, 0);
  const accounts = registry.accounts.map(account => ({ id: account.id, handle: account.handle, goal: account.defaultGoal }));
  let state = createCampaign(emptyState(), { accounts, audience: 'reader', sources: [{ id: 's1', type: 'text', ref: 'user', text: 'First source' }] });
  state = createCampaign(state, { accounts, audience: 'reader', sources: [{ id: 's2', type: 'text', ref: 'user', text: 'Second source' }] });
  state.jobs[0].plannedPublishAt = new Date(Math.ceil((Date.now() + 86_400_000) / 600_000) * 600_000).toISOString();
  state.revision = 1;
  saveState(state, 0);

  child = spawn(process.execPath, [path.resolve('next/server.mjs')], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const launch = await Promise.race([
    new Promise((resolve, reject) => { let output = ''; child.stdout.on('data', part => { output += part; if (output.includes('\n')) resolve(output.trim()); }); child.on('error', reject); child.on('exit', code => reject(new Error(`Server exited: ${code}`))); }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Server did not start')), 10_000))
  ]);
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/login-status', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ statuses: [] }) }));
  await page.goto(launch);

  const clearsNotice = async card => {
    await page.locator('#message').evaluate(element => { element.textContent = 'Previous action notice'; });
    await card.click();
    assert.equal(await page.locator('#message').textContent(), '');
  };
  await clearsNotice(page.locator('#campaigns .campaign-card').last());
  await page.getByRole('button', { name: '원본 상세', exact: true }).click();
  await clearsNotice(page.locator('#channel-jobs .channel-card').first());
  await page.getByRole('button', { name: '작업함', exact: true }).click();
  await clearsNotice(page.locator('#schedule-list .schedule-card').first());
  assert.deepEqual(errors, []);
  console.log('Selection notice smoke passed: source, channel post, and schedule card clear prior notice');
} finally {
  await browser?.close();
  child?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
