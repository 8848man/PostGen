import test from 'node:test';
import assert from 'node:assert/strict';
import { socialHandleValid, legacySocialHandleNotice } from '../next/web/account-handle.js';

test('registration screen validates social usernames before submission', () => {
  assert.equal(socialHandleValid('x', 'my_name'), true);
  for (const url of ['https://x.com/Lattatui', 'https://www.x.com/Lattatui/', 'https://mobile.twitter.com/Lattatui?lang=ko']) assert.equal(socialHandleValid('x', url), true);
  for (const url of ['https://x.com/home', 'https://x.com/Lattatui/status/123', 'https://other.com/Lattatui', 'me@example.com']) assert.equal(socialHandleValid('x', url), false);
  assert.equal(socialHandleValid('x', '@my_name'), false);
  assert.equal(socialHandleValid('instagram', 'me@example.com'), false);
  assert.equal(socialHandleValid('x', 'a'.repeat(16)), false);
});

test('review screen tells owners of legacy email handles how to use a username', () => {
  const notice = legacySocialHandleNotice({ channel: 'x', handle: 'me@example.com' });
  assert.match(notice, /me@example.com/);
  assert.match(notice, /사용자명\(@ 제외\)/);
  assert.equal(legacySocialHandleNotice({ channel: 'x', handle: 'my_name' }), '');
});
