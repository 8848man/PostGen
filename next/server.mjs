import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, resolveAccount, addAccount, addSample, approveSample, setDefaultSample, setSampleBasis, addStyleImage, setStyleImageActive, addAsset, saveRegistry, setPostingUrl } from '../skill/postgen/scripts/account-registry.mjs';
import { postingUrlFor, validatePostingUrl, loginUrlFor, checkLoginStatus, openInPostingBrowser } from './posting-accounts.mjs';
import { createActivityLog, TRACKED_ROUTES } from './activity.mjs';
import { discover } from '../skill/postgen/scripts/collect.mjs';
import { collectSelected } from './sources.mjs';
import { republishJob, createCampaign, recordModelUsage, setDraftEvaluation, loadState, saveState, acquireDraftLock, releaseDraftLock, setDraft, approveImagePlan, setTextProvider, setImageProvider, setImagePosition, removeImageSuggestion, attachGeneratedImage, recordImageCandidate, recordImageGenerationFailure, recordReplacementCandidate, confirmImageCandidate, discardImageCandidate, acceptImageCheck, approveDraft, reviewDraft, cancelApproval, scheduleJob, rescheduleExpired, refreshDue, startPreparation, reviewPreparation, approveEditorChanges, beginScheduleSubmission, markScheduleUnknown, confirmPlatformSchedule, confirmUnknownSchedule, recordPublication, declineImplicitPublication, recordAutomationError, markManualPublication, unmarkManualPublication, cancelJob, retryPublication, pruneOldSources, restoreRetainedSources, archiveStaleCampaigns, setCampaignArchived } from './core.mjs';
import { evaluateDraft } from './evaluate.mjs';
import { assetsStandardConfig, loadAssetsStandard, standardTask } from './assets-standard.mjs';
import { normalizeUsage, summarizeUsage, describeUsage } from './usage.mjs';
import { analyzeSample } from './sample-analysis.mjs';
import { importAsset, importGeneratedImage, importHandoffPng, importStyleImageBytes, previewGeneratedImage, discardGeneratedImage } from './images.mjs';
import { cleanPastedSample, localTraits } from './sample-basis.mjs';
import { styleImageRequest } from './style-image-request.mjs';
import { runImageAttempts } from './host-image-flow.mjs';
import { loadConnectors, registerConnector, inspectConnector, approveConnector } from './connectors.mjs';
import { readConnectedSource, prepareWithMcp, registerScheduledWithMcp, tagsNeedBrowser } from './mcp-client.mjs';
import { openEditor, resumeEditorSession, readEditorSession, submitPlatformReservation, recheckPlatformReservation } from './browser-adapter.mjs';
import { startPostingChrome, stopPostingChrome, stopManagedPostingChrome } from './posting-chrome.mjs';
import { loadSettings, updateSettings, channelEnabled } from './settings.mjs';
import { setPlannedPublishTime, undoAutoSchedule } from './core.mjs';
import { planAutoSchedule } from './auto-schedule.mjs';
import { codexModelOptions } from './codex-models.mjs';
import { generateJobDraft } from './draft-job.mjs';
import { prepareHandoffRequest, acceptHandoffResult, textProvider } from './provider-ports.mjs';
import { prepareReferenceFolder, openReferenceFolder, removeReferenceFolder } from './handoff-references.mjs';
import { isSocialChannel, SOCIAL_CHANNELS } from '../skill/postgen/scripts/channel-rules.mjs';
import { averageImageMs, recordImageDuration } from './image-timing.mjs';
import { recommendedSetup } from './recommended-setup.mjs';
import { redactSensitiveText } from './redact.mjs';
import { resolveCodexBinary } from '../skill/postgen/scripts/codex-client.mjs';
import { enqueueSource, removeQueuedSource, queueView, dueDryRunAccounts, claimDryRunSlot, finishDryRunSlot, nextSlotAt, liveAutoPublishEnabled, dueHeldJobs, holdAutoJob, recordAutoFailure } from './auto-publish.mjs';
import { recordFeedback, eligibleFeedback, loadRuleProposals, saveRuleProposals, proposeRules, approveRuleProposal } from './rule-proposals.mjs';
import { createMobileDevice, listMobileDevices, revokeMobileDevice, sendN8nNotice } from './mobile-access.mjs';
import { startMobileServer } from './mobile-server.mjs';

const webRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const token = crypto.randomBytes(24).toString('base64url');
const notified = new Set();
const staticFiles = new Map([['/', ['index.html', 'text/html; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8']], ['/account-handle.js', ['account-handle.js', 'text/javascript; charset=utf-8']], ['/style.css', ['style.css', 'text/css; charset=utf-8']]]);
let origin = '';
let dryRunBusy = false;
let heldRunBusy = false;
const proposalBusy = new Set();
const mobileNotified = new Set();
let mobileServer = null;
function notifyMobile(event, job, reason, action) {
  sendN8nNotice({ event, account: job.accountHandle, slot: job.autoPublish?.slotAt, reason, action }).catch(error => process.stderr.write(`n8n notice failed: ${error.message}\n`));
}

function notifyDryRun(body) {
  if (process.platform !== 'win32') return;
  const title = liveAutoPublishEnabled(loadSettings()) ? 'PostGen 자동 발행' : 'PostGen 자동 발행 드라이런';
  const notification = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-File', path.join(path.dirname(fileURLToPath(import.meta.url)), 'notify.ps1'), '-Title', title, '-Body', body], { windowsHide: true, detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  notification.stdin.end(`${origin}/#token=${token}\n`); notification.unref();
}

async function runDryRunSlot(now = new Date()) {
  if (dryRunBusy) return;
  const settings = loadSettings();
  const live = liveAutoPublishEnabled(settings);
  if ((!settings.autoPublish.dryRun && !live) || settings.autoPublish.modelTransfer?.service !== 'codex' || settings.autoPublish.modelTransfer.scope !== 'queued-sources' || !settings.autoImageCheck) return;
  const registry = loadRegistry(), accounts = dueDryRunAccounts(now, settings, registry).filter(account => !live || settings.autoPublish.liveApproval.accountId === account.id);
  if (!accounts.length) return;
  dryRunBusy = true;
  try {
    const claim = claimDryRunSlot(now, accounts.map(item => item.id));
    if (!claim) return;
    if (!claim.entry) { notifyDryRun('대기 원문이 없어 이번 슬롯을 건너뛰었습니다.'); return; }
    const { entry, accountIds } = claim;
    try {
      const allAccounts = registry.accounts.filter(account => channelEnabled(settings, account.channel));
      const state = mutateState(current => createCampaign(current, { accounts: allAccounts.map(account => ({ id: account.id, handle: account.handle, goal: account.defaultGoal })), audience: entry.audience, sources: [entry.source], model: 'codex', imageProvider: 'codex', projectName: entry.projectName }));
      const campaignId = state.jobs.at(-1).campaignId;
      const jobs = state.jobs.filter(job => job.campaignId === campaignId && accountIds.includes(job.accountId));
      const jobIds = [];
      for (const job of jobs) {
        const target = nextSlotAt(now, settings.autoPublish.accounts[job.accountId].slots);
        try {
          if (live && (settings.autoPublish.accounts[job.accountId].slots.length !== 1 || !loadState().jobs.some(item => item.accountId === job.accountId && item.registration?.verified))) throw new Error('실계정 예약 확인과 하루 1슬롯 설정이 필요합니다.');
          await generateJobDraft(job.id, { provider: 'codex' });
          mutateState(current => approveImagePlan(current, job.id));
          const draft = loadState().jobs.find(item => item.id === job.id)?.draft;
          if (!draft?.standard?.sha256 || draft.lengthCheck?.below || !draft.images.length || draft.images.some(image => !image.description) || (live && !draft.tags?.length)) throw new Error('표준·분량·이미지 장면·네이버 태그 검사를 통과하지 못했습니다.');
          for (const image of draft.images) {
            await generateOneImage(job.id, image.id);
            const candidate = loadState().jobs.find(item => item.id === job.id)?.draft?.images.find(item => item.id === image.id);
            if (candidate?.pendingCheck?.passed !== true) throw new Error('이미지 자동 시각 점검을 통과하지 못했습니다.');
            mutateState(current => confirmImageCandidate(current, job.id, image.id, candidate.pendingPath));
          }
          mutateState(current => {
            const next = structuredClone(current), item = next.jobs.find(value => value.id === job.id);
            if (item.diagnostics.some(value => ['source_conflict', 'standard_conflict', 'length_below_standard'].includes(value.code))) throw new Error('출처·지침·분량 충돌이 있습니다.');
            if (live && (!liveAutoPublishEnabled(loadSettings()) || loadSettings().autoPublish.accounts[job.accountId]?.enabled !== true)) throw new Error('자동 발행 설정이 변경됐습니다.');
            const approved = approveDraft(next, job.id, { channel: 'naver' });
            const saved = approved.jobs.find(value => value.id === job.id);
            if (!live) { saved.status = 'draft'; saved.approval = null; }
            else saved.approval.source = 'auto-publish';
            saved.autoPublish = { slotAt: target, holdUntil: new Date(Date.parse(target) - 60 * 60_000).toISOString(), source: 'auto-publish', dryRun: !live, checks: ['standard', 'length', 'sources', 'images', 'approval'] };
            return approved;
          });
          jobIds.push(job.id);
          notifyDryRun(live ? `${job.accountHandle}: 자동 검사 통과. 보류 창이 열렸습니다.` : `${job.accountHandle}: 드라이런 검사 통과. 이 슬롯이었다면 예약 등록 대상입니다.`);
        } catch (error) {
          const reason = String(error.message || error).slice(0, 300);
          mutateState(current => { const next = structuredClone(current), item = next.jobs.find(value => value.id === job.id); item.autoPublish = { slotAt: target, source: 'auto-publish', dryRun: !live, blocked: { reason } }; return next; });
          if (live) recordLiveFailure(job, reason);
          if (!live) notifyDryRun(`${job.accountHandle}: 자동 발행 보류. 검토 화면에서 확인하세요.`);
        }
      }
      finishDryRunSlot(entry.id, { jobIds });
    } catch (error) { finishDryRunSlot(entry.id, { reason: String(error.message || error).slice(0, 300) }); throw error; }
  } finally { dryRunBusy = false; }
}

