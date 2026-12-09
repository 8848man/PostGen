import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveCodexBinary, codexTextArgs } from '../skill/postgen/scripts/codex-client.mjs';

test('Windows Codex resolves the native npm binary without a shell wrapper', () => {
  const root = path.resolve('C:/npm-prefix');
  const binary = path.join(root, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
  assert.equal(resolveCodexBinary({ env: { npm_config_prefix: root, Path: '' }, platform: 'win32', arch: 'x64', exists: candidate => candidate === binary }), binary);
});

test('explicit Codex executable path keeps precedence', () => {
  assert.equal(resolveCodexBinary({ env: { POSTGEN_CODEX_BIN: 'C:/tools/codex.exe' }, platform: 'win32' }), 'C:/tools/codex.exe');
});

test('Codex text generation disables local tools and starts with prompt-only input', () => {
  const args = codexTextArgs('next/draft.schema.json');
  const disabled = args.flatMap((arg, index) => arg === '--disable' ? [args[index + 1]] : []);
  assert.deepEqual(disabled, ['shell_tool', 'unified_exec', 'code_mode', 'code_mode_host', 'multi_agent', 'view_image', 'image_generation', 'apps', 'plugins']);
  assert.ok(args.includes('web_search="disabled"'));
  assert.ok(!args.includes('include_apply_patch_tool=false'));
  assert.ok(!args.includes('features.view_image_tool=false'));
  assert.deepEqual(args.slice(args.indexOf('--sandbox'), args.indexOf('--sandbox') + 2), ['--sandbox', 'read-only']);
  assert.equal(args.at(-1), '-');
  assert.ok(args.includes('--ignore-user-config'));
});
