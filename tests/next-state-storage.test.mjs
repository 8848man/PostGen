import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { emptyState, loadState, saveState } from '../next/core.mjs';

test('state saves retain two verified prior generations and guide manual recovery', () => {
  const dir = fs.mkdtempSync(path.join(path.resolve('tests'), '.postgen-state-'));
  const file = path.join(dir, 'jobs.json');
  try {
    for (let revision = 1; revision <= 4; revision++) {
      saveState({ ...emptyState(), revision }, revision - 1, file);
    }
    assert.equal(loadState(file).revision, 4);
    assert.equal(loadState(`${file}.bak1`).revision, 3);
    assert.equal(loadState(`${file}.bak2`).revision, 2);
    fs.writeFileSync(file, '{broken');
    assert.throws(() => loadState(file), error => error.message.includes('damaged') && error.message.includes(`${file}.bak1`) && error.message.includes(`${file}.bak2`));
    assert.throws(() => saveState({ ...emptyState(), revision: 5 }, 4, file), /damaged/);
    assert.equal(loadState(`${file}.bak1`).revision, 3);
    fs.unlinkSync(file);
    assert.throws(() => loadState(file), /missing.*restore a verified backup/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
