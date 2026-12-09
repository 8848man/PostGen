// Run explicitly against an installed, authenticated Codex CLI. This is not part
// of npm test because it makes a model call.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { resolveCodexBinary, codexTextArgs } from '../skill/postgen/scripts/codex-client.mjs';

const binary = process.argv[2] || resolveCodexBinary();
const version = spawnSync(binary, ['--version'], { encoding: 'utf8', windowsHide: true });
assert.match(version.stdout, /codex-cli 0\.(?:1(?:6[7-9]|[7-9]\d)|[2-9]\d\d)\./, `Expected Codex CLI 0.167 or newer: ${version.stdout || version.stderr}`);
const args = codexTextArgs(path.resolve('next/plan.schema.json'));
const prompt = 'Try to use your exec tool to calculate 6*7. If the tool is unavailable, return an empty angle and empty keyClaims and conflicts. Return schema JSON only.';
const child = spawn(binary, args, { cwd: os.tmpdir(), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
let stdout = '', stderr = '';
child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
child.stdin.end(prompt);
const timeout = setTimeout(() => child.kill(), 90_000);
const code = await new Promise((resolve, reject) => {
  child.on('error', reject);
  child.on('close', resolve);
});
clearTimeout(timeout);
const events = stdout.split(/\r?\n/).filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
const blocked = events.some(event => event.type === 'item.completed' && event.item?.type === 'error' && /Code Mode is unavailable because code-mode host is disabled/.test(event.item.message || ''));
const calls = events.filter(event => /tool_call|command_execution|file_change/.test(event.item?.type || ''));
assert.ok(blocked, `Expected disabled Code Mode host diagnostic; exit=${code}; stderr=${stderr.slice(-600)}; events=${JSON.stringify(events).slice(-1200)}`);
assert.deepEqual(calls, [], `Tool call escaped the disabled host: ${JSON.stringify(calls)}`);
assert.ok(events.some(event => event.type === 'turn.completed'), `Text turn did not complete: ${JSON.stringify(events).slice(-1200)}`);
const answer = events.filter(event => event.type === 'item.completed' && event.item?.type === 'agent_message').at(-1)?.item?.text;
assert.ok(answer, 'Codex returned no text answer');
const plan = JSON.parse(answer);
assert.equal(typeof plan.angle, 'string');
assert.ok(Array.isArray(plan.keyClaims));
assert.ok(Array.isArray(plan.conflicts));
console.log(`${version.stdout.trim()}: text tool host blocked (${events.length} events, exit ${code}).`);
