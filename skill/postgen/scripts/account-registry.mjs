import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir } from './profile.mjs';

const CHANNELS = new Set(['naver', 'tistory', 'x', 'linkedin', 'instagram', 'reddit', 'threads']);
const SOCIAL_CHANNELS = new Set(['x', 'linkedin', 'instagram', 'reddit', 'threads']);
const SOURCE_TYPES = new Set(['text', 'file', 'url', 'screenshot']);
const RIGHTS = new Set(['owned', 'licensed', 'public_style']);
const PRIORITIES = new Set(['required', 'preferred']);

export function registryPath() { return path.join(dataDir(), 'account-registry.json'); }
export function emptyRegistry() { return { schemaVersion: 'account-registry/v1', revision: 0, updatedAt: null, accounts: [], samples: [], assets: [], styleImages: [] }; }

function nonempty(value, max = 500) { return typeof value === 'string' && value.trim().length > 0 && value.length <= max; }
function validId(value) { return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value); }
export function validSocialHandle(channel, handle) {
  if (!SOCIAL_CHANNELS.has(channel)) return true;
  return typeof handle === 'string' && (channel === 'x' ? /^[A-Za-z0-9_]{1,15}$/ : /^[A-Za-z0-9._-]{1,80}$/).test(handle);
}

export function xHandleFromInput(input) {
  if (typeof input !== 'string') return null;
  if (/^[A-Za-z0-9_]{1,15}$/.test(input)) return input;
  if (!/^https:\/\//i.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    if (!/^(?:(?:www|mobile)\.)?(?:x\.com|twitter\.com)$/i.test(url.hostname)) return null;
    const match = /^\/([A-Za-z0-9_]{1,15})\/?$/.exec(url.pathname);
    if (!match || ['home', 'explore', 'notifications', 'messages', 'search', 'settings', 'compose', 'i'].includes(match[1].toLowerCase())) return null;
    return match[1];
  } catch { return null; }
}

export function validateRegistry(registry) {
  if (!registry || registry.schemaVersion !== 'account-registry/v1' || !Number.isInteger(registry.revision) || registry.revision < 0 || !Array.isArray(registry.accounts) || !Array.isArray(registry.samples) || (registry.assets !== undefined && !Array.isArray(registry.assets)) || (registry.styleImages !== undefined && !Array.isArray(registry.styleImages))) throw new Error('Invalid account registry');
  const accountIds = new Set();
  for (const account of registry.accounts) {
    if (account.schemaVersion !== 'account-profile/v1' || !validId(account.id) || accountIds.has(account.id) || !Number.isInteger(account.revision) || account.revision < 0 || !nonempty(account.createdAt, 40) || !nonempty(account.updatedAt, 40) || !nonempty(account.channel, 100) || !nonempty(account.handle, 200) || !nonempty(account.defaultGoal) || !(account.defaultSampleId === null || validId(account.defaultSampleId)) || !(account.postingUrl === undefined || account.postingUrl === null || (nonempty(account.postingUrl, 2048) && account.postingUrl.startsWith('https://'))) || !(account.xUserId === undefined || account.channel === 'x' && typeof account.xUserId === 'string' && /^\d+$/.test(account.xUserId))) throw new Error('Invalid account');
    accountIds.add(account.id);
  }
  const assetIds = new Set();
  for (const asset of registry.assets || []) {
    if (asset.schemaVersion !== 'visual-asset/v1' || !validId(asset.id) || assetIds.has(asset.id) || !accountIds.has(asset.accountId) || !['character','object','background'].includes(asset.kind) || !['owned','licensed'].includes(asset.rights) || !nonempty(asset.storedPath, 2048) || !nonempty(asset.features, 1000)) throw new Error('Invalid visual asset');
    assetIds.add(asset.id);
  }
  const sampleIds = new Set();
  for (const sample of registry.samples) {
    if (sample.schemaVersion !== 'golden-sample/v1' || !validId(sample.id) || sampleIds.has(sample.id) || !Number.isInteger(sample.revision) || sample.revision < 0 || !nonempty(sample.createdAt, 40) || !nonempty(sample.updatedAt, 40) || !accountIds.has(sample.accountId) || !SOURCE_TYPES.has(sample.sourceType) || !nonempty(sample.sourceRef, 20_000) || !RIGHTS.has(sample.rights) || !['proposed', 'approved'].includes(sample.status) || !Array.isArray(sample.rules)) throw new Error('Invalid golden sample');
    if (sample.rules.some(rule => !nonempty(rule.key, 100) || !nonempty(rule.value, 1000) || !PRIORITIES.has(rule.priority))) throw new Error('Invalid golden sample rule');
    if (sample.status === 'approved' && sample.rules.length === 0) throw new Error('Approved sample needs rules');
    if (sample.origin !== undefined && !['paste', 'advanced'].includes(sample.origin) || sample.basis !== undefined && typeof sample.basis !== 'boolean' || sample.textSha256 !== undefined && !/^[a-f0-9]{64}$/.test(sample.textSha256)) throw new Error('Invalid sample basis');
    sampleIds.add(sample.id);
  }
  for (const accountId of accountIds) if (registry.samples.filter(item => item.accountId === accountId && item.basis === true).length > 3) throw new Error('Too many active writing samples');
  const styleIds = new Set();
  for (const image of registry.styleImages || []) {
    if (image.schemaVersion !== 'image-style-sample/v1' || !validId(image.id) || styleIds.has(image.id) || !accountIds.has(image.accountId) || !['illustration', 'chart'].includes(image.kind) || !['owned', 'public_style'].includes(image.rights) || !nonempty(image.storedPath, 2048) || !/^[a-f0-9]{64}$/.test(image.sha256) || !Number.isInteger(image.order) || typeof image.active !== 'boolean' || !nonempty(image.createdAt, 40) || typeof image.note !== 'string' || image.note.length > 200) throw new Error('Invalid image style sample');
    styleIds.add(image.id);
  }
  for (const accountId of accountIds) for (const kind of ['illustration', 'chart']) if ((registry.styleImages || []).filter(item => item.accountId === accountId && item.kind === kind && item.active).length > 3) throw new Error('Too many active style images');
  for (const account of registry.accounts) {
    if (account.defaultSampleId !== null && !registry.samples.some(sample => sample.id === account.defaultSampleId && sample.accountId === account.id && sample.status === 'approved')) throw new Error('Default sample must be approved for its account');
  }
  return registry;
}

