import crypto from 'node:crypto';
import { redactSensitiveText } from './redact.mjs';

const hash = value => crypto.createHash('sha256').update(value).digest('hex');

export function cleanPastedSample(value, original = false) {
  if (typeof value !== 'string') throw new Error('글 한 편 전체를 붙여 넣어 주세요.');
  const lines = value.replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd());
  const residue = /^(?:공감\s*\d*|댓글\s*\d*|구독|이웃추가|URL 복사|조회수\s*\d+|\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}(?:\s+\d{1,2}:\d{2})?)$/;
  const removed = original ? 0 : lines.filter(line => residue.test(line.trim())).length;
  const cleaned = (original ? lines : lines.filter(line => !residue.test(line.trim()))).join('\n').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
  const text = redactSensitiveText(cleaned);
  if (text.length < 300) throw new Error('글 한 편 전체를 붙여 넣어 주세요 (300자 이상).');
  return { text: text.slice(0, 20_000), removed, truncated: text.length > 20_000 };
}

export function localTraits(text) {
  const lines = text.split(/\n/).map(line => line.trim()).filter(Boolean);
  const headings = lines.filter(line => /^(?:#{1,3}\s+|\d+[.)]\s+|[①-⑳]\s*|[가-힣A-Z][^.]{0,35}:$)/u.test(line));
  const endings = { yo: 0, da: 0, nida: 0 };
  for (const sentence of text.match(/[^.!?\n]+[.!?]?/g) || []) {
    const end = sentence.trim().replace(/[.!?]+$/, '');
    if (/요$/u.test(end)) endings.yo++;
    else if (/니다$/u.test(end)) endings.nida++;
    else if (/다$/u.test(end)) endings.da++;
  }
  return { characters: text.length, paragraphs: lines.length, averageParagraph: Math.round(text.length / Math.max(1, lines.length)), headings: headings.length,
    headingStyle: headings[0]?.match(/^(?:#{1,3}|\d+[.)]|[①-⑳])/)?.[0] || null,
    listRatio: Math.round(100 * lines.filter(line => /^[-*•]\s/.test(line)).length / Math.max(1, lines.length)), endings,
    symbols: /[\p{Extended_Pictographic}✔✅]/u.test(text), tags: lines.some(line => /^#[\p{L}\p{N}_]+/u.test(line)) };
}

export function sampleBasis(registry, accountId) {
  const samples = registry.samples.filter(item => item.accountId === accountId && item.basis === true).slice(0, 3);
  if (!samples.length) return null;
  const traits = samples.map(sample => sample.localTraits || localTraits(sample.sourceRef));
  const ranges = Object.fromEntries(['characters', 'paragraphs', 'averageParagraph', 'headings', 'listRatio'].map(key => [key, [Math.min(...traits.map(item => item[key])), Math.max(...traits.map(item => item[key]))]]));
  const excerpts = []; let remaining = 8_000;
  for (const sample of samples) if (sample.rights === 'owned' && remaining) { const text = redactSensitiveText(sample.sourceRef).slice(0, Math.min(4_000, remaining)); excerpts.push({ id: sample.id, text }); remaining -= text.length; }
  const record = { sampleIds: samples.map(item => item.id), samples: samples.map(item => ({ id: item.id, revision: item.revision, textSha256: item.textSha256 || hash(item.sourceRef) })),
    localTraitsSha256: hash(JSON.stringify(traits)), ranges, imageStyles: (registry.styleImages || []).filter(item => item.accountId === accountId && item.active).map(item => ({ id: item.id, sha256: item.sha256 })) };
  return { record, ranges, excerpts, approvedRules: samples.filter(item => item.status === 'approved').flatMap(item => item.rules), publicStyleCount: samples.filter(item => item.rights === 'public_style').length };
}

export function sampleLengthCheck(body, basis) {
  const min = basis?.ranges?.characters?.[0];
  return min && body.length < min * .6 ? { code: 'length_below_sample', message: `샘플 길이 범위보다 많이 짧습니다 (${body.length}/${min}자).` } : null;
}
