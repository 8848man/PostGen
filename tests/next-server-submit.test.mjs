import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadState, saveState, setDraft, approveDraft, scheduleJob, startPreparation, reviewPreparation, beginScheduleSubmission } from '../next/core.mjs';

test('post-submit adapter failure becomes unknown, and restart recovers interrupted submission', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-submit-'));
  let child;
  async function start() {
    child = spawn(process.execPath, ['--import', pathToFileURL(path.resolve('tests/fake-submit-loader.mjs')).href, path.resolve('next/server.mjs')], { env: { ...process.env, POSTGEN_DATA_DIR: dir, POSTGEN_NEXT_DIR: path.join(dir, 'next') }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const launch = await Promise.race([
      new Promise((resolve, reject) => { let output = ''; child.stdout.on('data', part => { output += part; if (output.includes('\n')) resolve(output.trim()); }); child.once('error', reject); child.once('exit', code => reject(new Error(`Server exited: ${code}`))); }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Server did not start')), 10_000))
    ]);
    const address = new URL(launch);
    const token = new URLSearchParams(address.hash.slice(1)).get('token');
    return async (route, value, expectedStatus = 200) => {
      const response = await fetch(`${address.origin}${route}`, { method: value ? 'POST' : 'GET', headers: { 'x-postgen-token': token, ...(value ? { 'Content-Type': 'application/json', Origin: address.origin } : {}) }, body: value ? JSON.stringify(value) : undefined });
      const data = await response.json();
      assert.equal(response.status, expectedStatus, `${route}: ${data.error}`);
      return data;
    };
  }
  async function stop() { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
  try {
    let api = await start();
    const account = (await api('/api/account', { channel: 'naver', handle: 'submit-test', defaultGoal: 'inform' })).registry.accounts[0];
    const created = (await api('/api/job', { accountIds: [account.id], audience: 'reader', model: 'codex', sources: [{ type: 'text', text: 'source' }] })).state;
    const id = created.jobs[0].id;
    const file = path.join(dir, 'next', 'jobs.json');
    let state = loadState(file);
    state = setDraft(state, id, { title: 'Title', body: 'Body', claims: [], images: [], standard: { set: 'naver-blog-post', sha256: 'a'.repeat(64) } });
    state = approveDraft(state, id);
    const at = new Date(Math.ceil((Date.now() + 86_400_000) / 600_000) * 600_000).toISOString();
    state = scheduleJob(state, id, at);
    state = startPreparation(state, id);
    state = reviewPreparation(state, id, { editorUrl: 'https://blog.naver.com/submit-test', visibleAccount: 'submit-test', title: 'Title', body: 'Body' });
    state.revision = created.revision + 1;
    saveState(state, created.revision, file);
    const failed = await api('/api/registration/browser', { jobId: id, sessionId: 'fake' });
    assert.equal(failed.state.jobs[0].status, 'unknown');
    assert.equal(failed.state.jobs[0].submission.outcome, 'unknown');
    assert.match(failed.state.jobs[0].automationError.message, /failed after submit/);
    assert.equal(loadState(file).jobs[0].status, 'unknown');

    const publication = await api('/api/publication', { jobId: id, publication: { postUrl: 'not-a-public-url' } }, 400);
    assert.match(publication.error, /Scheduled publication time has not passed/);
    assert.equal(loadState(file).jobs[0].automationError.step, 'publication-verify');
    assert.match(loadState(file).jobs[0].automationError.message, /Scheduled publication time has not passed/);

    state = loadState(file);
    const before = state.revision;
    state = { ...state, jobs: state.jobs.map(job => job.id === id ? { ...job, status: 'ready_to_register' } : job) };
    state = beginScheduleSubmission(state, id);
    state.revision = before + 1;
    saveState(state, before, file);
    await stop();
    api = await start();
    const recovered = (await api('/api/state')).state.jobs[0];
    assert.equal(recovered.status, 'unknown');
    assert.equal(recovered.submission.reason, 'interrupted');
    assert.equal(loadState(file).jobs[0].status, 'unknown');
  } finally {
    if (child?.exitCode === null) await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
