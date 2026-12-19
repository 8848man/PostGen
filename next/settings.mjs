import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir } from '../skill/postgen/scripts/profile.mjs';

// Codex image generation and image checks pass this model with -m; '' leaves the Codex CLI default.
export const recommendedCodexImageModel = 'gpt-6-sol';
export const validCodexModel = value => value === '' || (typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value));
const file = () => path.join(process.env.POSTGEN_NEXT_DIR || path.join(dataDir(), 'next'), 'settings.json');
// Channels the user works with. An off channel gets no drafts for new sources, is left out of counts, bulk actions
// and login checks, and its existing posts are shown greyed out. Channels not listed here count as on.
export const TOGGLE_CHANNELS = ['naver', 'tistory', 'x', 'linkedin', 'instagram', 'reddit'];
const defaultChannels = () => Object.fromEntries(TOGGLE_CHANNELS.map(channel => [channel, true]));
export const channelEnabled = (settings, channel) => settings?.channels?.[channel] !== false;
export const defaultAutoPublish = () => ({ accounts: {}, modelTransfer: null, dryRun: true, liveApproval: null });
export const defaultSettings = () => ({ schemaVersion: 'next-settings/v1', revision: 0, retentionMonths: 3, backgroundNotifications: false, autoImageCheck: false, maxImageGenerations: 3, codexImageModel: recommendedCodexImageModel, textProvider: 'handoff', imageProvider: 'handoff', channels: defaultChannels(), publishTimes: {}, autoSchedule: { enabled: false, accounts: {} }, autoPublish: defaultAutoPublish() });
export function validateSettings(value) {
  if (!['handoff', 'codex', 'claude'].includes(value?.textProvider) || !['handoff', 'manual', 'codex'].includes(value?.imageProvider)) throw new Error('Invalid provider settings');
  if (value?.schemaVersion !== 'next-settings/v1' || !Number.isInteger(value.revision) || !Number.isInteger(value.retentionMonths) || value.retentionMonths < 1 || value.retentionMonths > 3 || typeof value.backgroundNotifications !== 'boolean' || typeof value.autoImageCheck !== 'boolean' || !Number.isInteger(value.maxImageGenerations) || value.maxImageGenerations < 1 || value.maxImageGenerations > 3 || !validCodexModel(value.codexImageModel) || !value.channels || typeof value.channels !== 'object' || Object.entries(value.channels).some(([channel, on]) => !TOGGLE_CHANNELS.includes(channel) || typeof on !== 'boolean') || !value.publishTimes || typeof value.publishTimes !== 'object' || Array.isArray(value.publishTimes) || Object.entries(value.publishTimes).some(([channel, time]) => !TOGGLE_CHANNELS.includes(channel) || ['x','linkedin','instagram','reddit'].includes(channel) || (time !== '' && !/^([01]\d|2[0-3]):[0-5]0$/.test(time)))) throw new Error('Invalid next settings');
  if (!value.autoSchedule || typeof value.autoSchedule.enabled !== 'boolean' || !value.autoSchedule.accounts || typeof value.autoSchedule.accounts !== 'object' || Array.isArray(value.autoSchedule.accounts) || Object.values(value.autoSchedule.accounts).some(item => !Array.isArray(item.slots) || item.slots.length < 1 || item.slots.length > 3 || item.slots.some(time => !/^([01]\d|2[0-3]):[0-5]0$/.test(time) || Number(time.slice(0, 2)) < 7 || Number(time.slice(0, 2)) >= 23))) throw new Error('Invalid auto schedule settings');
  const auto = value.autoPublish;
  const validSlot = time => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]0$/.test(time);
  if (!auto || typeof auto !== 'object' || Array.isArray(auto) || typeof auto.dryRun !== 'boolean' || !auto.accounts || typeof auto.accounts !== 'object' || Array.isArray(auto.accounts) || Object.values(auto.accounts).some(item => !item || typeof item.enabled !== 'boolean' || !Array.isArray(item.slots) || item.slots.length < 1 || item.slots.length > 3 || new Set(item.slots).size !== item.slots.length || item.slots.some(time => !validSlot(time)) || (item.consecutiveFailures !== undefined && (!Number.isInteger(item.consecutiveFailures) || item.consecutiveFailures < 0)) || (item.disabledReason != null && typeof item.disabledReason !== 'string')) || (auto.modelTransfer !== null && (auto.modelTransfer?.service !== 'codex' || auto.modelTransfer?.scope !== 'queued-sources' || !Number.isFinite(Date.parse(auto.modelTransfer?.approvedAt)))) || (auto.liveApproval !== null && (auto.liveApproval?.enabled !== true || typeof auto.liveApproval.accountId !== 'string' || !auto.liveApproval.accountId || !Number.isFinite(Date.parse(auto.liveApproval.approvedAt))))) throw new Error('Invalid auto publish settings');
  return value;
}
// Settings saved before a field existed take that field's default.
export function loadSettings() {
  if (!fs.existsSync(file())) return defaultSettings();
  const saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
  return validateSettings({ ...defaultSettings(), ...saved, channels: { ...defaultChannels(), ...(saved.channels || {}) }, publishTimes: saved.publishTimes || {}, autoSchedule: { ...defaultSettings().autoSchedule, ...(saved.autoSchedule || {}) }, autoPublish: { ...defaultAutoPublish(), ...(saved.autoPublish || {}) } });
}
export function updateSettings(input) {
  const current = loadSettings();
  const next = validateSettings({ ...current, ...input, channels: { ...current.channels, ...(input.channels || {}) }, publishTimes: { ...current.publishTimes, ...(input.publishTimes || {}) }, autoSchedule: { ...current.autoSchedule, ...(input.autoSchedule || {}), accounts: { ...current.autoSchedule.accounts, ...(input.autoSchedule?.accounts || {}) } }, autoPublish: { ...current.autoPublish, ...(input.autoPublish || {}), accounts: { ...current.autoPublish.accounts, ...(input.autoPublish?.accounts || {}) } }, schemaVersion: 'next-settings/v1', revision: current.revision + 1 });
  const dir = path.dirname(file()); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.settings-${crypto.randomUUID()}.tmp`);
  try { fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, file()); }
  finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  return next;
}
