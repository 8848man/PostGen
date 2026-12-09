// Keep source snapshots and generated prose free of common credentials and personal identifiers.
// Redaction happens before persistence; the same scanner gates approval and reservation of old jobs.
const patterns = [
  ['secret', /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b/g],
  ['resident-id', /\b\d{6}-?[1-8]\d{6}\b/g],
  ['email', /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi],
  ['phone', /\b01[016789]-?\d{3,4}-?\d{4}\b/g]
];

export function redactSensitiveText(value) {
  if (typeof value !== 'string') return value;
  const keyed = value.replace(/\b((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|비밀번호|토큰)\s*[:=]\s*["']?)([^\s"',;]{8,})/gi, (_whole, key) => `${key}[REDACTED:secret]`);
  return patterns.reduce((text, [kind, pattern]) => text.replace(pattern, `[REDACTED:${kind}]`), keyed);
}

export function assertSafePublication(job) {
  const content = [
    ...(job.sources || []).map(source => source.text),
    job.draft?.title, job.draft?.body,
    ...(job.draft?.headings || []),
    ...(job.draft?.claims || []).map(claim => claim.text),
    ...(job.draft?.images || []).map(image => image.description)
  ];
  if (content.some(text => typeof text === 'string' && redactSensitiveText(text) !== text)) {
    throw new Error('Sensitive content remains in source or draft; redact and review before approval or reservation');
  }
}