function recordLiveFailure(job, reason) {
  mutateState(current => recordAutoFailure(current, job.id, reason));
  const settings = loadSettings(), account = settings.autoPublish.accounts[job.accountId];
  if (!account) return;
  const failures = (account.consecutiveFailures || 0) + 1;
  updateSettings({ autoPublish: { accounts: { [job.accountId]: { ...account, consecutiveFailures: failures, ...(failures >= 2 ? { enabled: false, disabledReason: String(reason).slice(0, 300) } : {}) } } } });
  notifyDryRun(`${job.accountHandle}: 자동 예약 실패. 검토 화면에서 확인하세요.`);
  notifyMobile('failure', job, '자동 예약 실패', 'PC 검토 화면 확인');
}

async function runHeldJobs(now = new Date()) {
  if (heldRunBusy) return;
  const settings = loadSettings();
  const jobs = dueHeldJobs(loadState(), settings, now);
  if (!jobs.length) return;
  heldRunBusy = true;
  try {
    for (const job of jobs) {
      try {
        const account = loadRegistry().accounts.find(item => item.id === job.accountId);
        if (!account || account.channel !== 'naver') throw new Error('Automatic registration account is unavailable');
        if (job.status === 'approved') mutateState(current => {
          const next = scheduleJob(current, job.id, job.autoPublish.slotAt, new Date(), { channel: 'naver' });
          next.jobs.find(item => item.id === job.id).schedule.source = 'auto-publish';
          return next;
        });
        // A failed preparation can be tried once more, but a submission with an
        // uncertain result is never retried: it could create a duplicate post.
        for (let attempt = 0; attempt < 2; attempt++) {
          let submitted = false;
          try {
            if (loadState().jobs.find(item => item.id === job.id).status === 'awaiting_registration') mutateState(current => startPreparation(current, job.id));
            const current = loadState().jobs.find(item => item.id === job.id);
            const managedChrome = process.env.POSTGEN_BROWSER_CDP_ENDPOINT === 'http://127.0.0.1:9333';
            if (managedChrome) await startPostingChrome(job.id);
            const opened = await openEditor({ ...current, channel: 'naver' }, editorUrlFor(account));
            if (opened.loginRequired) throw new Error('로그인 확인이 필요합니다.');
            mutateState(state => reviewPreparation(state, job.id, opened.editor));
            const prepared = loadState().jobs.find(item => item.id === job.id);
            if (prepared.status !== 'ready_to_register') throw new Error('편집기 내용이 승인된 초안과 달라 사람 확인이 필요합니다.');
            const beforeSubmit = loadSettings();
            if (!liveAutoPublishEnabled(beforeSubmit) || beforeSubmit.autoPublish.accounts[job.accountId]?.enabled !== true || beforeSubmit.autoPublish.liveApproval.accountId !== job.accountId) throw new Error('자동 발행 설정이 변경됐습니다.');
            const result = await submitPlatformReservation(opened.sessionId, { ...prepared, channel: 'naver' }, async () => { mutateState(state => beginScheduleSubmission(state, job.id)); submitted = true; });
            if (!submitted) throw new Error('Platform submission did not start');
            if (!result.verified) { mutateState(state => markScheduleUnknown(state, job.id, result.reason || 'Reservation not verified')); throw new Error('예약 결과가 불명확하여 재시도하지 않습니다.'); }
            mutateState(state => confirmPlatformSchedule(state, job.id, result));
            const latest = loadSettings().autoPublish.accounts[job.accountId];
            updateSettings({ autoPublish: { accounts: { [job.accountId]: { ...latest, consecutiveFailures: 0, disabledReason: null } } } });
            notifyDryRun(`${job.accountHandle}: 플랫폼 예약이 확인됐습니다.`);
            break;
          } catch (error) {
            const current = loadState().jobs.find(item => item.id === job.id);
            if (submitted && current.status === 'submitting') mutateState(state => markScheduleUnknown(state, job.id, error.message || String(error)));
            if (attempt === 0 && !submitted && ['awaiting_registration', 'preparing'].includes(current.status)) continue;
            recordLiveFailure(job, error.message || String(error));
            break;
          } finally { await stopPostingChrome(job.id); }
        }
      } catch (error) { recordLiveFailure(job, error.message || String(error)); }
    }
  } finally { heldRunBusy = false; }
}

