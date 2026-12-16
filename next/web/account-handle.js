const SOCIAL_CHANNELS = new Set(['x', 'linkedin', 'instagram', 'reddit']);

export function socialHandleValid(channel, handle) {
  if (!SOCIAL_CHANNELS.has(channel)) return true;
  return typeof handle === 'string' && (channel === 'x' ? /^[A-Za-z0-9_]{1,15}$/ : /^[A-Za-z0-9._-]{1,80}$/).test(handle);
}

export function legacySocialHandleNotice(account) {
  if (!SOCIAL_CHANNELS.has(account.channel) || typeof account.handle !== 'string' || !account.handle.includes('@')) return '';
  return `${account.handle}: 등록된 계정 ID가 이메일 또는 @ 포함 값입니다. 실제 프로필의 사용자명(@ 제외)으로 계정을 새로 등록하고 새 글에서는 그 계정을 선택하세요.`;
}
