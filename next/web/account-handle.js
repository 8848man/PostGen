const SOCIAL_CHANNELS = new Set(['x', 'linkedin', 'instagram', 'reddit']);

export function socialHandleValid(channel, handle) {
  if (!SOCIAL_CHANNELS.has(channel)) return true;
  if (channel === 'x') {
    if (typeof handle !== 'string') return false;
    if (/^[A-Za-z0-9_]{1,15}$/.test(handle)) return true;
    if (!/^https:\/\//i.test(handle)) return false;
    try {
      const url = new URL(handle);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash
        && /^(?:(?:www|mobile)\.)?(?:x\.com|twitter\.com)$/i.test(url.hostname)
        && /^\/([A-Za-z0-9_]{1,15})\/?$/.test(url.pathname)
        && !['home', 'explore', 'notifications', 'messages', 'search', 'settings', 'compose', 'i'].includes(url.pathname.split('/')[1].toLowerCase());
    } catch { return false; }
  }
  return typeof handle === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(handle);
}

export function legacySocialHandleNotice(account) {
  if (!SOCIAL_CHANNELS.has(account.channel) || typeof account.handle !== 'string' || !account.handle.includes('@')) return '';
  return `${account.handle}: 등록된 계정 ID가 이메일 또는 @ 포함 값입니다. 실제 프로필의 사용자명(@ 제외)으로 계정을 새로 등록하고 새 글에서는 그 계정을 선택하세요.`;
}
