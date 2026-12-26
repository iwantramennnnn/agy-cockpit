import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAutoResumeEngine } from './auto_resume.mjs';
import { startCockpitInjector } from './cdp_injector.mjs';
import { ensureLoopbackNoProxy } from './loopback_fetch.mjs';
import { createSettingsStore, getConfigDir } from './settings.mjs';
import { createNoTunBridge } from './no_tun.mjs';
import { createTelemetryEngine, getConversationDirs } from './telemetry.mjs';
import { createSidecarHtml, createSidecarScript } from './sidecar_ui.mjs';

const execFileAsync = promisify(execFile);

function installEpipeGuard(proc = process) {
  const isEpipe = err => err?.code === 'EPIPE';
  for (const s of [proc.stdout, proc.stderr]) {
    s?.on?.('error', err => { if (!isEpipe(err)) throw err; });
  }
  const fatal = err => {
    if (isEpipe(err)) return;
    try { console.error('[agy-cockpit] fatal:', err); } catch {}
    proc.exit(1);
  };
  proc.on('uncaughtException', fatal);
  proc.on('unhandledRejection', fatal);
}

export function getProductRoots(dataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
  const out = [];
  const push = d => { if (d && !out.includes(d)) out.push(d); };
  if (dataDir) {
    const root = resolve(dataDir);
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') { push(dirname(dir)); break; }
    }
    push(root);
  }
  for (const p of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    push(join(homedir(), '.gemini', p));
  }
  return out;
}

export function getRelaunchCommand(platform = process.platform) {
  if (platform === 'darwin') {
    return 'open -a Antigravity --args --remote-debugging-port=0 --remote-debugging-address=127.0.0.1';
  }
  if (platform === 'win32') {
    return 'Antigravity.exe --remote-debugging-port=0 --remote-debugging-address=127.0.0.1';
  }
  return 'antigravity --remote-debugging-port=0 --remote-debugging-address=127.0.0.1';
}

/**
 * Generates a macOS relaunch script that escapes Antigravity's process tree via launchd
 * (`launchctl submit`) and uses `open -a Antigravity --args ...` so macOS reliably reopens
 * Antigravity in ~2 seconds instead of dying when the sidecar shuts down.
 */
export function buildMacRelaunchScript(label = 'com.agycockpit.relaunch') {
  return [
    '#!/usr/bin/env bash',
    'trap "" HUP TERM',
    'sleep 0.9',
    'osascript -e \'tell application "Antigravity" to quit\' >/dev/null 2>&1 || true',
    'for i in $(seq 1 32); do',
    '  sleep 0.25',
    '  pgrep -x "Antigravity" >/dev/null 2>&1 || break',
    'done',
    'if pgrep -x "Antigravity" >/dev/null 2>&1; then',
    '  pkill -TERM -x "Antigravity" >/dev/null 2>&1 || true',
    '  sleep 1.2',
    'fi',
    'sleep 0.35',
    'open -a Antigravity --args --remote-debugging-port=0 --remote-debugging-address=127.0.0.1',
    `/bin/launchctl remove ${label} >/dev/null 2>&1 || true`,
    '',
  ].join('\n');
}

export async function scheduleRelaunchWithCdp({
  platform = process.platform,
  configDir = getConfigDir(),
  execFileImpl = execFileAsync,
  spawnImpl = spawn,
} = {}) {
  mkdirSync(configDir, { recursive: true });
  if (platform === 'darwin') {
    const label = 'com.agycockpit.relaunch';
    const scriptPath = join(configDir, 'relaunch_cdp.sh');
    writeFileSync(scriptPath, buildMacRelaunchScript(label), { encoding: 'utf8', mode: 0o755 });
    // Submit to launchd (PID 1) so Antigravity quitting never kills the relaunch script
    try {
      await execFileImpl('/bin/launchctl', ['remove', label], { timeout: 2000 }).catch(() => {});
      await execFileImpl('/bin/launchctl', ['submit', '-l', label, '--', '/bin/bash', scriptPath], { timeout: 3000 });
      return { ok: true, method: 'launchctl', message: 'Relaunching Antigravity with debug port via launchd (~2s)…' };
    } catch {
      const child = spawnImpl('/bin/bash', [scriptPath], { detached: true, stdio: 'ignore' });
      child.unref();
      return { ok: true, method: 'detached', message: 'Relaunching Antigravity with debug port (~2s)…' };
    }
  }
  return {
    ok: false,
    message: `Please quit Antigravity and run: ${getRelaunchCommand(platform)}`,
  };
}

