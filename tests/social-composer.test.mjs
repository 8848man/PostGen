import test from 'node:test';
import assert from 'node:assert/strict';
import { xProfileHandle, xUserIdFromTwid } from '../next/social-composer.mjs';

test('X extracts only a numeric user ID and a profile path username', () => {
  assert.equal(xUserIdFromTwid('u%3D12345'), '12345');
  assert.equal(xUserIdFromTwid('u=12345'), '12345');
  assert.equal(xUserIdFromTwid('u%3D12345%26token%3Dsecret'), null);
  assert.equal(xUserIdFromTwid('u%3Dabc'), null);
  assert.equal(xProfileHandle('/Lattatui'), 'Lattatui');
  assert.equal(xProfileHandle('/Lattatui/'), 'Lattatui');
  assert.equal(xProfileHandle('/Lattatui/status/1'), null);
});
