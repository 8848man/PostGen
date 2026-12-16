import test from 'node:test';
import assert from 'node:assert/strict';
import { xAccountMismatchMessage } from '../next/social-composer.mjs';

test('X mismatch reports the username read from the account switcher', () => {
  assert.equal(xAccountMismatchMessage('Me @my_name', 'my_name'), null);
  assert.match(xAccountMismatchMessage('Someone @other_name', 'my_name'), /account shown on screen: @other_name/);
  assert.match(xAccountMismatchMessage('Someone @my_name_extra', 'my_name'), /@my_name_extra/);
});