async function main() {
  installEpipeGuard();
  ensureLoopbackNoProxy();

  const productRoots = getProductRoots();
  const settingsStore = createSettingsStore();
  const noTun = createNoTunBridge({
    configDir: getConfigDir(),
    getSettings: () => settingsStore.read(),
  });
  const telemetry = createTelemetryEngine({
    conversationDirs: getConversationDirs(),
    daemonDirs: productRoots.map(r => join(r, 'daemon')),
  });

  let ackClientRev = 0;
  let sidecarRev = 0;
  let lastStatus = { cdpState: 'unknown', pageCount: 0, attachedCount: 0, bundleBytes: 0 };
  let injectorRef = null;
  let latestQuotas = [];

  const fetchQuotasTracked = async (opts = { force: false }) => {
    const q = await telemetry.fetchQuota(opts);
    if (Array.isArray(q) && q.length) latestQuotas = q;
    return q;
  };

  const autoResume = createAutoResumeEngine({
    getEnabled: () => settingsStore.read().autoResumeEnabled !== false,
    fetchQuotas: fetchQuotasTracked,
    getConversationMetrics: cid => telemetry.getConversationMetrics(cid),
    cdpSubmitImpl: (cid, text) => injectorRef?.submitPrompt?.(cid, text),
    onChange: () => { void injectorRef?.tick(); },
  });
  autoResume.start();

  const handleInvoke = async (payload = {}) => {
    const action = String(payload.action || '');
    const replyId = payload.replyId || '';
    if (action === 'updateSettings' && payload.patch && typeof payload.patch === 'object') {
      const rev = Number(payload.clientRev);
      if (Number.isFinite(rev) && rev > ackClientRev) ackClientRev = rev;
      settingsStore.update(payload.patch);
      void injectorRef?.tick();
      return { replyId, data: { ok: true } };
    }
    if (action === 'toggleAutoResume') {
      const res = await autoResume.toggleConversation(payload.conversationId || '', {
        enabled: typeof payload.enabled === 'boolean' ? payload.enabled : undefined,
        pool: payload.pool || 'auto',
        window: payload.window || '5h',
        resumePrompt: typeof payload.resumePrompt === 'string' ? payload.resumePrompt : '',
      });
      void injectorRef?.tick();
      return { replyId, data: res };
    }
    if (action === 'refreshLive') {
      await fetchQuotasTracked({ force: true });
      await autoResume.tick({ forceQuota: false });
      void injectorRef?.tick();
      return { replyId, data: { ok: true } };
    }
    if (action === 'getDashboard') {
      const data = telemetry.getUsageDashboard({ force: Boolean(payload.force) });
      return { replyId, data };
    }
    if (action === 'relaunchNoTun') {
      const res = await noTun.scheduleRelaunch('notun');
      return { replyId, data: res };
    }
    if (action === 'relaunchDirect') {
      const res = await noTun.scheduleRelaunch('direct');
      return { replyId, data: res };
    }
    return { replyId, data: null };
  };

  const injector = startCockpitInjector({
    productRoots,
    getSettings: () => settingsStore.read(),
    getSettingsMeta: () => ({ ackClientRev, sidecarRev }),
    getQuotas: () => fetchQuotasTracked({ force: false }),
    getLiveTelemetry: convId => {
      const cleanCid = String(convId || '').trim();
      return {
        context: telemetry.getConversationMetrics(cleanCid),
        today: telemetry.getTodaySummary(),
        noTun: noTun.getSafetyNetSignal(),
        autoResume: autoResume.getClientPayload(latestQuotas),
      };
    },
    onInvoke: handleInvoke,
    onStatus: st => { lastStatus = st; },
  });
  injectorRef = injector;

  if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT && process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
    const { SidecarApp } = await import('sidecar_sdk');
    const app = new SidecarApp();
    const html = createSidecarHtml();
    const script = createSidecarScript();

    app.page('/', () => html);
    app.page('/app.js', () => script);

    app.api('/api/state', async () => {
      const convId = injector.getActiveConvId();
      const [quotas, noTunStatus] = await Promise.all([
        fetchQuotasTracked({ force: false }),
        noTun.getStatus({ force: false }),
      ]);
      return {
        ...lastStatus,
        cdpState: injector.status(),
        cdpError: injector.lastError(),
        bundleBytes: injector.bundleBytes(),
        relaunchCommand: getRelaunchCommand(),
        settings: settingsStore.read(),
        noTun: noTunStatus,
        autoResume: autoResume.getClientPayload(quotas),
        live: {
          context: telemetry.getConversationMetrics(convId),
          quotas,
          today: telemetry.getTodaySummary(),
          noTun: noTun.getSafetyNetSignal(),
        },
      };
    }, 'GET');

    app.api('/api/auto-resume/toggle', async data => {
      const res = await autoResume.toggleConversation(data?.conversationId || injector.getActiveConvId(), {
        enabled: typeof data?.enabled === 'boolean' ? data.enabled : undefined,
        pool: data?.pool || 'auto',
        window: data?.window || '5h',
        resumePrompt: typeof data?.resumePrompt === 'string' ? data.resumePrompt : '',
      });
      void injector.tick();
      return { ...res, autoResume: autoResume.getClientPayload(latestQuotas) };
    }, 'POST');

    app.api('/api/settings', data => {
      const next = settingsStore.update(data || {});
      sidecarRev++;
      void injector.tick();
      return { ok: true, settings: next };
    }, 'POST');

    app.api('/api/notun', async data => {
      const next = settingsStore.update(data || {});
      const applied = await noTun.applySettings(next);
      sidecarRev++;
      void injector.tick();
      return { ok: applied.ok, settings: next, noTun: applied.status };
    }, 'POST');

    app.api('/api/notun/test', async data => noTun.testConnectivity(data?.proxyUrl || ''), 'POST');
    app.api('/api/notun/reveal', async () => noTun.revealInFinder(), 'POST');

    app.api('/api/notun/relaunch', async data => {
      const mode = data?.mode === 'direct' ? 'direct' : 'notun';
      if (mode === 'notun') {
        const next = settingsStore.update({ noTunEnabled: true });
        await noTun.applySettings(next);
      }
      return noTun.scheduleRelaunch(mode);
    }, 'POST');

    app.api('/api/refresh', async () => {
      await telemetry.fetchQuota({ force: true });
      void injector.tick();
      return { ok: true };
    }, 'POST');

    app.api('/api/compact', async () => ({ ok: await injector.triggerCompact() }), 'POST');
    app.api('/api/open-monitor', async () => ({ ok: await injector.openMonitor() }), 'POST');
    app.api('/api/relaunch-cdp', async () => scheduleRelaunchWithCdp(), 'POST');

    await app.run();
  }

  let stopping = false;
  const shutdown = async reason => {
    if (stopping) return;
    stopping = true;
    console.log('[agy-cockpit] stopping:', reason);
    try {
      autoResume.stop();
      await injector.stop();
      telemetry.close();
    }
    finally { process.exit(0); }
  };
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => void shutdown(sig));
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  void main();
}
