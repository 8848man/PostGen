import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function managedSmokeImage(source) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'postgen-smoke-image-'));
  const previous = process.env.POSTGEN_NEXT_DIR;
  process.env.POSTGEN_NEXT_DIR = root;
  const imageDir = path.join(root, 'images');
  fs.mkdirSync(imageDir);
  const file = path.join(imageDir, 'smoke.png');
  fs.copyFileSync(source, file);
  return { file, close() {
    if (previous === undefined) delete process.env.POSTGEN_NEXT_DIR;
    else process.env.POSTGEN_NEXT_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  } };
}
