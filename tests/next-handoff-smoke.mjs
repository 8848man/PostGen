import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { addAccount, emptyRegistry, saveRegistry } from '../skill/postgen/scripts/account-registry.mjs';
import { createJob, emptyState, saveState } from '../next/core.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-handoff-smoke-'));
const previousDataDir = process.env.POSTGEN_DATA_DIR;
process.env.POSTGEN_DATA_DIR = dir;
const env = { ...process.env, POSTGEN_DATA_DIR: dir, POSTGEN_ASSETS_CLI: '' };
let child, browser;
try {
  const registry = addAccount(emptyRegistry(), { channel: 'x', handle: 'handoff-test', defaultGoal: '정보 전달' });
  saveRegistry(registry, 0);
  const account = registry.accounts[0];
  const state = createJob(emptyState(), { accountId: account.id, accountHandle: account.handle, audience: '독자', goal: account.defaultGoal,
    sources: [{ id: 'S1', type: 'text', ref: 'test', text: '확인된 사실' }] });
  saveState(state, 0);
  const jobId = state.jobs[0].id;
  child = spawn(process.execPath, [path.resolve('next/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const launch = await Promise.race([
    new Promise((resolve, reject) => { let output = ''; child.stdout.on('data', chunk => { output += chunk; if (output.includes('\n')) resolve(output.trim()); }); child.on('error', reject); child.on('exit', code => reject(new Error(`Server exited: ${code}`))); }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Server did not start')), 10_000))
  ]);
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  await page.goto(`${launch}&job=${jobId}&page=review`);
  await page.getByRole('button', { name: 'AI 앱으로 넘기기', exact: true }).click();
  const prompt = page.getByRole('textbox', { name: 'AI 앱에 보낼 요청' });
  await prompt.waitFor();
  assert.match(await prompt.inputValue(), /확인된 사실/);
  const plan = { angle: '사실 정리', keyClaims: [{ text: '확인된 사실', sourceIds: ['S1'] }], conflicts: [] };
  const draft = { title: '사실 정리', tags: ['사실'], body: '확인된 사실', headings: [], claims: [{ text: '확인된 사실', sourceIds: ['S1'] }], images: [{ id: 'I1', afterParagraph: 1, description: '한 장의 사실 그림', kind: 'illustration' }], diagnostics: [] };
  await page.getByRole('textbox', { name: 'AI 앱 결과' }).fill(`\`\`\`json\n${JSON.stringify({ plan, draft })}\n\`\`\``);
  await page.getByRole('button', { name: '③ 결과 가져오기' }).click();
  await page.getByText('결과를 가져왔습니다', { exact: false }).waitFor();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'next', 'jobs.json'), 'utf8')).jobs[0];
  assert.equal(saved.status, 'draft');
  assert.equal(saved.draft.body, '확인된 사실');
  await page.getByText('글·이미지 편집 옵션', { exact: true }).click();
  await page.getByRole('button', { name: '이미지 제안 승인' }).click();
  await page.getByRole('dialog', { name: '이미지 제안 승인' }).getByRole('button', { name: '확인' }).click();
  await page.getByRole('button', { name: '이미지 AI 앱으로 넘기기' }).click();
  await page.getByLabel('AI 앱에서 저장한 그림 파일').setInputFiles(path.resolve('tests/fixtures/postgen-editor-test.png'));
  await page.getByRole('button', { name: '이 그림 확인·연결' }).waitFor();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '이 그림 확인·연결' }).click();
  await page.getByText('검수한 그림을 글에 연결했습니다.', { exact: true }).waitFor();
  const complete = JSON.parse(fs.readFileSync(path.join(dir, 'next', 'jobs.json'), 'utf8')).jobs[0];
  assert.ok(complete.draft.images[0].generatedPath);
  console.log('Handoff smoke passed: request, draft, image import and review without Codex or Assets Manager');
} finally {
  await browser?.close();
  child?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
  if (previousDataDir === undefined) delete process.env.POSTGEN_DATA_DIR; else process.env.POSTGEN_DATA_DIR = previousDataDir;
}