function json(res, code, value) {
  // Every handler answers through here, even after the page went away, so this closes the activity entry.
  if (res.activityId) { activity.finish(res.activityId, code >= 400 ? value?.error || `HTTP ${code}` : null); res.activityId = null; }
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(JSON.stringify(value));
}
function providerAvailability() {
  let codex = false;
  try { codex = !!resolveCodexBinary(); } catch { /* Optional CLI. */ }
  const claude = process.platform !== 'win32' || fs.existsSync(process.env.POSTGEN_CLAUDE_BIN || path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
  return { handoff: true, codex, claude };
}
async function inputJson(req) {
  let bytes = 0; const chunks = [];
  for await (const chunk of req) { bytes += chunk.length; if (bytes > 1_000_000) throw new Error('Request too large'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function mutateState(fn, options) {
  const current = loadState();
  const next = fn(current);
  next.revision = current.revision + 1;
  saveState(next, current.revision, undefined, options);
  return next;
}
function mutateRegistry(fn) {
  const current = loadRegistry();
  const next = fn(current);
  saveRegistry(next, current.revision);
  return next;
}
function statusState(recoverInterrupted = false, warnings = null) {
  const current = loadState(), due = refreshDue(current, new Date(), { recoverInterrupted });
  const pruned = archiveStaleCampaigns(pruneOldSources(due, loadSettings().retentionMonths));
  if (pruned.revision !== current.revision) {
    pruned.revision = current.revision + 1;
    try { saveState(pruned, current.revision); }
    catch (error) {
      if (!warnings) throw error;
      warnings.push(`State maintenance could not be saved: ${error.message}`);
      return current;
    }
  }
  return pruned;
}
// One Codex image for one suggestion: the standard's ImageGen request with its reference originals, then a candidate to review.
async function generateOneImage(jobId, imageId) {
  const job = loadState().jobs.find(item => item.id === jobId);
  const image = job?.draft?.images.find(item => item.id === imageId);
  if (job?.status !== 'draft' || job.imageProvider !== 'codex' || !job.draft.imagePlanApproved || !image || image.generatedPath || image.pendingPath) throw new Error('Codex image is not ready for generation');
  const settings = loadSettings();
  const remaining = settings.maxImageGenerations - (image.generationAttempts || 0);
  if (remaining <= 0) throw new Error('Image generation attempt limit reached');
  const asset = image.assetId ? loadRegistry().assets?.find(item => item.id === image.assetId && item.accountId === job.accountId) : null;
  if (image.assetId && !asset) throw new Error('Selected asset unavailable');
  const request = styleImageRequest(job.draft.standard, loadRegistry(), job, image);
  const startedAt = Date.now();
  let result;
  try { result = await runImageAttempts({ request, referencePaths: [...(request?.referencePaths || []), ...(asset ? [asset.storedPath] : [])], scene: image.description, model: settings.codexImageModel }, { remaining, autoCheck: settings.autoImageCheck }); }
  catch (error) {
    if (error.attempts?.length) mutateState(current => recordImageGenerationFailure(current, job.id, image.id, error.attempts));
    throw error;
  }
  recordImageDuration((Date.now() - startedAt) / Math.max(1, result.attempts.length));
  let state;
  try { state = mutateState(current => recordImageCandidate(current, job.id, image.id, result.storedPath, result.attempts)); }
  catch (error) { await discardGeneratedImage(result.storedPath); throw error; }
  return { state, result };
}
function editorUrlFor(account) {
  return postingUrlFor(account);
}
const activity = createActivityLog();
// What the activity panel names: the post title and, for image work, the image scene.
function activitySubject(input) {
  const jobId = typeof input?.jobId === 'string' ? input.jobId : null;
  const imageId = typeof input?.imageId === 'string' ? input.imageId : null;
  let title = null, detail = null;
  try {
    const job = jobId ? loadState().jobs.find(item => item.id === jobId) : null;
    title = job?.draft?.title || job?.plan?.angle || null;
    detail = imageId ? job?.draft?.images?.find(item => item.id === imageId)?.description?.slice(0, 80) || null : null;
  } catch {}
  return { jobId, imageId, title, detail };
}
function postingAccounts() {
  return loadRegistry().accounts.filter(account => ['naver', 'tistory', ...SOCIAL_CHANNELS].includes(account.channel)).map(account => {
    try { return { accountId: account.id, postingUrl: postingUrlFor(account), custom: Boolean(account.postingUrl) }; }
    catch (error) { return { accountId: account.id, postingUrl: null, custom: false, error: error.message }; }
  });
}
// Keep the failed step and reason on the job; the on-screen message disappears after a few seconds.
async function withAutomationRecord(jobId, step, action) {
  try { return await action(); }
  catch (error) {
    try { mutateState(current => recordAutomationError(current, jobId, { step, stage: error?.stage || step, message: error?.message || String(error) })); }
    catch (recordError) { process.stderr.write(`Automation error record failed: ${recordError.message}\n`); }
    throw error;
  }
}
function recordAutomationStop(jobId, step, stage, message) {
  return mutateState(current => recordAutomationError(current, jobId, { step, stage, message }));
}
async function registerBrowserReservation(jobId, sessionId) {
  const job = loadState().jobs.find(item => item.id === jobId);
  const account = loadRegistry().accounts.find(item => item.id === job?.accountId);
  if (job?.status !== 'ready_to_register' || !account) throw new Error('Approved editor content is not ready for reservation');
  let submitting = false;
  try {
    const result = await submitPlatformReservation(sessionId, { ...job, channel: account.channel }, async () => {
      mutateState(current => beginScheduleSubmission(current, jobId));
      submitting = true;
    });
    if (!submitting) throw new Error('Platform submission did not start');
    const state = result.verified ? mutateState(current => confirmPlatformSchedule(current, jobId, result)) : mutateState(current => recordAutomationError(markScheduleUnknown(current, jobId, result.reason), jobId, { step: 'registration', stage: '예약 결과 확인', message: result.reason }));
    return { result, state };
  } catch (error) {
    const failure = { step: 'registration', stage: error?.stage || 'registration', message: error?.message || String(error) };
    if (!submitting) return { result: { verified: false, reason: String(failure.message).slice(0,300), notSubmitted: true }, state: mutateState(current => recordAutomationError(current, jobId, failure)) };
    const state = mutateState(current => recordAutomationError(markScheduleUnknown(current, jobId, failure.message), jobId, failure));
    return { result: { verified: false, reason: String(error.message).slice(0,300) }, state };
  } finally {
    await stopPostingChrome(jobId);
  }
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== origin.slice(7)) return json(res, 403, { error: 'Invalid host' });
    const url = new URL(req.url, origin);
    if (req.method === 'GET' && staticFiles.has(url.pathname)) {
      const [file, type] = staticFiles.get(url.pathname);
      res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'", 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(fs.readFileSync(path.join(webRoot, file))); return;
    }
    if (req.headers['x-postgen-token'] !== token) return json(res, 403, { error: 'Unauthorized' });
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const warnings = [];
      const state = statusState(false, warnings);
      const ruleProposals = loadRuleProposals().proposals;
      const feedbackReady = Object.fromEntries(loadRegistry().accounts.map(account => { const item = eligibleFeedback(state, account.id, ruleProposals); return [account.id, { count: item.jobs.length, ready: item.ready }]; }));
      return json(res, 200, { state, warnings, registry: loadRegistry(), standardConfigured: Boolean(assetsStandardConfig().cli && fs.existsSync(assetsStandardConfig().cli)), connectors: loadConnectors(), settings: loadSettings(), autoPublishQueue: queueView(), ruleProposals, feedbackReady, codexModels: codexModelOptions(loadSettings().codexImageModel), providers: providerAvailability(), postingAccounts: postingAccounts() });
    }
    if (req.method === 'GET' && url.pathname === '/api/recommended-setup') return json(res, 200, await recommendedSetup(loadConnectors()));
    if (req.method === 'GET' && url.pathname === '/api/discover') return json(res, 200, discover(url.searchParams.get('workspace') || process.cwd(), { query: url.searchParams.get('query') || '' }));
    if (req.method === 'GET' && url.pathname === '/api/activity') return json(res, 200, { activities: activity.list(), averageImageMs: averageImageMs() });
    if (req.method === 'GET' && url.pathname === '/api/mobile/devices') return json(res, 200, { devices: listMobileDevices() });
    if (req.method !== 'POST' || req.headers.origin !== origin) return json(res, 404, { error: 'Not found' });
    if (url.pathname === '/api/style-image/upload') {
      if (req.headers['content-type'] !== 'application/octet-stream') throw new Error('이미지 파일이 필요합니다.');
      const accountId = url.searchParams.get('accountId'), kind = url.searchParams.get('kind'), rights = url.searchParams.get('rights');
      const extension = path.extname(url.searchParams.get('name') || '').toLowerCase();
      const before = loadRegistry();
      if (!before.accounts.some(item => item.id === accountId) || !['illustration', 'chart'].includes(kind) || !['owned', 'public_style'].includes(rights)) throw new Error('스타일 이미지 입력이 올바르지 않습니다.');
      if ((before.styleImages || []).filter(item => item.accountId === accountId && item.kind === kind && item.active).length >= 3) throw new Error('종류별 스타일 이미지는 3장까지입니다.');
      let size = 0; const chunks = [];
      for await (const chunk of req) { size += chunk.length; if (size > 15_000_000) throw new Error('15MB 이하 이미지만 넣어 주세요.'); chunks.push(chunk); }
      const stored = await importStyleImageBytes(Buffer.concat(chunks), extension);
      try { return json(res, 200, { registry: mutateRegistry(current => addStyleImage(current, { accountId, kind, rights, ...stored })) }); }
      catch (error) { await discardGeneratedImage(stored.storedPath); throw error; }
    }
    if (url.pathname === '/api/handoff/image/accept') {
      if (req.headers['content-type'] !== 'image/png') throw new Error('PNG 그림만 받습니다.');
      const requestId = url.searchParams.get('requestId');
      const before = loadState();
      const job = before.jobs.find(item => Object.values(item.imageRequests || {}).some(request => request.id === requestId));
      const request = job && Object.values(job.imageRequests || {}).find(item => item.id === requestId);
      const image = job?.draft?.images.find(item => item.id === request?.imageId);
      if (!request || request.status !== 'open' || Date.parse(request.expiresAt) <= Date.now() || job.status !== 'draft' || job.imageProvider !== 'handoff' || !job.draft.imagePlanApproved || !image || image.pendingPath || image.generatedPath || request.draftRevision !== job.draft.revision) throw new Error('이미지 요청이 바뀌었습니다. 다시 복사해 주세요.');
      let size = 0; const chunks = [];
      for await (const chunk of req) { size += chunk.length; if (size > 15_000_000) throw new Error('그림은 15MB 이하여야 합니다.'); chunks.push(chunk); }
      const storedPath = await importHandoffPng(Buffer.concat(chunks));
      let state;
      try { state = mutateState(current => {
        const currentJob = current.jobs.find(item => item.id === job.id);
        const currentRequest = currentJob?.imageRequests?.[request.imageId];
        if (currentRequest?.id !== request.id || currentRequest.status !== 'open' || currentJob.draft.revision !== request.draftRevision) throw new Error('이미지 요청이 바뀌었습니다.');
        const next = recordImageCandidate(current, job.id, request.imageId, storedPath, [{ usage: { ...normalizeUsage('handoff', null), reason: 'handoff' }, imageUsage: { known: false, reason: 'handoff' }, check: null }]);
        next.jobs.find(item => item.id === job.id).imageRequests[request.imageId] = { ...request, status: 'completed', completedAt: new Date().toISOString() };
        return next;
      }); }
      catch (error) { await discardGeneratedImage(storedPath); throw error; }
      try { removeReferenceFolder(request.id); } catch (error) { process.stderr.write(`Reference folder cleanup failed: ${error.message}\n`); }
      return json(res, 200, { state });
    }
    const input = await inputJson(req);
    if (TRACKED_ROUTES[url.pathname]) res.activityId = activity.start({ route: url.pathname, label: TRACKED_ROUTES[url.pathname], ...activitySubject(input) });
    if (url.pathname === '/api/retention/restore') return json(res, 200, { state: mutateState(current => restoreRetainedSources(current, input.jobId)) });
    if (url.pathname === '/api/account') return json(res, 200, { registry: mutateRegistry(current => addAccount(current, input)) });
    if (url.pathname === '/api/account/posting-url') {
      const account = loadRegistry().accounts.find(item => item.id === input.accountId);
      if (!account) throw new Error('Unknown account');
      const postingUrl = String(input.postingUrl || '').trim() ? validatePostingUrl(account, input.postingUrl) : null;
      return json(res, 200, { registry: mutateRegistry(current => setPostingUrl(current, account.id, postingUrl)), postingAccounts: postingAccounts() });
    }
    if (url.pathname === '/api/login-status') { const settings = loadSettings(); return json(res, 200, { statuses: await checkLoginStatus(loadRegistry().accounts.filter(account => channelEnabled(settings, account.channel))) }); }
    if (url.pathname === '/api/login-open') {
      const account = loadRegistry().accounts.find(item => item.id === input.accountId);
      if (!account) throw new Error('Unknown account');
      // Logged in: open the posting page itself. Otherwise the login page, which returns to the posting page.
      const target = input.loggedIn ? postingUrlFor(account) : loginUrlFor(account);
      try { return json(res, 200, { ...(await openInPostingBrowser(target)), url: target }); }
      catch (error) { return json(res, 200, { opened: false, url: target, reason: error.message }); }
    }
    if (url.pathname === '/api/settings') {
      if (input.autoPublish?.modelTransfer !== undefined || input.autoPublish?.dryRun !== undefined || input.autoPublish?.liveApproval !== undefined) throw new Error('Model transfer approval and live publication have separate controls');
      const registry = loadRegistry();
      for (const [id, value] of Object.entries(input.autoPublish?.accounts || {})) {
        const account = registry.accounts.find(item => item.id === id);
        if (!account || account.channel !== 'naver') throw new Error('Only registered Naver accounts support automatic publication');
        if (value.enabled && (!account.defaultSampleId || !loadSettings().autoImageCheck)) throw new Error('승인된 대표 샘플과 이미지 자동 점검이 필요합니다.');
      }
      return json(res, 200, { settings: updateSettings(input) });
    }
    if (url.pathname === '/api/auto-publish/transfer-consent') {
      if (input.consent !== true) throw new Error('Explicit model transfer consent is required');
      return json(res, 200, { settings: updateSettings({ autoPublish: { modelTransfer: { service: 'codex', scope: 'queued-sources', approvedAt: new Date().toISOString() } } }) });
    }
    if (url.pathname === '/api/auto-publish/queue') {
      if (!Array.isArray(input.sources) || input.sources.length !== 1 || !['text', 'file'].includes(input.sources[0]?.type)) throw new Error('Queue one selected text or file source');
      const [source] = await collectSelected(input.sources);
      return json(res, 200, { entry: enqueueSource({ source, audience: input.audience, projectName: input.projectName }), queue: queueView() });
    }
    if (url.pathname === '/api/auto-publish/queue/remove') { removeQueuedSource(input.id); return json(res, 200, { queue: queueView() }); }
    if (url.pathname === '/api/mobile/device/create') return json(res, 200, createMobileDevice(input.name));
    if (url.pathname === '/api/mobile/device/revoke') return json(res, 200, { device: revokeMobileDevice(input.id) });
    if (url.pathname === '/api/auto-publish/hold') return json(res, 200, { state: mutateState(current => holdAutoJob(current, input.jobId, input.note || '')) });
    if (url.pathname === '/api/auto-publish/stop-account') {
      const settings = loadSettings(), account = settings.autoPublish.accounts[input.accountId];
      if (!account) throw new Error('Automatic publication account not found');
      return json(res, 200, { settings: updateSettings({ autoPublish: { accounts: { [input.accountId]: { ...account, enabled: false } } } }) });
    }
    if (url.pathname === '/api/auto-schedule/preview') {
      const settings = loadSettings();
      if (!settings.autoSchedule.enabled) throw new Error('발행 시각 자동 배정이 꺼져 있습니다.');
      return json(res, 200, planAutoSchedule(loadState(), loadRegistry(), settings, input.jobIds || [], new Date(), input.overrides || {}));
    }
    if (url.pathname === '/api/auto-schedule/commit') {
      const settings = loadSettings();
      if (!settings.autoSchedule.enabled || settings.revision !== input.settingsRevision) throw new Error('자동 배정 설정이 바뀌었습니다. 다시 미리 보세요.');
      const batchId = crypto.randomUUID();
      const state = mutateState(current => {
        if (current.revision !== input.stateRevision) throw new Error('작업이 바뀌었습니다. 자동 배정을 다시 미리 보세요.');
        const plan = planAutoSchedule(current, loadRegistry(), settings, input.jobIds || [], new Date(), input.overrides || {});
        if (plan.assignments.length !== input.assignments?.length || plan.assignments.some((entry, index) => entry.jobId !== input.assignments[index]?.jobId || entry.at !== input.assignments[index]?.at)) throw new Error('빈 슬롯이 바뀌었습니다. 자동 배정을 다시 미리 보세요.');
        let next = current;
        for (const entry of plan.assignments) next = setPlannedPublishTime(next, entry.jobId, entry.at, { backlog: entry.backlog, batchId });
        next.revision = current.revision + 1;
        return next;
      });
      return json(res, 200, { state, batchId });
    }
    if (url.pathname === '/api/auto-schedule/undo') return json(res, 200, { state: mutateState(current => { const next = undoAutoSchedule(current, input.batchId); next.revision = current.revision + 1; return next; }) });
    if (url.pathname === '/api/connector') return json(res, 200, { connectors: registerConnector(input) });
    if (url.pathname === '/api/connector/inspect') return json(res, 200, await inspectConnector(input.id));
    if (url.pathname === '/api/connector/approve') return json(res, 200, { connectors: approveConnector(input.id, input.fingerprint) });
    if (url.pathname === '/api/sample') return json(res, 200, { registry: mutateRegistry(current => addSample(current, input)) });
    if (url.pathname === '/api/sample/paste') {
      const cleaned = cleanPastedSample(input.text, input.original === true);
      const traits = localTraits(cleaned.text);
      const textSha256 = crypto.createHash('sha256').update(cleaned.text).digest('hex');
      const registry = mutateRegistry(current => addSample(current, { accountId: input.accountId, sourceType: 'text', sourceRef: cleaned.text, rights: input.owned === false ? 'public_style' : 'owned', origin: 'paste', basis: true, localTraits: traits, textSha256 }));
      return json(res, 200, { registry, traits, removed: cleaned.removed, truncated: cleaned.truncated });
    }
    if (url.pathname === '/api/sample/paste/preview') {
      const cleaned = cleanPastedSample(input.text, input.original === true);
      return json(res, 200, { ...cleaned, traits: localTraits(cleaned.text) });
    }
    if (url.pathname === '/api/sample/basis') return json(res, 200, { registry: mutateRegistry(current => setSampleBasis(current, input.sampleId, input.basis === true)) });
    if (url.pathname === '/api/style-image/active') return json(res, 200, { registry: mutateRegistry(current => setStyleImageActive(current, input.imageId, input.active === true)) });
    if (url.pathname === '/api/sample/analyze') return json(res, 200, { analysis: await analyzeSample(input) });
    if (url.pathname === '/api/sample/approve') return json(res, 200, { registry: mutateRegistry(current => approveSample(current, input.sampleId, input.rules)) });
    if (url.pathname === '/api/sample/default') return json(res, 200, { registry: mutateRegistry(current => setDefaultSample(current, input.accountId, input.sampleId)) });
    if (url.pathname === '/api/feedback') return json(res, 200, { state: mutateState(current => recordFeedback(current, input.jobId, input.rating, input.note)) });
    if (url.pathname === '/api/rule-proposals/generate') {
      const accountId = input.accountId;
      if (proposalBusy.has(accountId)) throw new Error('이 계정의 제안을 만드는 중입니다.');
      proposalBusy.add(accountId);
      try {
        const proposal = await proposeRules(loadState(), loadRegistry(), loadRuleProposals(), accountId);
        const current = loadRuleProposals();
        if (current.proposals.some(item => item.accountId === accountId && item.status === 'proposed')) throw new Error('이미 대기 중인 제안이 있습니다.');
        const fresh = eligibleFeedback(loadState(), accountId, current.proposals);
        if (!fresh.ready || proposal.evidence.some(entry => !fresh.jobs.some(job => job.id === entry.jobId && job.feedback.at === entry.feedbackAt))) throw new Error('평가가 바뀌었습니다. 다시 제안하세요.');
        current.proposals.push(proposal); saveRuleProposals(current);
        return json(res, 200, { proposal });
      } finally { proposalBusy.delete(accountId); }
    }
    if (url.pathname === '/api/rule-proposals/approve') {
      const current = loadRuleProposals();
      const proposal = current.proposals.find(item => item.id === input.proposalId);
      if (!proposal) throw new Error('제안을 찾을 수 없습니다.');
      const registry = loadRegistry();
      const existing = registry.samples.find(item => item.derivedFromProposalId === proposal.id);
      if (existing) {
        proposal.status = 'approved'; proposal.approvedAt = existing.updatedAt; proposal.sampleId = existing.id;
        saveRuleProposals(current);
        return json(res, 200, { registry, proposal });
      }
      const approved = approveRuleProposal(registry, loadState(), proposal, input.rules);
      saveRegistry(approved.registry, registry.revision);
      proposal.status = 'approved'; proposal.approvedAt = approved.approvedAt; proposal.sampleId = approved.sampleId;
      saveRuleProposals(current);
      return json(res, 200, { registry: approved.registry, proposal });
    }
    if (url.pathname === '/api/rule-proposals/reject') {
      const current = loadRuleProposals(), proposal = current.proposals.find(item => item.id === input.proposalId);
      if (proposal?.status !== 'proposed') throw new Error('검토 대기 제안이 아닙니다.');
      if (loadRegistry().samples.some(item => item.derivedFromProposalId === proposal.id)) throw new Error('이미 승인된 제안입니다. 새로고침하세요.');
      proposal.status = 'rejected'; proposal.rejectedAt = new Date().toISOString(); saveRuleProposals(current);
      return json(res, 200, { proposal });
    }
    if (url.pathname === '/api/asset') {
      if (!loadRegistry().accounts.some(account => account.id === input.accountId)) throw new Error('Unknown asset account');
      const storedPath = await importAsset(input.path);
      return json(res, 200, { registry: mutateRegistry(current => addAsset(current, { accountId: input.accountId, kind: input.kind, rights: input.rights, storedPath, features: input.features })) });
    }
    if (url.pathname === '/api/job') {
      const settings = loadSettings();
      const provider = input.model || settings.textProvider;
      const imageProvider = input.imageProvider || settings.imageProvider;
      if (!['handoff', 'codex', 'claude'].includes(provider)) throw new Error('지원하지 않는 글 제공자입니다.');
      if (!['handoff', 'manual', 'codex'].includes(imageProvider)) throw new Error('지원하지 않는 이미지 제공자입니다.');
      const available = providerAvailability();
      if (!available[provider] || imageProvider === 'codex' && !available.codex) throw new Error('선택한 제공자는 이 컴퓨터에서 사용할 수 없습니다.');
      const ids = Array.isArray(input.accountIds) ? input.accountIds : [input.accountId];
      const selected = ids.map(id => loadRegistry().accounts.find(item => item.id === id));
      if (!selected.length || selected.some(account => !account)) throw new Error('Select registered accounts');
      // Off channels (채널 설정) get no drafts for a new source.
      const accounts = selected.filter(account => channelEnabled(settings, account.channel));
      if (!accounts.length) throw new Error('All selected accounts are on channels turned off in channel settings');
      const sources = await collectSelected(input.sources, { workspace: input.workspace || process.cwd(), connectedReader: async spec => {
        const connector = loadConnectors().servers.find(item => item.id === spec.connectorId);
        if (!connector) throw new Error('Unknown connected source server');
        return readConnectedSource(connector, spec.toolName, spec.args || {});
      } });
      const state = mutateState(current => createCampaign(current, { accounts: accounts.map(account => ({ id: account.id, handle: account.handle, goal: account.defaultGoal })), audience: input.audience, sources, model: provider, imageProvider, projectName: input.projectName?.trim() || null }));
      return json(res, 200, { state });
    }
    if (url.pathname === '/api/handoff/request') {
      const current = loadState();
      const request = await prepareHandoffRequest(current, loadRegistry(), input.jobId, loadAssetsStandard, input.stage || null);
      if (current.jobs.find(job => job.id === input.jobId)?.providerRequest?.id !== request.id) {
        const next = structuredClone(current);
        next.jobs.find(job => job.id === input.jobId).providerRequest = request;
        next.revision = current.revision + 1;
        saveState(next, current.revision);
      }
      return json(res, 200, { request });
    }
    if (url.pathname === '/api/handoff/accept') {
      const current = loadState();
      const result = await acceptHandoffResult(current, loadRegistry(), input.requestId, input.text);
      result.state.revision = current.revision + 1;
      saveState(result.state, current.revision);
      return json(res, 200, result);
    }
    if (url.pathname === '/api/handoff/cancel') {
      const state = mutateState(current => {
        const next = structuredClone(current);
        const job = next.jobs.find(item => item.providerRequest?.id === input.requestId);
        if (!job || job.providerRequest.status !== 'open') throw new Error('열린 넘기기 요청을 찾지 못했습니다.');
        job.providerRequest.status = 'cancelled';
        return next;
      });
      return json(res, 200, { state });
    }
    if (url.pathname === '/api/handoff/image/request') {
      const current = loadState();
      const job = current.jobs.find(item => item.id === input.jobId);
      const image = job?.draft?.images.find(item => item.id === input.imageId);
      if (job?.status !== 'draft' || job.imageProvider !== 'handoff' || !job.draft.imagePlanApproved || !image || image.pendingPath || image.generatedPath) throw new Error('이미지 넘기기를 시작할 수 없습니다.');
      const existing = job.imageRequests?.[image.id];
      if (existing?.status === 'open' && existing.draftRevision === job.draft.revision && Date.parse(existing.expiresAt) > Date.now()) return json(res, 200, { request: existing });
      if (existing) { try { removeReferenceFolder(existing.id); } catch (error) { process.stderr.write(`Reference folder cleanup failed: ${error.message}\n`); } }
      const standard = styleImageRequest(job.draft.standard, loadRegistry(), job, image);
      const asset = image.assetId ? loadRegistry().assets?.find(item => item.id === image.assetId && item.accountId === job.accountId) : null;
      if (image.assetId && !asset) throw new Error('선택한 고정 외형 자산을 찾지 못했습니다.');
      const referencePaths = [...(standard?.referencePaths || []), ...(asset ? [asset.storedPath] : [])];
      if (new Set(referencePaths).size > 5) throw new Error('Image attachments exceed the five-image host limit');
      const id = crypto.randomUUID();
      const request = { id, jobId: job.id, imageId: image.id, provider: 'handoff', port: 'image', stage: 'image', status: 'open', draftRevision: job.draft.revision,
        prompt: redactSensitiveText(`${standard?.text || `본문 ${image.afterParagraph}번째 문단 뒤에 넣을 ${image.kind || 'illustration'} 그림 한 장을 만드세요. 장면: ${image.description}`}${asset ? '\n- 고정 외형 자산: 함께 첨부한 원본의 외형을 유지하세요.' : ''}\n\n완성된 그림 파일 한 장을 저장한 뒤 PostGen에 넣어 주세요.`),
        referencePaths, scope: { references: referencePaths.length },
        createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 14 * 86_400_000).toISOString() };
      const next = structuredClone(current);
      next.jobs.find(item => item.id === job.id).imageRequests = { ...(job.imageRequests || {}), [image.id]: request };
      next.revision = current.revision + 1;
      saveState(next, current.revision);
      return json(res, 200, { request });
    }
    if (url.pathname === '/api/handoff/image/open-references') {
      const current = loadState();
      const job = current.jobs.find(item => Object.values(item.imageRequests || {}).some(request => request.id === input.requestId));
      const request = job && Object.values(job.imageRequests || {}).find(item => item.id === input.requestId);
      if (!request || request.status !== 'open' || Date.parse(request.expiresAt) <= Date.now() || job.status !== 'draft' || job.imageProvider !== 'handoff' || !job.draft.imagePlanApproved || request.draftRevision !== job.draft.revision) throw new Error('이미지 요청이 바뀌었습니다. 다시 복사해 주세요.');
      const image = job.draft.images.find(item => item.id === request.imageId);
      if (!image || image.pendingPath || image.generatedPath) throw new Error('이미지 요청이 바뀌었습니다. 다시 복사해 주세요.');
      const folder = prepareReferenceFolder(request);
      await openReferenceFolder(folder);
      return json(res, 200, { opened: true });
    }
    if (url.pathname === '/api/generate') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      if (!job) throw new Error('작업을 찾지 못했습니다.');
      if (textProvider(job) === 'handoff') throw new Error('이 작업은 AI 앱으로 넘기기를 사용합니다.');
      if (input.provider && input.provider !== textProvider(job)) throw new Error('글 제공자가 바뀌었습니다. 새로고침하세요.');
      const { state, usageEntries } = await generateJobDraft(input.jobId, { provider: textProvider(job), model: input.model });
      const usage = summarizeUsage(usageEntries);
      return json(res, 200, { state, usage: { ...usage, text: describeUsage(usage) } });
    }
    if (url.pathname === '/api/evaluate') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      if (job?.status !== 'draft' || !job.draft?.standard?.sha256) throw new Error('Draft with applied standard is required for evaluation');
      if (textProvider(job) === 'handoff') throw new Error('AI 앱으로 넘기기 카드에서 평가 요청을 복사하세요.');
      const registry = loadRegistry(), account = registry.accounts.find(item => item.id === job.accountId);
      if (!account) throw new Error('Account no longer exists');
      const standard = await loadAssetsStandard({ channel: account.channel, task: standardTask(account.channel, job.plan?.angle || job.audience) });
      if (!standard || standard.sha256 !== job.draft.standard.sha256) throw new Error('Assets Manager standard changed; regenerate the draft before evaluation');
      const sample = resolveAccount(registry, account.channel, account.handle).sample;
      if (input.provider && input.provider !== textProvider(job)) throw new Error('글 제공자가 바뀌었습니다. 새로고침하세요.');
      const modelOptions = { provider: textProvider(job), model: input.model };
      const started = performance.now();
      let evaluated; try { evaluated = await evaluateDraft({ draft: job.draft, sample, audience: job.audience, goal: job.goal, sources: job.sources, standardChecks: standard.checks, standardText: standard.text, lengthRule: standard.length }, modelOptions); } catch (error) { mutateState(latest => recordModelUsage(latest, job.id, 'evaluation', error.usage, { durationMs: performance.now() - started })); throw error; }
      mutateState(latest => recordModelUsage(latest, job.id, 'evaluation', evaluated.usage, { durationMs: performance.now() - started }));
      const state = mutateState(latest => setDraftEvaluation(latest, job.id, evaluated.evaluation, { lengthRule: standard.length }));
      const usage = summarizeUsage([{ step: 'evaluation', usage: evaluated.usage }]);
      return json(res, 200, { state, usage: { ...usage, text: describeUsage(usage) } });
    }
    if (url.pathname === '/api/images/request') {
      // ImageGen request in the Assets Manager format: the standard's template with this position and scene,
      // plus absolute paths of the reference originals to attach in ChatGPT.
      const job = loadState().jobs.find(item => item.id === input.jobId);
      const image = job?.draft?.images.find(item => item.id === input.imageId);
      if (!image) throw new Error('Unknown image');
      return json(res, 200, { request: styleImageRequest(job.draft.standard, loadRegistry(), job, image) });
    }
    if (url.pathname === '/api/draft/lock') return json(res, 200, { lock: acquireDraftLock(input.jobId) });
    if (url.pathname === '/api/draft/unlock') return json(res, 200, { released: releaseDraftLock(input.jobId, input.token) });
    if (url.pathname === '/api/draft') {
      const existingJob = loadState().jobs.find(item => item.id === input.jobId);
      if (!existingJob) throw new Error('Unknown job');
      if (existingJob.status !== 'draft') throw new Error('Only an existing draft can be edited');
      if (existingJob.status === 'draft' && (!input.lockToken || !Number.isInteger(input.expectedDraftRevision))) throw new Error('Draft edit lock and revision required');
      const options = existingJob.status === 'draft' ? { draftLockToken: input.lockToken, expectedDraftRevision: input.expectedDraftRevision } : undefined;
      const account = loadRegistry().accounts.find(item => item.id === existingJob.accountId);
      if (!account) throw new Error('Account no longer exists');
      return json(res, 200, { state: mutateState(current => setDraft(current, input.jobId, { ...input.draft, standard: existingJob.draft?.standard || null, sampleBasis: existingJob.draft?.sampleBasis || null }, input.diagnostics || [], { channel: account.channel }), options) });
    }
    if (url.pathname === '/api/images/approve-plan') {
      if (input.assetId && !loadRegistry().assets?.some(asset => asset.id === input.assetId && asset.accountId === loadState().jobs.find(job => job.id === input.jobId)?.accountId)) throw new Error('Asset belongs to another account');
      return json(res, 200, { state: mutateState(current => approveImagePlan(current, input.jobId, input.assetId || null)) });
    }
    if (url.pathname === '/api/text/provider') {
      if (!providerAvailability()[input.provider]) throw new Error('이 컴퓨터에서 사용할 수 없는 글 제공자입니다.');
      return json(res, 200, { state: mutateState(current => setTextProvider(current, input.jobId, input.provider)) });
    }
    if (url.pathname === '/api/images/provider') {
      if (input.provider === 'codex' && !providerAvailability().codex) throw new Error('이 컴퓨터에서 Codex 이미지 제공자를 사용할 수 없습니다.');
      return json(res, 200, { state: mutateState(current => setImageProvider(current, input.jobId, input.provider)) });
    }
    if (url.pathname === '/api/images/position') return json(res, 200, { state: mutateState(current => setImagePosition(current, input.jobId, input.imageId, input.afterParagraph)) });
    if (url.pathname === '/api/images/remove') return json(res, 200, { state: mutateState(current => removeImageSuggestion(current, input.jobId, input.imageId)) });
    if (url.pathname === '/api/images/generate') {
      const { state, result } = await generateOneImage(input.jobId, input.imageId);
      const last = result.attempts.at(-1);
      return json(res, 200, { state, usage: last.usage, imageUsage: last.imageUsage, check: last.check, attempts: result.attempts.length });
    }
    if (url.pathname === '/api/images/generate-batch') {
      // Several channels at once: approve each plan for Codex, then make every missing image one after another.
      // One failing channel does not stop the others; the result lists what each channel got.
      const jobIds = Array.isArray(input.jobIds) ? [...new Set(input.jobIds.filter(id => typeof id === 'string'))] : [];
      if (!jobIds.length) throw new Error('Select channels for image generation');
      const plan = [];
      for (const jobId of jobIds) {
        const job = loadState().jobs.find(item => item.id === jobId);
        if (job?.status !== 'draft' || !job.draft) { plan.push({ jobId, images: [], error: 'Only drafts can generate images' }); continue; }
        try {
          if (job.imageProvider !== 'codex') mutateState(current => setImageProvider(current, jobId, 'codex'));
          if (!job.draft.imagePlanApproved) mutateState(current => approveImagePlan(current, jobId, null));
        } catch (error) { plan.push({ jobId, images: [], error: error.message }); continue; }
        plan.push({ jobId, images: job.draft.images.filter(image => !image.generatedPath && !image.pendingPath).map(image => image.id), error: null });
      }
      const total = plan.reduce((sum, entry) => sum + entry.images.length, 0);
      const results = plan.map(entry => ({ jobId: entry.jobId, generated: 0, requested: entry.images.length, error: entry.error }));
      let done = 0;
      for (const [index, entry] of plan.entries()) {
        for (const imageId of entry.images) {
          activity.progress(res.activityId, { done, total, detail: `이미지 ${done + 1}/${total} 생성 중` });
          try { await generateOneImage(entry.jobId, imageId); results[index].generated++; }
          catch (error) { results[index].error = [results[index].error, `${imageId}: ${error.message}`].filter(Boolean).join('; '); }
          done++;
        }
      }
      activity.progress(res.activityId, { done: total || 1, total: total || 1, detail: `이미지 ${results.reduce((sum, entry) => sum + entry.generated, 0)}/${total} 생성 완료` });
      return json(res, 200, { state: loadState(), results, total });
    }
    if (url.pathname === '/api/archive') return json(res, 200, { state: mutateState(current => setCampaignArchived(current, input.jobId, input.archived === true)) });
    if (url.pathname === '/api/images/regenerate') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      const image = job?.draft?.images.find(item => item.id === input.imageId);
      const previousPath = image?.pendingPath || image?.generatedPath;
      const instructions = input.instructions?.trim();
      if (job?.status !== 'draft' || job.imageProvider !== 'codex' || !job.draft.imagePlanApproved || !previousPath || previousPath !== input.previousPath) throw new Error('Image changed; preview it again');
      if (typeof instructions !== 'string' || !instructions || instructions.length > 2000) throw new Error('Enter image changes in 2,000 characters or less');
      const settings = loadSettings();
      const remaining = settings.maxImageGenerations - (image.generationAttempts || 0);
      if (remaining <= 0) throw new Error('Image generation attempt limit reached');
      const asset = image.assetId ? loadRegistry().assets?.find(item => item.id === image.assetId && item.accountId === job.accountId) : null;
      if (image.assetId && !asset) throw new Error('Selected asset unavailable');
      const request = styleImageRequest(job.draft.standard, loadRegistry(), job, image);
      const referencePaths = [...(request?.referencePaths || []), ...(asset ? [asset.storedPath] : [])];
      if (new Set([...referencePaths, previousPath]).size > 5) throw new Error('Image attachments exceed the five-image host limit');
      let result;
      try { result = await runImageAttempts({ request, referencePaths, scene: image.description, previousImagePath: previousPath, revisionInstructions: instructions, model: settings.codexImageModel }, { remaining, autoCheck: settings.autoImageCheck }); }
      catch (error) {
        if (error.attempts?.length) mutateState(current => recordImageGenerationFailure(current, job.id, image.id, error.attempts.map(attempt => ({ ...attempt, revisionInstructions: instructions }))));
        throw error;
      }
      let state;
      const attempts = result.attempts.map(attempt => ({ ...attempt, revisionInstructions: instructions }));
      try { state = mutateState(current => recordReplacementCandidate(current, job.id, image.id, previousPath, result.storedPath, attempts)); }
      catch (error) { await discardGeneratedImage(result.storedPath); throw error; }
      if (image.pendingPath && (image.generatedPath || image.previousPendingPath)) await discardGeneratedImage(image.pendingPath).catch(error => console.warn(`Superseded image cleanup failed: ${error.message}`));
      const last = result.attempts.at(-1);
      return json(res, 200, { state, usage: last.usage, imageUsage: last.imageUsage, check: last.check, attempts: result.attempts.length });
    }
    if (url.pathname === '/api/images/preview') {
      const image = loadState().jobs.find(item => item.id === input.jobId)?.draft?.images.find(item => item.id === input.imageId);
      const imagePath = image?.pendingPath || image?.generatedPath;
      if (!imagePath) throw new Error('No image to preview');
      return json(res, 200, { dataUrl: await previewGeneratedImage(imagePath) });
    }
    if (url.pathname === '/api/images/confirm') {
      if (input.reviewed !== true) throw new Error('Visual review is required before connecting an image');
      return json(res, 200, { state: mutateState(current => confirmImageCandidate(current, input.jobId, input.imageId, input.candidatePath)) });
    }
    if (url.pathname === '/api/images/discard') {
      const image = loadState().jobs.find(item => item.id === input.jobId)?.draft?.images.find(item => item.id === input.imageId);
      if (!image?.pendingPath) throw new Error('No image candidate to discard');
      const state = mutateState(current => discardImageCandidate(current, input.jobId, input.imageId, input.candidatePath));
      await discardGeneratedImage(image.pendingPath);
      return json(res, 200, { state });
    }
    if (url.pathname === '/api/images/import') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      const image = job?.draft?.images.find(item => item.id === input.imageId);
      if (job?.status !== 'draft' || !job.draft.imagePlanApproved || !image || image.generatedPath || image.pendingPath) throw new Error('Image is not ready for import; discard a pending candidate first');
      if (input.reviewed !== true) throw new Error('Review the generated image before importing it');
      const storedPath = await importGeneratedImage(input.path);
      const check = { passed: true, reason: '호스트 생성 이미지 사용자 시각 검수', attempts: 1 };
      const state = mutateState(current => attachGeneratedImage(current, job.id, image.id, storedPath, check));
      return json(res, 200, { state, usage: { ...normalizeUsage(job.model, null), subscriptionReason: '호스트 이미지 작업 사용량을 전달받지 못했습니다.' }, check });
    }
    if (url.pathname === '/api/images/accept-check') return json(res, 200, { state: mutateState(current => acceptImageCheck(current, input.jobId, input.imageId)) });
    if (url.pathname === '/api/approve') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      const channel = loadRegistry().accounts.find(item => item.id === job?.accountId)?.channel || null;
      return json(res, 200, { state: mutateState(current => approveDraft(current, input.jobId, { conflictAcknowledged: input.conflictAcknowledged === true, standardUnverifiedAcknowledged: input.standardUnverifiedAcknowledged === true, channel })) });
    }
    if (url.pathname === '/api/draft/review') return json(res, 200, { state: mutateState(current => reviewDraft(current, input.jobId, input.decision, input.note)) });
    if (url.pathname === '/api/approval/cancel') return json(res, 200, { state: mutateState(current => cancelApproval(current, input.jobId, { decision: input.decision, note: input.note })) });
    if (url.pathname === '/api/schedule') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      if (job?.status === 'approved' && job.autoPublish?.source === 'auto-publish' && !job.autoPublish.dryRun) throw new Error('자동 발행 글은 보류 창 이후 서버가 예약합니다. 보류하려면 보류 버튼을 사용하세요.');
      const channel = loadRegistry().accounts.find(item => item.id === job?.accountId)?.channel || null;
      return json(res, 200, { state: mutateState(current => scheduleJob(current, input.jobId, input.at, new Date(), { channel })) });
    }
    if (url.pathname === '/api/planned-publish-time') return json(res, 200, { state: mutateState(current => setPlannedPublishTime(current, input.jobId, input.at)) });
    if (url.pathname === '/api/reschedule') return json(res, 200, { state: mutateState(current => rescheduleExpired(current, input.jobId, input.at, { factsAndLinksReviewed: input.factsAndLinksReviewed === true })) });
    if (url.pathname === '/api/start') return json(res, 200, { state: mutateState(current => startPreparation(current, input.jobId)) });
    if (url.pathname === '/api/prepare-mcp') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      if (job?.status !== 'preparing') throw new Error('Job is not preparing');
      const account = loadRegistry().accounts.find(item => item.id === job.accountId);
      if (tagsNeedBrowser(account?.channel, job.draft.tags)) throw new Error('Blog posts with tags require browser preparation');
      const connector = loadConnectors().servers.find(item => item.id === input.connectorId);
      if (!connector) throw new Error('Unknown MCP connector');
      return json(res, 200, { result: await prepareWithMcp(connector, input.toolName, job) });
    }
    if (url.pathname === '/api/prepare-browser') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      return await withAutomationRecord(input.jobId, 'prepare-browser', async () => {
        const account = loadRegistry().accounts.find(item => item.id === job?.accountId);
        if (job?.status !== 'preparing' || !account) throw new Error('Job is not preparing');
        const managedChrome = process.env.POSTGEN_BROWSER_CDP_ENDPOINT === 'http://127.0.0.1:9333';
        if (managedChrome) await startPostingChrome(job.id);
        let result;
        try { result = await openEditor({ ...job, channel: account.channel }, input.editorUrl || editorUrlFor(account), input.mapping || null); }
        catch (error) { if (managedChrome) await stopPostingChrome(job.id); throw error; }
        if (result.loginRequired) return json(res, 200, { ...result, state: recordAutomationStop(job.id, 'prepare-browser', '로그인 대기', result.message) });
        const state = mutateState(current => reviewPreparation(current, job.id, result.editor));
        return json(res, 200, { ...result, state });
      });
    }
    if (url.pathname === '/api/prepare-browser/resume') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      return await withAutomationRecord(input.jobId, 'prepare-browser', async () => {
        const account = loadRegistry().accounts.find(item => item.id === job?.accountId);
        if (job?.status !== 'preparing' || !account) throw new Error('Job is not preparing');
        let result;
        try { result = await resumeEditorSession(input.sessionId, { ...job, channel: account.channel }); }
        catch (error) { await stopPostingChrome(job.id); throw error; }
        const state = mutateState(current => reviewPreparation(current, job.id, result.editor));
        return json(res, 200, { ...result, state });
      });
    }
    if (url.pathname === '/api/registration/browser') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      if (isSocialChannel(loadRegistry().accounts.find(item => item.id === job?.accountId)?.channel)) {
        const message = 'This channel is posted by the user from the filled composer; mark it published after posting';
        recordAutomationStop(job.id, 'registration', '채널 확인', message);
        throw new Error(message);
      }
      return json(res, 200, await registerBrowserReservation(input.jobId, input.sessionId));
    }
    if (url.pathname === '/api/registration/recheck') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      const account = loadRegistry().accounts.find(item => item.id === job?.accountId);
      if (job?.status !== 'unknown' || !account) throw new Error('Only an uncertain reservation can be re-checked');
      return await withAutomationRecord(job.id, 'registration-recheck', async () => {
        const managedChrome = process.env.POSTGEN_BROWSER_CDP_ENDPOINT === 'http://127.0.0.1:9333';
        if (managedChrome) await startPostingChrome(job.id);
        let result;
        try { result = await recheckPlatformReservation({ ...job, channel: account.channel }); }
        finally { if (managedChrome) await stopPostingChrome(job.id); }
        const state = result.verified ? mutateState(current => confirmUnknownSchedule(current, job.id, result)) : recordAutomationStop(job.id, 'registration-recheck', '예약 목록 확인', result.reason || 'Reservation not verified');
        return json(res, 200, { result, state });
      });
    }
    if (url.pathname === '/api/registration/mcp') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      const connector = loadConnectors().servers.find(item => item.id === input.connectorId);
      if (job?.status !== 'ready_to_register' || !connector) throw new Error('Approved MCP reservation is not ready');
      const account = loadRegistry().accounts.find(item => item.id === job.accountId);
      if (tagsNeedBrowser(account?.channel, job.draft.tags)) throw new Error('Blog posts with tags require browser registration to verify tags before publishing');
      if (isSocialChannel(account?.channel)) throw new Error('This channel is posted by the user from the filled composer');
      mutateState(current => beginScheduleSubmission(current, job.id));
      try {
        const result = await registerScheduledWithMcp(connector, input.toolName, job);
        return json(res, 200, { result, state: mutateState(current => confirmPlatformSchedule(current, job.id, result)) });
      } catch (error) {
        return json(res, 200, { result: { verified: false, reason: String(error.message).slice(0,300) }, state: mutateState(current => markScheduleUnknown(current, job.id, error.message)) });
      }
    }
    if (url.pathname === '/api/review-changes') return json(res, 200, { state: mutateState(current => approveEditorChanges(current, input.jobId, { factsAndLinksReviewed: input.factsAndLinksReviewed === true })) });
    if (url.pathname === '/api/browser/read') return json(res, 200, { editor: await readEditorSession(input.sessionId) });
    if (url.pathname === '/api/review') return json(res, 200, { state: mutateState(current => reviewPreparation(current, input.jobId, input.editor)) });
    if (url.pathname === '/api/publication') return await withAutomationRecord(input.jobId, 'publication-verify', async () =>
      json(res, 200, { state: mutateState(current => recordPublication(current, input.jobId, input.publication)) }));
    if (url.pathname === '/api/publication/manual') { const state = mutateState(current => markManualPublication(current, input.jobId)); await stopPostingChrome(input.jobId); return json(res, 200, { state }); }
    if (url.pathname === '/api/publication/implicit/undo') return json(res, 200, { state: mutateState(current => declineImplicitPublication(current, input.jobId)) });
    if (url.pathname === '/api/publication/manual/undo') return json(res, 200, { state: mutateState(current => unmarkManualPublication(current, input.jobId)) });
    if (url.pathname === '/api/cancel') { const state = mutateState(current => cancelJob(current, input.jobId)); await stopPostingChrome(input.jobId); return json(res, 200, { state }); }
    if (url.pathname === '/api/publication/republish') {
      const job = loadState().jobs.find(item => item.id === input.jobId);
      const channel = loadRegistry().accounts.find(item => item.id === job?.accountId)?.channel || null;
      return json(res, 200, { state: mutateState(current => republishJob(current, input.jobId, input.at, { platformChecked: input.platformChecked === true, channel })) });
    }
    if (url.pathname === '/api/publication/retry') return json(res, 200, { state: mutateState(current => retryPublication(current, input.jobId)) });
    return json(res, 404, { error: 'Not found' });
  } catch (error) { return json(res, 400, { error: String(error.message || error).slice(0, 500) }); }
});

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  mobileServer?.close();
  stopManagedPostingChrome().finally(() => server.close());
});

