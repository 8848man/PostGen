// Pre-publication inspection in the posting Chrome. Never reserves or publishes.
// Usage: node scripts/inspect-naver-tag-panel.mjs <job ID> <loopback CDP URL>
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from './open-review.mjs';
import { enterNaverTags, naverTagItems } from '../next/browser-adapter.mjs';

const [jobId, endpoint] = process.argv.slice(2);
if (!/^[a-f0-9-]{36}$/.test(jobId || '') || !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(endpoint || '')) {
  throw new Error('Expected a job ID and loopback Chrome debugging URL');
}
const dataRoot = resolveDataDir();
if (!dataRoot) throw new Error('Review screen data folder unavailable');
const { jobs } = JSON.parse(fs.readFileSync(path.join(dataRoot, 'next', 'jobs.json'), 'utf8'));
const job = jobs.find(item => item.id === jobId);
if (!job || job.status !== 'draft' || !job.draft?.tags?.length) throw new Error('A Naver draft with approved tags is required');
const handle = job.accountHandle;
const tagLine = job.draft.body.split(/\r?\n/)[0];
if (tagLine !== job.draft.tags.map(tag => `#${tag}`).join(' ')) throw new Error('Draft first line differs from approved tags');
const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true, isLocal: true });
const context = browser.contexts()[0];
if (!context) throw new Error('Posting Chrome context is unavailable');
const page = await context.newPage();
try {
  await page.goto(`https://blog.naver.com/${handle}?Redirect=Write&`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const frame = page.frameLocator('iframe#mainFrame');
  await frame.locator('.se-title-text .se-text-paragraph').waitFor({ state: 'visible', timeout: 30_000 });
  if (await frame.locator('.se-popup-alert-confirm').filter({ hasText: '작성 중인 글이 있습니다' }).isVisible().catch(() => false)) throw new Error('Editor offers an existing autosaved draft; leaving it untouched');
  const body = frame.locator('.se-component[data-a11y-title="본문"] .se-text-paragraph').first();
  if ((await body.innerText()).trim()) throw new Error('Editor contains existing body; leaving it untouched');
  await body.click();
  await page.keyboard.insertText(tagLine);
  await page.keyboard.press('Enter');
  const button = frame.getByRole('button', { name: '발행', exact: true }).first();
  await button.click();
  const afterBodyTagLine = await naverTagItems(frame);
  let inputError = null;
  try { await enterNaverTags(frame, page, job.draft.tags); }
  catch (error) { inputError = error.message; }
  const afterTagInput = await naverTagItems(frame);
  await page.waitForTimeout(1000);
  const beforeFinalClick = await naverTagItems(frame);
  const controls = await frame.locator('[class*="tag"]').evaluateAll(elements => elements.map(element => ({
    tag: element.tagName.toLowerCase(), className: element.className,
    ownText: [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent.trim()).filter(Boolean),
    buttons: [...element.querySelectorAll('button, [role="button"]')].map(button => ({ className: button.className, label: button.getAttribute('aria-label') || button.textContent.trim() }))
  })));
  const inputs = await frame.locator('input').evaluateAll(elements => elements.map(element => ({ className: element.className, placeholder: element.placeholder })).filter(item => item.placeholder.includes('태그') || item.className.includes('tag')));
  process.stdout.write(JSON.stringify({ jobId, approved: job.draft.tags, afterBodyTagLine, afterTagInput, beforeFinalClick, inputError, controls, inputs }, null, 2) + '\n');
} finally {
  await page.close();
  await browser.close();
}
