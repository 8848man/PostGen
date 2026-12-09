export const AUTO_RULE_VERSION = 1;
const DAY = 86_400_000;
const PENDING = new Set(['approved', 'awaiting_registration', 'preparing', 'review_required', 'ready_to_register', 'submitting', 'unknown', 'registered', 'verification_due']);
const BLOGS = new Set(['naver', 'tistory']);
const SEOUL_OFFSET_MS = 9 * 60 * 60_000;
const seoulDay = date => new Date(date.getTime() + SEOUL_OFFSET_MS).toISOString().slice(0, 10);
const seoulSlot = (day, time) => new Date(`${day}T${time}:00+09:00`);
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const validSlot = time => /^([01]\d|2[0-3]):[0-5]0$/.test(time) && minutes(time) >= 420 && minutes(time) < 1380;
export const dailyCap = channel => channel === 'naver' ? 3 : channel === 'tistory' ? 2 : 0;

export function accountSlots(settings, account) {
  const first = settings.publishTimes?.[account.channel] || '14:20';
  const configured = settings.autoSchedule?.accounts?.[account.id]?.slots;
  const slots = configured || [first, '09:00', '20:00'];
  return [...new Set(slots)].filter(validSlot);
}

export function planAutoSchedule(state, registry, settings, jobIds, now = new Date(), overrides = {}) {
  const accounts = new Map(registry.accounts.map(account => [account.id, account]));
  const selected = jobIds.map(id => state.jobs.find(job => job.id === id));
  if (selected.some(job => !job || !['draft', 'approved'].includes(job.status))) throw new Error('Select draft or approved jobs');
  const occupied = state.jobs.filter(job => !jobIds.includes(job.id) && PENDING.has(job.status) && Date.parse(job.schedule?.at || job.plannedPublishAt || '') > now.getTime())
    .map(job => ({ job, at: new Date(job.schedule?.at || job.plannedPublishAt) }));
  for (const job of selected) if ((job.schedule?.at || job.plannedPublishAt && job.plannedPublishMeta?.source !== 'auto') && !overrides[job.id]) occupied.push({ job, at: new Date(job.schedule?.at || job.plannedPublishAt) });
  for (const job of selected) if (overrides[job.id]) {
    const at = new Date(overrides[job.id]);
    if (!Number.isFinite(at.getTime()) || at.getTime() <= now.getTime() + 10 * 60_000 || at.getTime() % (10 * 60_000) !== 0) throw new Error('사람 지정 시각은 현재보다 10분 이후의 10분 단위여야 합니다.');
    occupied.push({ job, at });
  }
  const assignments = [], warnings = [], counts = new Map();
  for (const job of selected) counts.set(job.accountId, (counts.get(job.accountId) || 0) + 1);
  for (const { job } of occupied) if (!jobIds.includes(job.id)) counts.set(job.accountId, (counts.get(job.accountId) || 0) + 1);
  const horizon = new Date(now.getTime() + 30 * DAY);
  const firstDay = seoulDay(now);
  for (const job of selected) {
    if (overrides[job.id]) continue;
    const account = accounts.get(job.accountId);
    if (!account || !BLOGS.has(account.channel)) { warnings.push({ jobId: job.id, reason: '예약 지원 채널이 아닙니다.' }); continue; }
    if (account.channel === 'tistory' && !state.jobs.some(other => other.accountId === account.id && other.registration?.verified && ['registered', 'verification_due', 'published'].includes(other.status))) {
      warnings.push({ jobId: job.id, reason: '티스토리 첫 예약 1건을 사람이 확인한 뒤 자동 배정을 사용할 수 있습니다.' }); continue;
    }
    if (job.plannedPublishAt && job.plannedPublishMeta?.source !== 'auto' || job.schedule?.at) { warnings.push({ jobId: job.id, reason: '사람이 정한 기존 시각은 고정됩니다.' }); continue; }
    const backlog = counts.get(job.accountId) || 0;
    const desired = backlog <= 3 ? 1 : backlog <= 9 ? 2 : 3;
    const cap = dailyCap(account.channel);
    const slots = accountSlots(settings, account).slice(0, Math.min(desired, cap));
    let chosen = null;
    for (let day = 0; day <= 30 && !chosen; day++) {
      const date = new Date(`${firstDay}T00:00:00+09:00`); date.setUTCDate(date.getUTCDate() + day);
      const dayKey = seoulDay(date);
      const sameDay = occupied.filter(entry => entry.job.accountId === job.accountId && seoulDay(entry.at) === dayKey);
      if (sameDay.length >= cap) continue;
      const campaignSameDay = occupied.some(entry => entry.job.campaignId === job.campaignId && entry.job.id !== job.id && seoulDay(entry.at) === dayKey);
      const candidates = campaignSameDay ? accountSlots(settings, account) : slots;
      for (const slot of [...candidates].sort()) {
        const at = seoulSlot(dayKey, slot);
        if (at.getTime() <= now.getTime() + 10 * 60_000 || at > horizon) continue;
        if (occupied.some(entry => entry.job.accountId === job.accountId && Math.abs(entry.at - at) < 3 * 60 * 60_000)) continue;
        if (occupied.some(entry => entry.job.campaignId === job.campaignId && entry.job.id !== job.id && seoulDay(entry.at) === dayKey && entry.at.getTime() === at.getTime())) continue;
        chosen = at; break;
      }
    }
    if (!chosen) { warnings.push({ jobId: job.id, reason: '30일 안에 빈 슬롯이 없습니다. 대기 글이 너무 많음' }); continue; }
    occupied.push({ job, at: chosen });
    assignments.push({ jobId: job.id, at: chosen.toISOString(), backlog, slotsPerDay: slots.length, reason: `대기 ${backlog}건 → 하루 ${slots.length}회` });
  }
  return { assignments, warnings, ruleVersion: AUTO_RULE_VERSION, stateRevision: state.revision, settingsRevision: settings.revision };
}