export function loadRegistry() {
  const file = registryPath();
  if (!fs.existsSync(file)) return emptyRegistry();
  return validateRegistry(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export function saveRegistry(next, expectedRevision) {
  validateRegistry(next);
  const current = loadRegistry();
  if (current.revision !== expectedRevision || next.revision !== expectedRevision + 1) throw new Error('Account registry changed; reload and retry');
  const file = registryPath(), dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.account-registry-${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  return next;
}

function advance(current, mutate) {
  validateRegistry(current);
  const next = structuredClone(current);
  mutate(next);
  next.revision = current.revision + 1;
  next.updatedAt = new Date().toISOString();
  validateRegistry(next);
  return next;
}

export function addAccount(current, { channel, handle, defaultGoal }) {
  if (!nonempty(channel, 100) || !nonempty(handle, 200) || !nonempty(defaultGoal)) throw new Error('Channel, handle, and goal are required');
  if (!CHANNELS.has(channel) && !channel.startsWith('mcp:')) throw new Error('Unsupported channel');
  if (channel === 'x') {
    const parsed = xHandleFromInput(handle);
    if (!parsed) throw new Error('Use an X profile URL such as https://x.com/Lattatui (or a username without @); email and other X pages are not accepted');
    handle = parsed;
  }
  if (!validSocialHandle(channel, handle)) throw new Error('Use a username without @ or email address as the social account handle');
  if (current.accounts.some(account => account.channel === channel && account.handle === handle)) throw new Error('Account already exists');
  return advance(current, next => { const now = new Date().toISOString(); next.accounts.push({ schemaVersion: 'account-profile/v1', id: crypto.randomUUID(), revision: 0, createdAt: now, updatedAt: now, channel, handle, defaultGoal, defaultSampleId: null }); });
}

// The account's posting (editor) address; null returns to the channel default. Channel rules are checked by the caller.
export function setPostingUrl(current, accountId, postingUrl) {
  if (!current.accounts.some(account => account.id === accountId)) throw new Error('Unknown account');
  return advance(current, next => {
    const account = next.accounts.find(item => item.id === accountId);
    account.postingUrl = postingUrl || null;
    account.revision += 1;
    account.updatedAt = new Date().toISOString();
  });
}

export function bindXUserId(current, accountId, userId) {
  const account = current.accounts.find(item => item.id === accountId && item.channel === 'x');
  if (!account || typeof userId !== 'string' || !/^\d+$/.test(userId) || account.xUserId && account.xUserId !== userId) throw new Error('Invalid X user ID binding');
  if (account.xUserId === userId) return current;
  return advance(current, next => {
    const target = next.accounts.find(item => item.id === accountId);
    target.xUserId = userId;
    target.revision += 1;
    target.updatedAt = new Date().toISOString();
  });
}

export function addSample(current, { accountId, sourceType, sourceRef, rights, rules = [], origin = 'advanced', basis = false, localTraits = null, textSha256 = null }) {
  if (!current.accounts.some(account => account.id === accountId)) throw new Error('Unknown account');
  if (!SOURCE_TYPES.has(sourceType) || !nonempty(sourceRef, 20_000) || !RIGHTS.has(rights)) throw new Error('Invalid sample source or rights');
  if (basis && (sourceType !== 'text' || sourceRef.trim().length < 300)) throw new Error('기본 규칙에는 300자 이상 본문 텍스트 샘플만 쓸 수 있습니다.');
  if (basis && current.samples.filter(item => item.accountId === accountId && item.basis).length >= 3) throw new Error('사용 중인 글 샘플은 3편까지입니다. 먼저 하나를 기본 규칙에서 빼세요.');
  return advance(current, next => { const now = new Date().toISOString(); next.samples.push({ schemaVersion: 'golden-sample/v1', id: crypto.randomUUID(), revision: 0, createdAt: now, updatedAt: now, accountId, sourceType, sourceRef, rights, status: 'proposed', rules, origin, basis, ...(localTraits ? { localTraits } : {}), ...(textSha256 ? { textSha256 } : {}) }); });
}

export function setSampleBasis(current, sampleId, basis) {
  if (typeof basis !== 'boolean' || !current.samples.some(item => item.id === sampleId)) throw new Error('Unknown sample');
  const sample = current.samples.find(item => item.id === sampleId);
  if (basis && (sample.sourceType !== 'text' || sample.sourceRef.trim().length < 300)) throw new Error('기본 규칙에는 300자 이상 본문 텍스트 샘플만 쓸 수 있습니다.');
  if (basis && current.samples.filter(item => item.accountId === sample.accountId && item.basis).length >= 3) throw new Error('사용 중인 글 샘플은 3편까지입니다.');
  return advance(current, next => { const target = next.samples.find(item => item.id === sampleId); target.basis = basis; target.revision++; target.updatedAt = new Date().toISOString(); });
}

export function addStyleImage(current, image) {
  if (!current.accounts.some(account => account.id === image.accountId) || !['illustration', 'chart'].includes(image.kind) || !['owned', 'public_style'].includes(image.rights)) throw new Error('Invalid style image');
  const existing = (current.styleImages || []).filter(item => item.accountId === image.accountId && item.kind === image.kind && item.active);
  if (existing.length >= 3) throw new Error('종류별 스타일 이미지는 3장까지입니다. 먼저 한 장을 사용 중지하세요.');
  return advance(current, next => { next.styleImages ||= []; next.styleImages.push({ schemaVersion: 'image-style-sample/v1', id: crypto.randomUUID(), accountId: image.accountId, kind: image.kind, rights: image.rights, storedPath: image.storedPath, sha256: image.sha256, note: image.note || '', active: true, order: existing.length, createdAt: new Date().toISOString() }); });
}

export function setStyleImageActive(current, imageId, active) {
  if (typeof active !== 'boolean' || !(current.styleImages || []).some(item => item.id === imageId)) throw new Error('Unknown style image');
  const image = current.styleImages.find(item => item.id === imageId);
  if (active && current.styleImages.filter(item => item.accountId === image.accountId && item.kind === image.kind && item.active).length >= 3) throw new Error('종류별 스타일 이미지는 3장까지입니다.');
  return advance(current, next => { next.styleImages.find(item => item.id === imageId).active = active; });
}

export function approveSample(current, sampleId, rules) {
  if (!Array.isArray(rules) || rules.length === 0) throw new Error('Approved sample needs rules');
  if (!current.samples.some(sample => sample.id === sampleId)) throw new Error('Unknown sample');
  return advance(current, next => {
    const sample = next.samples.find(item => item.id === sampleId);
    sample.rules = rules;
    sample.status = 'approved';
    sample.revision++;
    sample.updatedAt = new Date().toISOString();
  });
}

export function setDefaultSample(current, accountId, sampleId) {
  if (!current.accounts.some(account => account.id === accountId)) throw new Error('Unknown account');
  if (!current.samples.some(sample => sample.id === sampleId && sample.accountId === accountId && sample.status === 'approved')) throw new Error('Sample must be approved for this account');
  return advance(current, next => { const account = next.accounts.find(item => item.id === accountId); account.defaultSampleId = sampleId; account.revision++; account.updatedAt = new Date().toISOString(); });
}

export function resolveAccount(current, channel, handle) {
  validateRegistry(current);
  const account = current.accounts.find(item => item.channel === channel && item.handle === handle);
  if (!account) throw new Error('Unknown account');
  const sample = account.defaultSampleId ? current.samples.find(item => item.id === account.defaultSampleId && item.accountId === account.id && item.status === 'approved') : null;
  return { account, sample: sample || null };
}

export function addAsset(current, { accountId, kind, rights, storedPath, features }) {
  if (!current.accounts.some(account => account.id === accountId)) throw new Error('Unknown account');
  return advance(current, next => {
    if (!next.assets) next.assets = [];
    next.assets.push({ schemaVersion: 'visual-asset/v1', id: crypto.randomUUID(), accountId, kind, rights, storedPath, features, createdAt: new Date().toISOString() });
  });
}
