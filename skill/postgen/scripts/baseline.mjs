import fs from 'node:fs';
import path from 'node:path';
import { nextPath } from './next-core.mjs';

const day = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const minutes = (start, end) => start && end && Date.parse(end) >= Date.parse(start) ? Math.round((Date.parse(end) - Date.parse(start)) / 60_000) : '';
const csvValue = value => {
  const text = String(value ?? '');
  const safe = /^[=+@-]/.test(text) && !/^-?\d+(?:\.\d+)?$/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (quoted) throw new Error('Invalid manual baseline CSV');
  if (field || row.length) { row.push(field); rows.push(row); }
  const [rawHeader, ...data] = rows;
  const header = rawHeader?.map(key => key.replace(/^\uFEFF/, ''));
  if (!header?.includes('jobId')) throw new Error('Manual baseline CSV needs jobId');
  return new Map(data.filter(row => row.some(Boolean)).map(row => [row[header.indexOf('jobId')], Object.fromEntries(header.map((key, index) => [key, row[index] || '']))]));
}

export function baselineCsv(state, accounts, start, end, manual = new Map()) {
  if (!day(start) || !day(end) || start > end) throw new Error('Usage: baseline YYYY-MM-DD YYYY-MM-DD');
  const accountChannels = new Map(accounts.map(account => [account.id, account.channel]));
  const header = ['jobId', 'accountId', 'channel', 'createdAt', 'status', 'cancelled', 'elapsedApprovalMinutes', 'elapsedRegistrationMinutes', 'regenerateCalls', 'reviewCount', 'editSaves', 'editorSaves', 'sourceConflictCount', 'conflictAcknowledged', 'modelDurationMs', 'humanMinutes', 'bigEdits', 'bigEditKinds', 'evidenceErrorsReview', 'evidenceErrorsPublished', 'errorKinds'];
  const rows = state.jobs.filter(job => job.createdAt?.slice(0, 10) >= start && job.createdAt?.slice(0, 10) <= end).map(job => {
    const own = manual.get(job.id) || {};
    const calls = (job.modelUsage || []).filter(item => ['draft', 'plan-and-draft'].includes(item.step));
    const history = job.draftHistory || [];
    return [job.id, job.accountId, accountChannels.get(job.accountId) || '', job.createdAt, job.status,
      job.status === 'cancelled' ? 1 : 0, minutes(job.createdAt, job.approval?.at), minutes(job.createdAt, job.registration?.registeredAt),
      Math.max(0, calls.length - 1), (job.reviewHistory || []).length, history.filter(item => item.origin === 'edit').length,
      history.filter(item => item.origin === 'editor').length, (job.diagnostics || []).filter(item => item.code === 'source_conflict').length,
      job.approval?.conflictAcknowledged ? 1 : 0,
      (job.modelUsage || []).some(item => Number.isFinite(item.durationMs)) ? (job.modelUsage || []).reduce((sum, item) => sum + (Number.isFinite(item.durationMs) ? item.durationMs : 0), 0) : '',
      own.humanMinutes, own.bigEdits, own.bigEditKinds, own.evidenceErrorsReview, own.evidenceErrorsPublished, own.errorKinds];
  });
  return [header, ...rows].map(row => row.map(csvValue).join(',')).join('\n') + '\n';
}

export function manualBaseline(start) {
  if (!day(start)) throw new Error('Usage: baseline YYYY-MM-DD YYYY-MM-DD');
  const file = path.join(path.dirname(nextPath()), 'baseline', `manual-${start}.csv`);
  return fs.existsSync(file) ? parseCsv(fs.readFileSync(file, 'utf8')) : new Map();
}
