import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { startPostingChrome, stopPostingChrome } from '../next/posting-chrome.mjs';

test('posting Chrome starts for one job and closes only that managed instance', async () => {
  let open = false;
  let launched = 0;
  let closed = 0;
  const child = Object.assign(new EventEmitter(), { exitCode: null, kill: () => { closed++; open = false; } });
  const options = {
    env: { POSTGEN_POSTING_CHROME_EXE: process.execPath, POSTGEN_POSTING_CHROME_PROFILE: 'test-profile' },
    isPortOpen: async () => open,
    launch: (_exe, args) => { launched++; assert(args.includes('--remote-debugging-port=9333')); open = true; return child; }
  };
  await startPostingChrome('job-1', options);
  await startPostingChrome('job-1', options);
  assert.equal(launched, 1);
  await assert.rejects(startPostingChrome('job-2', options), /다른 예약 등록 작업/);
  await stopPostingChrome('job-2', { connect: () => assert.fail('another job must not close Chrome') });
  await stopPostingChrome('job-1', { isPortOpen: async () => open, connect: async () => ({ newBrowserCDPSession: async () => ({ send: async command => { assert.equal(command, 'Browser.close'); closed++; open = false; } }) }) });
  assert.equal(closed, 1);
});

test('posting Chrome attaches to an existing debugging port and leaves it open', async () => {
  const options = { isPortOpen: async () => true, launch: () => assert.fail('must not launch') };
  await startPostingChrome('job-3', options);
  await startPostingChrome('job-3', options);
  await assert.rejects(startPostingChrome('job-4', options), /다른 예약 등록 작업/);
  await stopPostingChrome('job-3', { connect: () => assert.fail('must not close an existing browser') });
  await startPostingChrome('job-4', options);
  await stopPostingChrome('job-4', { connect: () => assert.fail('must not close an existing browser') });
});
