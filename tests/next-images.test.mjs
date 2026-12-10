import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { importGeneratedImage, importHandoffPng } from '../next/images.mjs';

test('host image import copies a real image and rejects mislabeled content', async () => {
  const dir = fs.mkdtempSync(path.join(path.resolve('tests'), '.host-image-'));
  const previous = process.env.POSTGEN_NEXT_DIR;
  process.env.POSTGEN_NEXT_DIR = dir;
  try {
    const source = path.join(dir, 'source.png');
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(source, image);
    const stored = await importGeneratedImage(source);
    assert.notEqual(stored, source);
    assert.deepEqual(fs.readFileSync(stored), image);
    const invalid = path.join(dir, 'invalid.png');
    fs.writeFileSync(invalid, 'not an image');
    await assert.rejects(importGeneratedImage(invalid), /content does not match/);
  } finally {
    if (previous === undefined) delete process.env.POSTGEN_NEXT_DIR;
    else process.env.POSTGEN_NEXT_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handoff image import removes PNG metadata before storing the candidate', async () => {
  const dir = fs.mkdtempSync(path.join(path.resolve('tests'), '.handoff-image-'));
  const previous = process.env.POSTGEN_NEXT_DIR;
  process.env.POSTGEN_NEXT_DIR = dir;
  try {
    const original = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==', 'base64');
    for (let offset = 8; offset < original.length;) {
      const length = original.readUInt32BE(offset), end = offset + 12 + length;
      let chunkCrc = 0xffffffff;
      for (const byte of original.subarray(offset + 4, end - 4)) { chunkCrc ^= byte; for (let bit = 0; bit < 8; bit++) chunkCrc = chunkCrc & 1 ? (chunkCrc >>> 1) ^ 0xedb88320 : chunkCrc >>> 1; }
      original.writeUInt32BE((chunkCrc ^ 0xffffffff) >>> 0, end - 4);
      offset = end;
    }
    const text = Buffer.from('tEXtLocation\0coordinates');
    let crc = 0xffffffff;
    for (const byte of text) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1; }
    const chunk = Buffer.alloc(8 + text.length);
    chunk.writeUInt32BE(text.length - 4, 0);
    text.copy(chunk, 4);
    chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
    const withMetadata = Buffer.concat([original.subarray(0, original.length - 12), chunk, original.subarray(original.length - 12)]);
    const stored = await importHandoffPng(withMetadata);
    assert.deepEqual(fs.readFileSync(stored), original);
    await assert.rejects(importHandoffPng(Buffer.from('not a PNG')), /PNG/);
  } finally {
    if (previous === undefined) delete process.env.POSTGEN_NEXT_DIR; else process.env.POSTGEN_NEXT_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
