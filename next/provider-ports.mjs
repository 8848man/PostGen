import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAccount } from '../skill/postgen/scripts/account-registry.mjs';
import { draftPrompt, generateDraft, generatePlan, planPrompt } from './generate.mjs';
import { assetsStandardConfig, loadAssetsStandard, requireRevisionStandard, standardMissingDiagnostic, standardRecord, standardTask } from './assets-standard.mjs';
import { projectNameForSources } from './post-metadata.mjs';
import { redactSensitiveText } from './redact.mjs';
import { normalizeUsage } from './usage.mjs';
import { setCampaignPlan, setDraft, recordModelUsage } from './core.mjs';
import { checkLengthFloor, lengthFloorMessage } from '../skill/postgen/scripts/length-rule.mjs';
import { acceptProviderObject } from './provider-result.mjs';
import { evaluateDraft, evaluationPrompt } from './evaluate.mjs';
import { setDraftEvaluation } from './core.mjs';
import { sampleBasis, sampleLengthCheck } from './sample-basis.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const schemas = Object.fromEntries(['plan', 'draft', 'evaluation'].map(name => [name, JSON.parse(fs.readFileSync(path.join(root, `${name}.schema.json`), 'utf8'))]));
const expiresIn = 14 * 86_400_000;
export const textProvider = job => job.textProvider || job.model || 'handoff';

function sourceInput(job) {
  if (job.sources.some(source => source.expired)) throw new Error('원본 사본의 보관 기간이 끝났습니다.');
  return job.sources.map(source => ({ ...source, text: redactSensitiveText(source.text) }));
}
function draftInput(job, account, sample, standard, basis = null) {
  return { sources: sourceInput(job), account, sample, audience: job.audience, goal: job.goal, plan: job.plan, standard, sampleBasis: basis,
    projectName: job.projectName || projectNameForSources(job.sources),
    revisionRequest: job.review && job.draft ? { decision: job.review.decision, note: job.review.note, previousTitle: job.draft.title, previousBody: job.draft.body.slice(0, 12_000) } : null };
}

