import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_SETTINGS = Object.freeze({
  monitorEnabled: true,
  sidebarDockEnabled: true,
  sidebarDockCollapsed: false,
  modelPickerEnabled: true,
  autoCompactModuleEnabled: true,
  autoCompactEnabled: false,
  autoCompactThreshold: 80,
  liveThoughtEnabled: true,
  composerPillEnabled: true,
  actionNeededEnabled: true,
  actionNeededIds: [],
  autoResumeEnabled: true,
  hideArchiveButton: false,
  noTunEnabled: false,
  noTunSource: 'auto',
  noTunProxyUrl: '',
  noTunDesktopShortcut: false,
});

export function getConfigDir() {
  return join(homedir(), '.gemini', 'config', 'agy-cockpit');
}

export function getSettingsPath(configDir = getConfigDir()) {
  return join(configDir, 'settings.json');
}

export function sanitizeSettings(raw, base = DEFAULT_SETTINGS) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const bool = (k, fallback) => (typeof src[k] === 'boolean' ? src[k] : fallback);
  const clamp = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
  };
  return {
    monitorEnabled: bool('monitorEnabled', base.monitorEnabled),
    sidebarDockEnabled: bool('sidebarDockEnabled', base.sidebarDockEnabled),
    sidebarDockCollapsed: bool('sidebarDockCollapsed', base.sidebarDockCollapsed),
    modelPickerEnabled: bool('modelPickerEnabled', base.modelPickerEnabled),
    autoCompactModuleEnabled: bool('autoCompactModuleEnabled', base.autoCompactModuleEnabled),
    autoCompactEnabled: bool('autoCompactEnabled', base.autoCompactEnabled),
    autoCompactThreshold: clamp(src.autoCompactThreshold, 40, 95, base.autoCompactThreshold),
    liveThoughtEnabled: bool('liveThoughtEnabled', base.liveThoughtEnabled),
    composerPillEnabled: bool('composerPillEnabled', base.composerPillEnabled),
    actionNeededEnabled: bool('actionNeededEnabled', base.actionNeededEnabled),
    actionNeededIds: Array.isArray(src.actionNeededIds)
      ? [...new Set(src.actionNeededIds.filter(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(id)))].slice(0, 200)
      : [...(Array.isArray(base.actionNeededIds) ? base.actionNeededIds : [])],
    autoResumeEnabled: bool('autoResumeEnabled', base.autoResumeEnabled),
    hideArchiveButton: bool('hideArchiveButton', base.hideArchiveButton),
    noTunEnabled: bool('noTunEnabled', base.noTunEnabled),
    noTunSource: src.noTunSource === 'manual' ? 'manual' : (src.noTunSource === 'auto' ? 'auto' : base.noTunSource),
    noTunProxyUrl: typeof src.noTunProxyUrl === 'string'
      ? src.noTunProxyUrl.trim().replace(/[\r\n\0"'`$<>|&;\\]/g, '').slice(0, 128)
      : base.noTunProxyUrl,
    noTunDesktopShortcut: bool('noTunDesktopShortcut', base.noTunDesktopShortcut),
  };
}

export function createSettingsStore(filePath = getSettingsPath()) {
  let cached = null;

  const saveAtomic = next => {
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, filePath);
    } catch {}
  };

  const clone = s => ({ ...s, actionNeededIds: [...(s.actionNeededIds || [])] });

  const read = () => {
    if (cached) return clone(cached);
    try {
      if (existsSync(filePath)) {
        cached = sanitizeSettings(JSON.parse(readFileSync(filePath, 'utf8')));
        return clone(cached);
      }
    } catch {}
    cached = clone(DEFAULT_SETTINGS);
    saveAtomic(cached);
    return clone(cached);
  };

  const update = patch => {
    const cur = read();
    const next = sanitizeSettings({ ...cur, ...(patch && typeof patch === 'object' ? patch : {}) }, cur);
    cached = next;
    saveAtomic(next);
    return clone(next);
  };

  const reset = () => {
    cached = clone(DEFAULT_SETTINGS);
    saveAtomic(cached);
    return clone(cached);
  };

  return { filePath, read, update, reset };
}
