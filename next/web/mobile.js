const tokenInput = document.getElementById('token');
const message = document.getElementById('message');
const jobsRoot = document.getElementById('jobs');
tokenInput.value = sessionStorage.getItem('postgenMobileToken') || '';
async function api(path, input) {
  const response = await fetch(`/mobile/api/${path}`, { method: input ? 'POST' : 'GET', headers: { 'X-Postgen-Mobile-Token': tokenInput.value, ...(input ? { 'Content-Type': 'application/json' } : {}) }, ...(input ? { body: JSON.stringify(input) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
function button(label, action) {
  const element = document.createElement('button'); element.textContent = label;
  element.onclick = async () => { if (!confirm(`${label}하시겠습니까?`)) return; try { await action(); await load(); } catch (error) { message.textContent = error.message; } };
  return element;
}
async function load() {
  const { jobs } = await api('jobs'); jobsRoot.replaceChildren(); message.textContent = `${jobs.length}건`;
  for (const job of jobs) {
    const card = document.createElement('section');
    const title = document.createElement('h2'); title.textContent = `${job.account} · ${job.title || '(제목 없음)'}`; card.append(title);
    const meta = document.createElement('p'); meta.textContent = `상태: ${job.status} · 공개: ${job.slotAt || '-'} · 보류 마감: ${job.holdUntil || '-'}`; card.append(meta);
    const body = document.createElement('details'); const summary = document.createElement('summary'); summary.textContent = '본문 미리 보기'; const text = document.createElement('p'); text.textContent = job.body || ''; body.append(summary, text); card.append(body);
    if (job.canHold) card.append(button('보류', () => api('hold', { jobId: job.id })));
    if (job.canCancel) card.append(button('취소', () => api('cancel', { jobId: job.id })));
    if (job.canStop) card.append(button('자동 끄기', () => api('stop', { accountId: job.accountId })));
    if (job.canFeedback) for (const [rating, label] of [['good','좋음'],['ok','보통'],['bad','나쁨']]) card.append(button(label, () => { const note = prompt('평가 메모 (선택)', '') || ''; return api('feedback', { jobId: job.id, rating, note }); }));
    jobsRoot.append(card);
  }
}
document.getElementById('save').onclick = () => { sessionStorage.setItem('postgenMobileToken', tokenInput.value); load().catch(error => { message.textContent = error.message; }); };
if (tokenInput.value) load().catch(error => { message.textContent = error.message; });
