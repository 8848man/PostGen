// Reproducible local UI traversal benchmark. Measures selection through draft visibility,
// excluding AI generation and external publication, against the pre-layout base commit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { addAccount, emptyRegistry, saveRegistry } from '../skill/postgen/scripts/account-registry.mjs';
import { createCampaign, emptyState, saveState, setDraft } from '../next/core.mjs';

const baseline = '011a61e';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-three-pane-benchmark-'));
process.env.POSTGEN_DATA_DIR = dir;
process.env.POSTGEN_NEXT_DIR = path.join(dir, 'next');
const env = { ...process.env, POSTGEN_DATA_DIR: dir, POSTGEN_NEXT_DIR: path.join(dir, 'next') };
let child;
let browser;
try {
  const registry = addAccount(emptyRegistry(), { channel: 'naver', handle: 'benchmark', defaultGoal: 'explain' });
  saveRegistry(registry, 0);
  const source = { id: 'benchmark-source', type: 'text', ref: 'benchmark', text: '한 편의 검토용 원본입니다.', capturedAt: new Date().toISOString() };
  let state = createCampaign(emptyState(), { accounts: registry.accounts.map(account => ({ id: account.id, handle: account.handle, goal: account.defaultGoal })), audience: '독자', sources: [source] });
  saveState(state, 0);
  state = setDraft(state, state.jobs[0].id, { title: '검토용 글', body: '검토용 본문', claims: [], images: [], standard: { set: 'naver-blog-post', sha256: 'a'.repeat(64) } });
  saveState(state, 1);
  child = spawn(process.execPath, [path.resolve('next/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const url = await Promise.race([
    new Promise((resolve, reject) => { let output = ''; child.stdout.on('data', part => { output += part; if (output.includes('\n')) resolve(output.trim()); }); child.on('error', reject); child.on('exit', code => reject(new Error(`Server exited: ${code}`))); }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Server did not start')), 10_000))
  ]);
  const landing = new URL(url);
  const landingParams = new URLSearchParams(landing.hash.slice(1)); landingParams.set('page', 'inbox'); landing.hash = landingParams.toString();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const version of ['before', 'after']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    if (version === 'before') for (const file of ['app.js', 'style.css']) {
      const body = execFileSync('git', ['show', `${baseline}:next/web/${file}`], { encoding: 'utf8' });
      await page.route(`**/${file}`, route => route.fulfill({ status: 200, contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript', body }));
    }
    const samples = [];
    for (let run = 0; run < 5; run++) {
      await page.goto(landing.href);
      await page.getByRole('button', { name: '작업함', exact: true }).click();
      await page.locator('.campaign-card').waitFor();
      const headings = [await page.locator('#page-heading').innerText()];
      const start = performance.now();
      await page.locator('.campaign-card').first().click();
      await page.locator('.channel-card').first().waitFor();
      headings.push(await page.locator('#page-heading').innerText());
      await page.locator('.channel-card').first().click();
      await page.locator('#jobs').getByText('검토용 본문').waitFor();
      headings.push(await page.locator('#page-heading').innerText());
      const milliseconds = Math.round(performance.now() - start);
      const pageMoves = headings.slice(1).filter((heading, index) => heading !== headings[index]).length;
      samples.push({ milliseconds, pageMoves });
    }
    const times = samples.map(item => item.milliseconds).sort((a, b) => a - b);
    assert.equal(new Set(samples.map(item => item.pageMoves)).size, 1);
    process.stdout.write(`${version} (${version === 'before' ? baseline : 'working tree'}): median ${times[2]} ms; page moves ${samples[0].pageMoves}; samples ${times.join(', ')} ms\n`);
    await page.close();
  }
} finally {
  if (browser) await browser.close();
  if (child) child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
