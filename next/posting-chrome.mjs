import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const endpoint = 'http://127.0.0.1:9333';
let managed = null;
let owner = null;
let attachedOwner = null;

export function chromeExecutable(env = process.env) {
  const candidates = [env.POSTGEN_POSTING_CHROME_EXE, path.join(env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe')];
  const found = candidates.find(candidate => candidate && fs.existsSync(candidate));
  if (!found) throw new Error('Chrome 실행 파일을 찾지 못했습니다. POSTGEN_POSTING_CHROME_EXE를 설정하세요.');
  return found;
}

async function portOpen(fetchVersion = fetch) {
  try { await fetchVersion(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1000) }); return true; }
  catch { return false; }
}

export async function startPostingChrome(jobId, { env = process.env, launch = spawn, isPortOpen = portOpen } = {}) {
  if (managed?.exitCode !== null && managed) { managed = null; owner = null; }
  if (attachedOwner && attachedOwner !== jobId) throw new Error('다른 예약 등록 작업이 포스팅용 크롬을 사용 중입니다. 먼저 그 작업을 마치세요.');
  if (managed && owner !== jobId) throw new Error('다른 예약 등록 작업이 포스팅용 크롬을 사용 중입니다. 먼저 그 작업을 마치세요.');
  if (managed && await isPortOpen()) return;
  if (managed) await stopPostingChrome(jobId);
  if (await isPortOpen()) { attachedOwner = jobId; return; }
  attachedOwner = null;
  const executable = chromeExecutable(env);
  const profile = env.POSTGEN_POSTING_CHROME_PROFILE || 'D:\\chrome-posting';
  const child = launch(executable, [`--user-data-dir=${profile}`, '--remote-debugging-port=9333', '--remote-debugging-address=127.0.0.1', '--no-first-run'], { stdio: 'ignore', windowsHide: true });
  let launchError = null;
  child.on('error', error => { launchError = error; });
  managed = child;
  owner = jobId;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await isPortOpen()) return;
    if (launchError || child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  managed = null;
  owner = null;
  if (!launchError && child.exitCode === null) child.kill();
  throw new Error(`포스팅용 크롬이 9333 포트를 열지 못했습니다. 같은 프로필의 기존 창을 닫고 다시 시도하세요.${launchError ? ` ${launchError.message}` : ''}`);
}

export async function stopPostingChrome(jobId, { connect, isPortOpen = portOpen } = {}) {
  if (attachedOwner === jobId) { attachedOwner = null; return; }
  if (owner !== jobId) return;
  const child = managed;
  if (!child) return;
  managed = null;
  owner = null;
  if (child.exitCode !== null) return;
  try {
    const { chromium } = await import('playwright-core');
    const browser = await (connect || chromium.connectOverCDP.bind(chromium))(endpoint, { timeout: 3000 });
    await browser.newBrowserCDPSession().then(session => session.send('Browser.close'));
    for (let attempt = 0; attempt < 10 && await isPortOpen(); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    if (await isPortOpen() && child.exitCode === null) child.kill();
  } catch {
    // Only the Chrome process started by this server is eligible for fallback termination.
    if (child.exitCode === null) child.kill();
  }
}

export async function stopManagedPostingChrome() {
  if (owner) await stopPostingChrome(owner);
}