export async function prepareHandoffRequest(state, registry, jobId, readStandard = loadAssetsStandard, requestedStage = null) {
  const job = state.jobs.find(item => item.id === jobId);
  if (!job || !['selected', 'draft'].includes(job.status) || textProvider(job) !== 'handoff') throw new Error('넘기기 요청을 만들 수 없는 작업입니다.');
  const account = registry.accounts.find(item => item.id === job.accountId);
  if (!account) throw new Error('게시 계정을 찾지 못했습니다.');
  const siblings = state.jobs.filter(item => item.campaignId === job.campaignId);
  if (requestedStage && requestedStage !== 'evaluation') throw new Error('알 수 없는 넘기기 단계입니다.');
  if (requestedStage === 'evaluation' && (job.status !== 'draft' || !job.draft?.standard?.sha256)) throw new Error('표준을 적용한 초안만 평가할 수 있습니다.');
  const stage = requestedStage || (siblings.length > 1 && !job.plan ? 'shared-plan' : siblings.length > 1 ? 'draft' : 'plan-and-draft');
  const existing = job.providerRequest;
  if (existing?.status === 'open' && existing.stage === stage && Date.parse(existing.expiresAt) > Date.now() && existing.draftRevision === (job.draft?.revision || 0) && existing.planHash === crypto.createHash('sha256').update(JSON.stringify(job.plan)).digest('hex')) {
    if (stage === 'draft' || stage === 'plan-and-draft') requireRevisionStandard(job, existing.standard);
    return existing;
  }
  const id = crypto.randomUUID();
  const sources = sourceInput(job);
  let prompt, standard = null, basis = null, evaluationChecks = null;
  if (stage === 'shared-plan') prompt = planPrompt(sources);
  else if (stage === 'evaluation') {
    const config = assetsStandardConfig();
    standard = await readStandard({ channel: account.channel, task: standardTask(account.channel, job.plan?.angle || job.audience) }, config);
    if (!standard || standard.sha256 !== job.draft.standard.sha256) throw new Error('적용 표준이 바뀌었습니다. 초안을 다시 확인하세요.');
    evaluationChecks = standard.checks;
    prompt = evaluationPrompt({ draft: job.draft, sample: resolveAccount(registry, account.channel, account.handle).sample,
      audience: job.audience, goal: job.goal, sources, standardChecks: standard.checks, standardText: standard.text });
  }
  else {
    const config = assetsStandardConfig();
    standard = await readStandard({ channel: account.channel, task: standardTask(account.channel, job.plan?.angle || job.audience) }, config);
    requireRevisionStandard(job, standard);
    basis = standard ? null : sampleBasis(registry, account.id);
    prompt = draftPrompt(draftInput(job, account, resolveAccount(registry, account.channel, account.handle).sample, standard, basis));
  }
  const schema = stage === 'shared-plan' ? { plan: schemas.plan } : stage === 'draft' ? { draft: schemas.draft } : stage === 'evaluation' ? { evaluation: schemas.evaluation } : { plan: schemas.plan, draft: schemas.draft };
  const envelope = `PostGen 요청 ${id.slice(0, 8)}. 아래 지시의 결과를 JSON 코드 블록 하나로 보내 주세요. JSON 구조: ${JSON.stringify(schema)}. 제공된 출처 ID만 인용하세요. 응답 마지막 줄에 요청 ID ${id.slice(0, 8)}를 다시 적으세요.\n\n${prompt}`;
  const safePrompt = redactSensitiveText(envelope);
  if (safePrompt.length > 100_000) throw new Error('넘기기 요청이 너무 깁니다.');
  return { id, jobId, campaignId: job.campaignId, provider: 'handoff', port: 'content', stage, prompt: safePrompt,
    standard: standardRecord(standard), sampleBasis: basis?.record || null, sampleRanges: basis?.ranges || null, evaluationChecks, sourceIds: sources.map(source => source.id), draftRevision: job.draft?.revision || 0,
    planHash: crypto.createHash('sha256').update(JSON.stringify(job.plan)).digest('hex'),
    promptHash: crypto.createHash('sha256').update(safePrompt).digest('hex'),
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + expiresIn).toISOString(), status: 'open',
    scope: { sources: sources.map(source => source.id), references: 0, samples: basis?.excerpts.map(item => ({ id: item.id, characters: item.text.length })) || [] } };
}

