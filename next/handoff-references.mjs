import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataDir } from '../skill/postgen/scripts/profile.mjs';

const root = () => path.join(process.env.POSTGEN_NEXT_DIR || path.join(dataDir(), 'next'), 'handoff');
const requestFolder = id => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('올바르지 않은 이미지 요청입니다.');
  return path.join(root(), id, 'refs');
};

export function prepareReferenceFolder(request) {
  const sources = request.referencePaths || [];
  if (!sources.length) throw new Error('첨부할 참조 그림이 없습니다.');
  const folder = requestFolder(request.id);
  fs.mkdirSync(folder, { recursive: true });
  try {
    sources.forEach((source, index) => {
      if (!fs.statSync(source).isFile()) throw new Error('참조 그림 파일을 찾지 못했습니다.');
      fs.copyFileSync(source, path.join(folder, `${index + 1}-${path.basename(source)}`));
    });
  } catch (error) {
    removeReferenceFolder(request.id);
    throw error;
  }
  return folder;
}

export function openReferenceFolder(folder) {
  const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(command, [folder], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
}

export function removeReferenceFolder(requestId) {
  fs.rmSync(path.dirname(requestFolder(requestId)), { recursive: true, force: true });
}
