import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareReferenceFolder, removeReferenceFolder } from '../next/handoff-references.mjs';

test('reference folder copies distinct originals under the request and rejects path traversal', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-refs-'));
  const previous = process.env.POSTGEN_NEXT_DIR;
  process.env.POSTGEN_NEXT_DIR = base;
  try {
    const first = path.join(base, 'first', 'style.png');
    const second = path.join(base, 'second', 'style.png');
    fs.mkdirSync(path.dirname(first));
    fs.mkdirSync(path.dirname(second));
    fs.writeFileSync(first, 'first');
    fs.writeFileSync(second, 'second');
    const id = 'f0a2c987-32d4-41aa-8d92-63e213d190bb';
    const folder = prepareReferenceFolder({ id, referencePaths: [first, second] });
    assert.deepEqual(fs.readdirSync(folder), ['1-style.png', '2-style.png']);
    assert.equal(fs.readFileSync(path.join(folder, '1-style.png'), 'utf8'), 'first');
    assert.equal(fs.readFileSync(path.join(folder, '2-style.png'), 'utf8'), 'second');
    assert.throws(() => prepareReferenceFolder({ id: '../outside', referencePaths: [first] }), /올바르지 않은/);
    removeReferenceFolder(id);
    assert.equal(fs.existsSync(folder), false);
    assert.equal(fs.readFileSync(first, 'utf8'), 'first');
  } finally {
    if (previous === undefined) delete process.env.POSTGEN_NEXT_DIR; else process.env.POSTGEN_NEXT_DIR = previous;
    fs.rmSync(base, { recursive: true, force: true });
  }
});