function markdownDraft(text) {
  const headings = [...text.matchAll(/^## (제목|본문|태그|출처 ID)\s*$/gm)];
  if (headings.length !== 4 || new Set(headings.map(match => match[1])).size !== 4) throw new Error('JSON 코드 블록이나 네 개의 고정 제목(제목·본문·태그·출처 ID)이 필요합니다.');
  const parts = {};
  headings.forEach((match, index) => { parts[match[1]] = text.slice(match.index + match[0].length, headings[index + 1]?.index ?? text.length).trim(); });
  const claims = parts['출처 ID'].split(/\r?\n/).filter(Boolean).map(line => {
    const match = line.match(/^\s*- \[([^\]]+)\]\s+(.+)$/);
    if (!match) throw new Error('출처 ID는 - [S1, S2] 주장 문장 형식으로 적어 주세요.');
    return { sourceIds: match[1].split(',').map(id => id.trim()), text: match[2].trim() };
  });
  return { title: parts['제목'].replace(/\s+/g, ' '), body: parts['본문'],
    headings: parts['본문'].split(/\r?\n/).filter(line => line.startsWith('### ')).map(line => line.slice(4).trim()),
    tags: parts['태그'].split(/[,\n#]/).map(tag => tag.replace(/^\s*-\s*/, '').trim()).filter(Boolean),
    claims, images: [], diagnostics: [] };
}

export function parseHandoffResult(text, stage) {
  if (typeof text !== 'string' || !text.trim() || text.length > 200_000) throw new Error('붙여 넣은 결과는 200,000자 이하여야 합니다.');
  const blocks = [...text.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/gi)];
  if (blocks.length > 1) throw new Error('JSON 코드 블록이 2개 이상입니다. 결과 하나만 붙여 넣어 주세요.');
  if (blocks.length === 1) {
    try { return { value: JSON.parse(blocks[0][1]), format: 'json' }; }
    catch { if (stage !== 'draft') throw new Error('JSON 코드 블록을 읽을 수 없습니다.'); }
  }
  if (stage === 'draft') return { value: { draft: markdownDraft(text) }, format: 'markdown' };
  throw new Error('JSON 코드 블록 하나가 필요합니다.');
}

export async function acceptHandoffResult(state, registry, requestId, text) {
  const job = state.jobs.find(item => item.providerRequest?.id === requestId);
  const request = job?.providerRequest;
  if (!request || request.status !== 'open' || request.provider !== 'handoff' || Date.parse(request.expiresAt) <= Date.now()) throw new Error('열린 넘기기 요청을 찾지 못했습니다. 다시 복사해 주세요.');
  if (!['selected', 'draft'].includes(job.status) || request.draftRevision !== (job.draft?.revision || 0) || request.planHash !== crypto.createHash('sha256').update(JSON.stringify(job.plan)).digest('hex')) throw new Error('작업이 바뀌었습니다. 새 요청을 복사해 주세요.');
  if (text.includes('PostGen 요청 ') && !text.includes(request.id.slice(0, 8))) throw new Error('다른 요청의 결과입니다.');
  const { value, format } = parseHandoffResult(text, request.stage);
  const account = registry.accounts.find(item => item.id === job.accountId);
  if (!account) throw new Error('게시 계정을 찾지 못했습니다.');
  const usage = { ...normalizeUsage('handoff', null), reason: 'handoff' };
  let next = state;
  if (request.stage === 'evaluation') {
    const evaluation = acceptProviderObject(value.evaluation, schemas.evaluation, '평가');
    const output = await evaluateDraft({ draft: job.draft, sample: resolveAccount(registry, account.channel, account.handle).sample,
      audience: job.audience, goal: job.goal, sources: sourceInput(job), standardChecks: request.evaluationChecks,
      lengthRule: request.standard?.length }, {}, async () => ({ result: evaluation, usage }));
    next = setDraftEvaluation(next, job.id, output.evaluation, { lengthRule: request.standard?.length });
  }
  if (request.stage === 'shared-plan' || request.stage === 'plan-and-draft') {
    const plan = acceptProviderObject(value.plan, schemas.plan, '기획');
    const result = await generatePlan(sourceInput(job), {}, async () => ({ result: plan, usage }));
    next = setCampaignPlan(next, job.campaignId, result.plan);
  }
  if (request.stage === 'draft' || request.stage === 'plan-and-draft') {
    requireRevisionStandard(job, request.standard);
    const draft = acceptProviderObject(value.draft, schemas.draft, '초안');
    const input = draftInput(job, account, resolveAccount(registry, account.channel, account.handle).sample, null);
    const output = await generateDraft(input, {}, async () => ({ result: draft, usage }));
    output.draft.standard = request.standard;
    output.draft.sampleBasis = request.sampleBasis || null;
    const missing = standardMissingDiagnostic(request.standard);
    if (missing) output.diagnostics.push(missing);
    const length = checkLengthFloor(output.draft.body, request.standard?.length);
    if (length?.below) output.diagnostics.push({ code: 'length_below_standard', message: lengthFloorMessage(length) });
    const sampleLength = sampleLengthCheck(output.draft.body, request.sampleRanges ? { ranges: request.sampleRanges } : null);
    if (sampleLength) output.diagnostics.push(sampleLength);
    if (account.channel !== 'x' && !output.draft.images.length) output.diagnostics.push({ code: 'image_scenes_missing', message: '이미지 장면 제안이 없습니다. 이미지를 확인하세요.' });
    next = setDraft(next, job.id, output.draft, output.diagnostics, { channel: account.channel, origin: 'import' });
  }
  next = recordModelUsage(next, job.id, request.stage, usage, { campaign: request.stage === 'shared-plan' });
  const saved = next.jobs.find(item => item.id === job.id);
  saved.providerRequest = { ...request, prompt: null, status: 'completed', resultFormat: format, completedAt: new Date().toISOString() };
  return { state: next, resultFormat: format };
}
