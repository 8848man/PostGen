#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assetsStandardConfig } from '../next/assets-standard.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reviewMarker = 'class="review-workspace"';
const hasCurrentReviewScreen = root => {
  const page = path.join(root, 'next', 'web', 'index.html');
  const ui = path.join(root, 'next', 'web', 'app.js');
  const server = path.join(root, 'next', 'server.mjs');
  return fs.existsSync(page) && fs.existsSync(ui) && fs.existsSync(server)
    && fs.readFileSync(page, 'utf8').includes(reviewMarker)
    && fs.readFileSync(ui, 'utf8').includes('/api/approve')
    && fs.readFileSync(server, 'utf8').includes('/api/schedule');
};

export function resolveAppRoot(root = projectRoot) {
  if (hasCurrentReviewScreen(root)) return root;
  throw new Error('현재 검토 화면 파일을 찾지 못했습니다. PostGen 저장소를 최신 기본 브랜치로 갱신한 뒤 다시 실행하세요.');
}

export function resolveDataDir(env = process.env, home = os.homedir()) {
  if (env.POSTGEN_DATA_DIR) return path.resolve(env.POSTGEN_DATA_DIR);
  const priorChromeData = path.join(home, 'Documents', 'ChatGPT', 'new_sample', 'postgen-data');
  if (fs.existsSync(path.join(priorChromeData, 'account-registry.json')) && fs.existsSync(path.join(priorChromeData, 'next', 'jobs.json'))) return priorChromeData;
  return null;
}

export function checkoutLag(root = projectRoot, runGit = spawnSync) {
  const result = runGit('git', ['-C', root, 'rev-list', '--count', 'HEAD..origin/master'], {
    encoding: 'utf8', windowsHide: true, timeout: 3000
  });
  if (result.status !== 0) return 0;
  const count = Number(result.stdout.trim());
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

export function fetchOrigin(root = projectRoot, runGit = spawnSync, files = fs, now = () => new Date()) {
  const gitPath = name => {
    try {
      const result = runGit('git', ['-C', root, 'rev-parse', '--git-path', name], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
      return result.status === 0 && result.stdout.trim() ? path.resolve(root, result.stdout.trim()) : null;
    } catch { return null; }
  };
  const marker = gitPath('postgen-last-fetch');
  let lastFetchAt = null;
  if (marker) {
    try { lastFetchAt = files.readFileSync(marker, 'utf8').trim() || null; } catch {}
  }
  if (!lastFetchAt) {
    const fetchHead = gitPath('FETCH_HEAD');
    try { if (fetchHead) lastFetchAt = files.statSync(fetchHead).mtime.toISOString(); } catch {}
  }
  try {
    const result = runGit('git', ['-C', root, 'fetch', '--quiet', 'origin'], {
      encoding: 'utf8', windowsHide: true, timeout: 8000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    });
    if (result.status !== 0) return { ok: false, lastFetchAt };
    if (marker) {
      try { files.writeFileSync(marker, now().toISOString()); } catch {}
    }
    return { ok: true, lastFetchAt };
  } catch { return { ok: false, lastFetchAt }; }
}

export function openReviewInPostingChrome(url, { home = os.homedir(), files = fs, launch = spawn, platform = process.platform } = {}) {
  if (platform !== 'win32') { console.error('위 검토 화면 주소를 브라우저에서 여세요.'); return null; }
  const shortcut = path.join(home, 'Desktop', '포스팅용 크롬.lnk');
  if (!files.existsSync(shortcut)) { console.error(`바탕화면에서 '포스팅용 크롬' 바로가기를 찾지 못했습니다: ${shortcut}. 위 검토 화면 주소를 브라우저에 붙여 넣으세요. 예약 등록을 하려면 next/README.md의 '포스팅용 크롬 연결'을 따라 바로가기를 준비하세요.`); return null; }
  const quote = value => `'${value.replaceAll("'", "''")}'`;
  const browser = launch('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath ${quote(shortcut)} -ArgumentList ${quote(url)} -WindowStyle Normal`], { stdio: 'ignore', windowsHide: true });
  browser.on('error', error => console.error(`포스팅용 크롬을 열지 못했습니다: ${error.message}. 위 검토 화면 주소를 브라우저에 붙여 넣으세요.`));
  browser.on('exit', code => { if (code) console.error(`포스팅용 크롬을 열지 못했습니다(종료 코드 ${code}). 위 검토 화면 주소를 브라우저에 붙여 넣으세요.`); });
  browser.unref();
  return browser;
}

export function startReview({ noBrowser = false, root = projectRoot, env = process.env } = {}) {
  const appRoot = resolveAppRoot(root);
  const fetch = fetchOrigin(appRoot);
  if (!fetch.ok) console.warn(`원격 코드 확인에 실패했습니다. 지금은 로컬 코드를 사용합니다. 마지막 확인: ${fetch.lastFetchAt || '확인 불가'}. 인터넷 연결을 확인한 뒤 다시 실행하세요.`);
  const behind = checkoutLag(appRoot);
  if (behind) console.warn(`PostGen 코드가 origin/master보다 ${behind}개 커밋 뒤에 있습니다. 최신 검토 화면을 쓰려면 이 작업 폴더를 갱신하세요.`);
  const dataDir = resolveDataDir(env);
  const cli = assetsStandardConfig(env, appRoot).cli;
  const childEnv = { ...env, ...(dataDir ? { POSTGEN_DATA_DIR: dataDir } : {}), ...(cli ? { POSTGEN_ASSETS_CLI: cli } : {}), POSTGEN_BROWSER_CDP_ENDPOINT: 'http://127.0.0.1:9333' };
  const server = spawn(process.execPath, [path.join(appRoot, 'next', 'server.mjs')], { cwd: appRoot, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let buffer = '';
  let opened = false;
  console.log(`PostGen 코드 폴더: ${appRoot}`);
  console.log(`PostGen 데이터 폴더: ${dataDir || '기본 사용자 데이터 폴더'}`);
  server.stdout.on('data', part => {
    if (opened) return;
    buffer += part.toString('utf8');
    const newline = buffer.indexOf('\n');
    if (newline < 0) return;
    const url = buffer.slice(0, newline).trim();
    if (!/^http:\/\/127\.0\.0\.1:\d+\/#token=[A-Za-z0-9_-]+$/.test(url)) { console.error(`검토 화면 주소를 확인할 수 없습니다: ${url}. 서버 출력을 확인한 뒤 다시 실행하세요.`); server.kill(); return; }
    opened = true;
    console.log(`검토 화면: ${url}`);
    console.log('PostGen을 사용하는 동안 이 창을 열어 두세요. 종료하려면 Ctrl+C를 누르세요.');
    if (noBrowser) return;
    openReviewInPostingChrome(url);
  });
  server.stderr.on('data', part => process.stderr.write(part));
  server.on('error', error => { console.error(`PostGen 서버를 시작하지 못했습니다: ${error.message}. Node.js 설치와 npm install 실행 여부를 확인하세요.`); process.exitCode = 1; });
  server.on('exit', code => { if (!opened) console.error(`검토 화면이 열리기 전에 PostGen 서버가 종료됐습니다(종료 코드 ${code}). 위 오류를 확인하고 README.md의 '첫 실행 문제 해결'을 참고하세요.`); if (code && code !== 0) process.exitCode = code; });
  process.on('SIGINT', () => server.kill());
  process.on('SIGTERM', () => server.kill());
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { startReview({ noBrowser: process.argv.includes('--no-browser') }); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
