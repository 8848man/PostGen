import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveCodexBinary } from '../skill/postgen/scripts/codex-client.mjs';
import { assetsStandardConfig } from './assets-standard.mjs';
import { loadRegistry } from '../skill/postgen/scripts/account-registry.mjs';

const present = file => Boolean(file && fs.existsSync(file));

function codexReady() {
  try {
    const binary = resolveCodexBinary();
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    return present(binary) && present(path.join(home, 'auth.json'));
  } catch { return false; }
}

function claudeReady() {
  const binary = process.env.POSTGEN_CLAUDE_BIN || (process.platform === 'win32'
    ? path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe') : 'claude');
  return present(binary) && present(path.join(os.homedir(), '.claude', '.credentials.json'));
}

async function postingChromeReady() {
  const endpoint = process.env.POSTGEN_BROWSER_CDP_ENDPOINT || process.env.POSTGEN_EDGE_CDP_ENDPOINT;
  if (!endpoint) return false;
  try {
    const url = new URL('/json/version', endpoint);
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return false;
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return response.ok && /Chrome/i.test((await response.json()).Browser || '');
  } catch { return false; }
}

export async function recommendedSetup(connectors = { servers: [] }) {
  const assets = assetsStandardConfig();
  const registry = loadRegistry();
  const items = [
    { id: 'chrome', ready: await postingChromeReady() },
    { id: 'codex', ready: codexReady() },
    { id: 'claude', ready: claudeReady() },
    { id: 'assets', ready: present(assets.cli) },
    { id: 'mcp', ready: connectors.servers.some(server => Boolean(server.approvedFingerprint)) },
    { id: 'style', ready: registry.accounts.length > 0 && registry.accounts.every(account => present(assets.cli) || registry.samples.some(sample => sample.accountId === account.id && sample.basis === true)) }
  ];
  return { ready: items.filter(item => item.ready).length, total: items.length, items };
}
