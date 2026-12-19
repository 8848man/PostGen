import path from 'node:path';
import { imageRequest } from './assets-standard.mjs';

export function styleImageRequest(standard, registry, job, image) {
  const position = `본문 ${image.afterParagraph}번째 문단 뒤`;
  if (standard) return imageRequest(standard, { position, scene: image.description, kind: image.kind });
  const kind = ['chart', 'diagram'].includes(image.kind) ? 'chart' : 'illustration';
  const recorded = job.draft?.sampleBasis?.imageStyles;
  const eligible = (registry.styleImages || []).filter(item => item.accountId === job.accountId && (recorded ? recorded.some(snapshot => snapshot.id === item.id && snapshot.sha256 === item.sha256) : item.active));
  let styles = eligible.filter(item => item.kind === kind).sort((a, b) => a.order - b.order).slice(0, 3);
  const fallback = kind === 'chart' && !styles.length;
  if (fallback) styles = eligible.filter(item => item.kind === 'illustration').sort((a, b) => a.order - b.order).slice(0, 1);
  const references = styles.map((item, index) => `[${index + 1}] ${path.basename(item.storedPath)} (스타일 샘플${fallback ? ', 색감만 참고' : ''})`).join(', ');
  const publicStyle = styles.some(item => item.rights === 'public_style');
  const instruction = styles.length ? '첨부한 스타일 샘플의 색감·선·질감·채색 방식·화면 밀도를 따르세요. 샘플 속 인물·사물·구도·글자는 그리지 마세요. 장면만 새로 그리세요.' : '깔끔한 평면 일러스트로 장면만 새로 그리세요.';
  const text = ['## 이미지 요청', `- 들어갈 자리: ${position}`, `- 장면: ${image.description}`, ...(references ? [`- 참조 이미지로 첨부: ${references}`] : []),
    `- 지시: ${instruction}${fallback ? ' 단순한 평면 도식으로 그리세요.' : ''}${publicStyle ? ' 일반적인 색·질감만 참고, 구도·인물·캐릭터를 따라 그리지 마세요.' : ''}`,
    '- 형식: 가로형, 글자 없이(차트·도식은 필요한 라벨만 한국어로)'].join('\n');
  return { text, referencePaths: styles.slice(0, 3).map(item => item.storedPath) };
}