server.listen(0, '127.0.0.1', () => {
  origin = `http://127.0.0.1:${server.address().port}`;
  process.stdout.write(`${origin}/#token=${token}\n`);
  if (process.env.POSTGEN_TAILNET_IP) {
    mobileServer = startMobileServer({
      list: () => statusState().jobs.filter(job => job.autoPublish?.source === 'auto-publish' && !job.autoPublish.dryRun && ['approved', 'draft', 'registered', 'verification_due', 'published'].includes(job.status)).map(job => ({
        id: job.id, accountId: job.accountId, account: job.accountHandle, status: job.status, title: job.draft?.title, body: job.draft?.body,
        slotAt: job.autoPublish.slotAt, holdUntil: job.autoPublish.holdUntil,
        canHold: job.status === 'approved' && Date.parse(job.autoPublish.holdUntil) > Date.now(),
        canCancel: job.status === 'approved' && Date.parse(job.autoPublish.holdUntil) > Date.now(),
        canStop: loadSettings().autoPublish.accounts?.[job.accountId]?.enabled === true,
        canFeedback: job.status === 'published'
      })),
      hold: input => { mutateState(current => holdAutoJob(current, input.jobId)); return { ok: true }; },
      cancel: input => { mutateState(current => { const job = current.jobs.find(item => item.id === input.jobId); if (job?.autoPublish?.source !== 'auto-publish' || job.status !== 'approved' || Date.parse(job.autoPublish.holdUntil) <= Date.now()) throw new Error('Automatic publication hold window has closed'); return cancelJob(current, input.jobId); }); return { ok: true }; },
      stop: input => { const settings = loadSettings(), account = settings.autoPublish.accounts?.[input.accountId]; if (!account) throw new Error('Automatic publication account not found'); updateSettings({ autoPublish: { accounts: { [input.accountId]: { ...account, enabled: false } } } }); return { ok: true }; },
      feedback: input => { mutateState(current => { const job = current.jobs.find(item => item.id === input.jobId); if (job?.autoPublish?.source !== 'auto-publish') throw new Error('Not an automatic publication job'); return recordFeedback(current, input.jobId, input.rating, input.note || ''); }); return { ok: true }; }
    });
    process.stdout.write(`Mobile review: http://${process.env.POSTGEN_TAILNET_IP}:${process.env.POSTGEN_MOBILE_PORT || 8787}/mobile\n`);
  }
  statusState(true);
  runDryRunSlot().catch(error => process.stderr.write(`Automatic dry run failed: ${error.message}\n`));
  runHeldJobs().catch(error => process.stderr.write(`Automatic reservation failed: ${error.message}\n`));
  setInterval(() => { try { statusState(); } catch (error) { process.stderr.write(`Retention cleanup failed: ${error.message}\n`); } }, 86_400_000).unref();
  setInterval(() => { runDryRunSlot().catch(error => process.stderr.write(`Automatic dry run failed: ${error.message}\n`)); }, 60_000).unref();
  setInterval(() => { runHeldJobs().catch(error => process.stderr.write(`Automatic reservation failed: ${error.message}\n`)); }, 60_000).unref();
  if (process.platform === 'win32') setInterval(() => {
    try {
      for (const job of statusState().jobs.filter(item => item.status === 'published' && item.autoPublish?.source === 'auto-publish' && !item.autoPublish.dryRun && !item.feedback && !item.publication?.feedbackRequestedAt)) {
        mutateState(current => { const next = structuredClone(current), published = next.jobs.find(item => item.id === job.id); if (published?.status === 'published' && !published.feedback && !published.publication.feedbackRequestedAt) published.publication.feedbackRequestedAt = new Date().toISOString(); return next; });
        notifyDryRun(`${job.accountHandle}: 공개 시각이 지났습니다. 검토 화면에서 글을 확인하고 평가해 주세요.`);
        notifyMobile('feedback-request', job, '공개 시각 경과', '휴대폰에서 평가');
      }
      if (!loadSettings().backgroundNotifications && process.env.POSTGEN_BACKGROUND_NOTIFICATIONS !== '1') return;
      for (const job of statusState().jobs.filter(item => ['awaiting_registration','unknown','verification_due'].includes(item.status))) {
        if (notified.has(job.id)) continue;
        notified.add(job.id);
        const notification = spawn('powershell.exe', ['-NoProfile','-WindowStyle','Hidden','-File',path.join(path.dirname(fileURLToPath(import.meta.url)),'notify.ps1'),'-Title','PostGen 예약 준비','-Body',`${job.accountHandle}: 글을 준비할 시간입니다. 클릭해 검토하세요.`], { windowsHide: true, detached: true, stdio: ['pipe','ignore','ignore'] });
        notification.stdin.end(`${origin}/#token=${token}\n`);
        notification.unref();
      }
    } catch { /* The UI will show due work on the next refresh. */ }
  }, 60_000).unref();
  setInterval(() => {
    try {
      for (const job of statusState().jobs.filter(item => item.status === 'approved' && item.autoPublish?.source === 'auto-publish' && !item.autoPublish.dryRun && Date.parse(item.autoPublish.holdUntil) - Date.now() > 0 && Date.parse(item.autoPublish.holdUntil) - Date.now() <= 60 * 60_000)) {
        if (mobileNotified.has(job.id)) continue;
        mobileNotified.add(job.id);
        notifyMobile('hold-deadline', job, '보류 마감 1시간 전', '휴대폰에서 확인');
      }
    } catch (error) { process.stderr.write(`Mobile notice scan failed: ${error.message}\n`); }
  }, 60_000).unref();
});
