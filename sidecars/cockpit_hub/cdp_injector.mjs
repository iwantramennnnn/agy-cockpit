import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensureLoopbackNoProxy, loopbackFetch } from './loopback_fetch.mjs';

const execFileAsync = promisify(execFile);
const INSTANCE_TS = Date.now();
const BINDING_NAME = '__agyCockpitInvoke';
const TICK_MS = 1400;

// ---------------- Pure Exported Guard & Discovery Helpers ----------------

export function inspectQueuedItemIsCompact(item) {
  if (!item) return false;
  if (typeof item === 'string') return /^\s*\/compact(?:\s|$)/i.test(item);
  if (typeof item !== 'object') return false;
  try {
    const step = item.step && typeof item.step === 'object' ? item.step : item;
    if (typeof step.userResponse === 'string' && /^\s*\/compact(?:\s|$)/i.test(step.userResponse)) return true;
    if (typeof step.text === 'string' && /^\s*\/compact(?:\s|$)/i.test(step.text)) return true;
    const items = Array.isArray(step.items) ? step.items : [];
    for (const entry of items) {
      if (!entry || typeof entry !== 'object') continue;
      const ch = entry.chunk && typeof entry.chunk === 'object' ? entry.chunk : entry;
      if (ch.case === 'text' && typeof ch.value === 'string' && /^\s*\/compact(?:\s|$)/i.test(ch.value)) return true;
      if (ch.case === 'item' && ch.value && typeof ch.value === 'object') {
        const sc = ch.value.scopeItem;
        if (sc && sc.case === 'slashCommand') {
          const name = String(sc.value?.info?.name || sc.value?.name || '').trim().toLowerCase();
          if (name === 'compact') return true;
        }
      }
    }
  } catch {}
  return false;
}

export function evaluateAutoCompactGuard({
  threshold = 80,
  context = null,
  control = null,
  prevRecord = null,
  activeConversationId = '',
  now = Date.now(),
} = {}) {
  if (!control || control.isRunning) return { allow: false, reason: 'agent-running' };
  if (control.hasQueuedCompact) return { allow: false, reason: 'queued-compact-exists' };
  if (Number(control.queuedCount || 0) > 0) return { allow: false, reason: 'queued-messages-pending' };
  if (control.hasActiveBackgroundWork) return { allow: false, reason: 'background-work-active' };
  if (!context || typeof context !== 'object') return { allow: false, reason: 'no-context' };
  if (activeConversationId && context.conversationId && activeConversationId !== context.conversationId) {
    return { allow: false, reason: 'conversation-mismatch' };
  }
  if (context.hasPendingCompact) return { allow: false, reason: 'pending-compact-step' };
  if (context.activity?.running) return { allow: false, reason: 'telemetry-step-running' };
  if (context.compacted) return { allow: false, reason: 'already-compacted' };

  const pct = Number(context.contextPct || 0);
  if (pct <= Number(threshold ?? 80)) return { allow: false, reason: 'below-threshold' };

  if (prevRecord && typeof prevRecord === 'object') {
    const curCompleted = Number(context.completedCompactCount ?? 0);
    const prevCompleted = Number(prevRecord.completedCompactCount);
    if (Number.isFinite(prevCompleted) && prevCompleted >= 0 && curCompleted <= prevCompleted) {
      return { allow: false, reason: 'awaiting-previous-compact-completion' };
    }
    if (now - Number(prevRecord.at || 0) < 60_000) return { allow: false, reason: 'cooldown' };
    const reqCount = Number(context.requestCount || 0);
    if (reqCount > 0 && reqCount <= Number(prevRecord.reqCount || 0)) {
      return { allow: false, reason: 'no-new-requests' };
    }
  }
  return { allow: true, reason: 'ok' };
}

export function parseLsofListeningPorts(lsofStdout = '') {
  const ports = [];
  const seen = new Set();
  for (const line of String(lsofStdout || '').split(/\r?\n/)) {
    const m = /(?:127\.0\.0\.1|\[::1\]|localhost|\*):(\d+)\s+\(LISTEN\)/i.exec(line);
    if (!m) continue;
    const port = m[1];
    const n = Number.parseInt(port, 10);
    if (!Number.isInteger(n) || n < 1024 || n > 65535 || seen.has(port)) continue;
    seen.add(port);
    ports.push(port);
  }
  return ports;
}

export function parseWindowsTasklistPids(stdout = '') {
  const pids = new Set();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const m = /^"[^"]+","(\d+)"/.exec(line.trim());
    if (m) pids.add(m[1]);
  }
  return pids;
}

export function parseWindowsListeningPortsForPids(netstatStdout = '', pids = new Set()) {
  const pidSet = pids instanceof Set ? pids : new Set((Array.isArray(pids) ? pids : []).map(String));
  const ports = [];
  const seen = new Set();
  for (const line of String(netstatStdout || '').split(/\r?\n/)) {
    const m = /^\s*TCP\s+(?:127\.0\.0\.1|\[::1\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
    if (!m) continue;
    const [, port, pid] = m;
    const n = Number.parseInt(port, 10);
    if (!pidSet.has(pid) || !Number.isInteger(n) || n < 1024 || n > 65535 || seen.has(port)) continue;
    seen.add(port);
    ports.push(port);
  }
  return ports;
}

export async function discoverHostCdpPorts({
  platform = process.platform,
  execFileImpl = execFileAsync,
  excludePids = new Set([String(process.pid)]),
} = {}) {
  try {
    if (platform === 'darwin') {
      const { stdout } = await execFileImpl('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-c', 'Antigravity'], { timeout: 2500 });
      return parseLsofListeningPorts(stdout);
    }
    if (platform === 'win32') {
      const [{ stdout: tlOut }, { stdout: nsOut }] = await Promise.all([
        execFileImpl('tasklist', ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'], { timeout: 2500, windowsHide: true }),
        execFileImpl('netstat', ['-ano', '-p', 'tcp'], { timeout: 2500, windowsHide: true }),
      ]);
      const pids = parseWindowsTasklistPids(tlOut);
      for (const ex of excludePids) pids.delete(String(ex));
      return parseWindowsListeningPortsForPids(nsOut, pids);
    }
  } catch {}
  return [];
}

export function resolveDevToolsPortCandidates({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  existsImpl = existsSync,
  statImpl = statSync,
} = {}) {
  const raw = [];
  const push = p => { if (p && !raw.includes(p)) raw.push(p); };

  if (platform === 'darwin') {
    for (const dir of ['Antigravity', 'Antigravity - Insiders', 'Antigravity IDE', join('Google', 'Antigravity')]) {
      push(join(home, 'Library', 'Application Support', dir, 'DevToolsActivePort'));
    }
  } else if (platform === 'win32') {
    const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
    for (const dir of ['Antigravity', 'Antigravity - Insiders', 'Antigravity IDE']) {
      push(join(appData, dir, 'DevToolsActivePort'));
    }
  } else {
    const xdg = env.XDG_CONFIG_HOME || join(home, '.config');
    for (const p of [
      join(xdg, 'Antigravity', 'DevToolsActivePort'),
      join(xdg, 'antigravity', 'DevToolsActivePort'),
      join(home, '.config', 'Antigravity', 'DevToolsActivePort'),
      join(home, '.gemini', 'antigravity', 'DevToolsActivePort'),
    ]) push(p);
  }
  if (env.AGY_BROWSER_ACTIVE_PORT_FILE) push(env.AGY_BROWSER_ACTIVE_PORT_FILE);

  const files = raw
    .filter(p => { try { return Boolean(existsImpl(p)); } catch { return false; } })
    .map(p => ({ path: p, mtimeMs: Number(statImpl(p, { throwIfNoEntry: false })?.mtimeMs) || 0 }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map(x => x.path);

  return { files, fallbackFile: raw[0] || '' };
}

export function createComposerOriginResolver(productRoots = [], env = process.env, now = Date.now) {
  let session = null;
  return async function composerOrigin() {
    const address = env.ANTIGRAVITY_LS_ADDRESS;
    const token = env.ANTIGRAVITY_CSRF_TOKEN;
    const candidates = [];
    const match = /^(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/.exec(address || '');
    if (match && +match[2] <= 65535 && token) {
      for (const root of productRoots) {
        try {
          const hub = JSON.parse(readFileSync(join(root, 'daemon', `hub_${match[2]}.json`), 'utf8'));
          if (hub?.httpPort === +match[2]) {
            candidates.push({ host: match[1], httpPort: hub.httpPort, httpsPort: hub.httpsPort, pid: hub.pid, token });
          }
        } catch {}
      }
    } else {
      // Fallback: discover newest daemon hub_*.json when env vars aren't injected
      for (const root of productRoots) {
        const daemonDir = join(root, 'daemon');
        let files;
        try { files = readdirSync(daemonDir); } catch { continue; }
        const hubs = files
          .filter(f => f.startsWith('hub_') && f.endsWith('.json'))
          .map(f => ({ p: join(daemonDir, f), mt: statSync(join(daemonDir, f), { throwIfNoEntry: false })?.mtimeMs || 0 }))
          .sort((a, b) => b.mt - a.mt);
        for (const { p } of hubs) {
          try {
            const hub = JSON.parse(readFileSync(p, 'utf8'));
            if (hub?.httpPort && hub?.csrfToken) {
              candidates.push({ host: '127.0.0.1', httpPort: hub.httpPort, httpsPort: hub.httpsPort, pid: hub.pid, token: hub.csrfToken });
            }
          } catch {}
        }
      }
    }

    let lastFailedSig = '';
    for (const cand of candidates) {
      const origins = [new URL(`http://127.0.0.1:${cand.httpPort}`).origin];
      if (Number.isInteger(cand.httpsPort) && cand.httpsPort >= 1 && cand.httpsPort <= 65535) {
        origins.push(new URL(`https://127.0.0.1:${cand.httpsPort}`).origin);
      }
      const sig = `${cand.httpPort}|${cand.httpsPort || 0}|${cand.pid || 0}`;
      if (session && session.verified && session.sig === sig && session.token === cand.token) {
        return session.origins;
      }
      if (session && !session.verified && session.sig === sig && now() < session.retryAt) {
        continue;
      }
      try {
        const res = await loopbackFetch(`http://${cand.host}:${cand.httpPort}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': cand.token },
          body: '{}',
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        });
        await res.body?.cancel();
        if (res.ok) {
          session = { sig, token: cand.token, origins, verified: true, retryAt: 0, delay: 2000 };
          return session.origins;
        }
      } catch {}
      lastFailedSig = sig;
    }
    if (lastFailedSig) {
      const nextDelay = session?.sig === lastFailedSig ? Math.min(20_000, (session.delay || 2000) * 2) : 2000;
      session = { sig: lastFailedSig, token: '', origins: [], verified: false, retryAt: now() + nextDelay, delay: nextDelay };
    }
    return null;
  };
}

// ---------------- Compile-Once Runtime Bundle Builder ----------------

const RUNTIME_PATH = join(dirname(fileURLToPath(import.meta.url)), 'page_runtime.mjs');
let cachedBundle = null;
let lastRuntimeStatAt = 0;

const minifyCssLiteral = css => css
  .split(/(\$\{[^}]*\})/)
  .map((part, i) => (i % 2 === 1 ? part : part
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*([{}:;,>])\s*/g, '$1')
    .replace(/;}/g, '}')))
  .join('')
  .trim();

const isJsWordChar = c => Boolean(c && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '$'));

const stripJsNonStringWhitespace = code => {
  const parts = [];
  let lastCh = '';
  let lastTail = '';
  const push = s => {
    if (!s) return;
    parts.push(s);
    lastCh = s[s.length - 1];
    lastTail = (lastTail + s).slice(-14);
  };
  let i = 0;
  const n = code.length;
  const tplStack = [];
  const canStartRegex = () => {
    const trimmed = lastTail.trimEnd();
    if (!trimmed) return true;
    const ch = trimmed[trimmed.length - 1];
    if ('([{,;:?=!&|^~+-*%<>'.includes(ch)) return true;
    return /(?:^|[^a-zA-Z0-9_$])(return|case|throw|in|of|typeof|void|delete|new|else)$/.test(trimmed);
  };
  const scanTpl = () => {
    const start = i;
    while (i < n) {
      const c = code[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') {
        i++;
        push(code.slice(start, i).replace(/>\s*\n\s*</g, '><').replace(/\n[ \t]+/g, '\n'));
        return;
      }
      if (c === '$' && code[i + 1] === '{') {
        i += 2;
        push(code.slice(start, i).replace(/>\s*\n\s*</g, '><').replace(/\n[ \t]+/g, '\n'));
        tplStack.push(0);
        return;
      }
      i++;
    }
    push(code.slice(start, i));
  };
  while (i < n) {
    const ch = code[i];
    const nx = code[i + 1];
    if (ch === '}' && tplStack.length && tplStack[tplStack.length - 1] === 0) {
      tplStack.pop(); push('}'); i++; scanTpl(); continue;
    }
    if (ch === '{') { if (tplStack.length) tplStack[tplStack.length - 1]++; push('{'); i++; continue; }
    if (ch === '}') { if (tplStack.length) tplStack[tplStack.length - 1]--; push('}'); i++; continue; }
    if (ch === '"' || ch === "'") {
      const q = ch;
      const s = i++;
      while (i < n) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i++] === q) break;
      }
      push(code.slice(s, i));
      continue;
    }
    if (ch === '`') { push('`'); i++; scanTpl(); continue; }
    if (ch === '/' && nx === '/') { while (i < n && code[i] !== '\n') i++; continue; }
    if (ch === '/' && nx === '*') { i += 2; while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++; i += 2; continue; }
    if (ch === '/' && canStartRegex()) {
      const s = i++;
      let inCls = false;
      while (i < n) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code[i] === '[') inCls = true;
        else if (code[i] === ']') inCls = false;
        if (!inCls && code[i++] === '/') break;
        if (inCls) i++;
      }
      push(code.slice(s, i));
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      while (i < n && (code[i] === ' ' || code[i] === '\t')) i++;
      const next = code[i] || '';
      if ((isJsWordChar(lastCh) && isJsWordChar(next))
        || (lastCh === '+' && next === '+') || (lastCh === '-' && next === '-')
        || (lastCh === '/' && next === '/') || (lastCh === '>' && next === '>')
        || (lastCh === '<' && next === '!')) push(' ');
      continue;
    }
    if (ch === '\n') {
      while (i < n && (code[i] === '\n' || code[i] === ' ' || code[i] === '\t')) i++;
      if (lastCh && lastCh !== '\n' && lastCh !== ';' && lastCh !== '{' && lastCh !== ',') push('\n');
      continue;
    }
    const s = i++;
    while (i < n && isJsWordChar(code[i])) i++;
    push(code.slice(s, i));
  }
  return parts.join('');
};

const compactRuntimeSource = src => stripJsNonStringWhitespace(
  src
    .replace(/^\s*export\s+function\s+installCockpitRuntime/m, 'function installCockpitRuntime')
    .replace(/const nativeTokensCss = dark => `([\s\S]*?)`;/, (_, css) => `const nativeTokensCss=dark=>\`${minifyCssLiteral(css)}\`;`)
    .replace(/style\.textContent = `([\s\S]*?)`;/g, (_, css) => `style.textContent=\`${minifyCssLiteral(css)}\`;`)
    .replace(/<style>([\s\S]*?)<\/style>/g, (_, css) => `<style>${minifyCssLiteral(css)}</style>`)
    .replace(/style="([^"]*)"/g, (_, css) => `style="${minifyCssLiteral(css)}"`),
);

export function getCompiledRuntimeBundle(owner = INSTANCE_TS) {
  const now = Date.now();
  if (cachedBundle && cachedBundle.owner === owner && now - lastRuntimeStatAt < 4000) {
    return cachedBundle;
  }
  lastRuntimeStatAt = now;
  const mtimeMs = statSync(RUNTIME_PATH, { throwIfNoEntry: false })?.mtimeMs || 0;
  if (cachedBundle && cachedBundle.owner === owner && cachedBundle.mtimeMs === mtimeMs) {
    return cachedBundle;
  }
  const rawSrc = readFileSync(RUNTIME_PATH, 'utf8');
  const qSrc = compactRuntimeSource(inspectQueuedItemIsCompact.toString());
  const gSrc = compactRuntimeSource(evaluateAutoCompactGuard.toString());
  const hash = createHash('sha256').update(rawSrc + qSrc + gSrc).digest('hex').slice(0, 16);
  const cleanSrc = compactRuntimeSource(rawSrc);
  const buildCode = initialSettings => `(function(){${cleanSrc}\nreturn installCockpitRuntime(${Number(owner)},${JSON.stringify(hash)},${JSON.stringify(BINDING_NAME)},${JSON.stringify(initialSettings)},(${qSrc}),(${gSrc}));})()`;
  cachedBundle = { owner, hash, mtimeMs, rawBytes: Buffer.byteLength(cleanSrc, 'utf8'), buildCode };
  return cachedBundle;
}

// ---------------- Split-Channel CDP Injector ----------------

export function startCockpitInjector({
  productRoots = [],
  portCacheFile = join(homedir(), '.gemini', 'config', 'agy-cockpit', 'cdp-port-cache.json'),
  discoverHostPorts = discoverHostCdpPorts,
  getSettings,
  getSettingsMeta,
  getLiveTelemetry,
  getQuotas,
  onInvoke,
  onStatus,
} = {}) {
  const owner = INSTANCE_TS;
  ensureLoopbackNoProxy();
  let bundle = getCompiledRuntimeBundle(owner);
  const sockets = new Map();
  const composerOrigin = createComposerOriginResolver(productRoots);

  let cachedPages = [];
  let lastListAt = 0;
  let lastErr = '';
  let cdpState = 'unknown';
  let stopped = false;
  let busy = false;
  let tickQueued = false;
  let lastWorkingPort = '';
  let lastWrittenPort = '';
  let lastProcessScanAt = 0;
  let processScanPorts = [];

  const readPersistedPort = () => {
    if (!portCacheFile) return '';
    try {
      const p = String(JSON.parse(readFileSync(portCacheFile, 'utf8'))?.port || '').trim();
      return /^\d{1,5}$/.test(p) ? p : '';
    } catch { return ''; }
  };

  const writePersistedPort = port => {
    const p = String(port || '').trim();
    if (!portCacheFile || !p || p === lastWrittenPort) return;
    try {
      mkdirSync(dirname(portCacheFile), { recursive: true });
      writeFileSync(portCacheFile, JSON.stringify({ port: p, updatedAt: Date.now() }), 'utf8');
      lastWrittenPort = p;
    } catch {}
  };

  const logOnce = msg => {
    if (lastErr !== msg) { lastErr = msg; console.error('[agy-cockpit]', msg); }
  };

  const retire = (entry, id) => {
    if (entry.closed) return;
    entry.closed = true;
    for (const cb of entry.pending.values()) cb(undefined);
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
    if (sockets.get(id) === entry) sockets.delete(id);
  };

  const command = (entry, method, params, timeoutMs = 5000) => new Promise(resolve => {
    if (entry.ws.readyState !== 1) return resolve(undefined);
    const id = entry.nextId++;
    const timer = setTimeout(() => { entry.pending.delete(id); resolve(undefined); }, timeoutMs);
    entry.pending.set(id, msg => { clearTimeout(timer); resolve(msg?.result); });
    try { entry.ws.send(JSON.stringify({ id, method, params })); }
    catch { clearTimeout(timer); entry.pending.delete(id); resolve(undefined); }
  });

  const evaluate = async (entry, context, expression, timeoutMs = 5000, { awaitPromise = false } = {}) => {
    if (!context || context !== entry.context) return undefined;
    const res = await command(entry, 'Runtime.evaluate', {
      uniqueContextId: context,
      expression,
      returnByValue: true,
      ...(awaitPromise ? { awaitPromise: true } : {}),
    }, timeoutMs);
    return res?.result?.value;
  };

  const connect = async target => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const entry = {
      ws, pending: new Map(), nextId: 1, context: null, frameId: null,
      lastSettingsKey: '', lastLiveJson: '', lastQuotasJson: '', convId: '',
      origin: new URL(target.url).origin, closed: false, lastActiveAt: Date.now(),
    };
    await new Promise((resolve, reject) => {
      const fail = m => { clearTimeout(timer); retire(entry, target.id); reject(new Error(m)); };
      const timer = setTimeout(() => fail('ws timeout'), 2500);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => fail('ws error');
    });
    if (stopped) { retire(entry, target.id); throw new Error('stopped'); }

    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Runtime.executionContextCreated') {
          const ctx = msg.params.context;
          if (ctx.auxData?.isDefault && ctx.auxData.frameId === entry.frameId) {
            entry.context = ctx.origin === entry.origin ? ctx.uniqueId : null;
            entry.lastSettingsKey = '';
            entry.lastLiveJson = '';
            entry.lastQuotasJson = '';
          }
        } else if (
          msg.method === 'Runtime.executionContextsCleared'
          || (msg.method === 'Runtime.executionContextDestroyed' && msg.params.executionContextUniqueId === entry.context)
        ) {
          entry.context = null;
        } else if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === BINDING_NAME) {
          Promise.resolve()
            .then(() => onInvoke?.(JSON.parse(msg.params.payload)))
            .then(fb => {
              if (fb?.replyId && entry.context) {
                void evaluate(
                  entry,
                  entry.context,
                  `globalThis.__agyCockpitRuntime?.resolveInvoke(${JSON.stringify(fb.replyId)},${JSON.stringify(fb.data ?? null)})`,
                  10000,
                );
              }
              if (fb?.message && !fb?.silent && entry.context) {
                void evaluate(entry, entry.context, `globalThis.__agyCockpitRuntime?.notify(${JSON.stringify(fb.message)},${Boolean(fb.isError)})`);
              }
            })
            .catch(() => {});
        }
        const cb = entry.pending.get(msg.id);
        if (cb) { entry.pending.delete(msg.id); cb(msg); }
      } catch {}
    };
    ws.onerror = ws.onclose = () => retire(entry, target.id);
    sockets.set(target.id, entry);

    const tree = await command(entry, 'Page.getFrameTree', {});
    entry.frameId = tree?.frameTree?.frame?.id;
    if (!entry.frameId || !(await command(entry, 'Runtime.enable', {}))) {
      retire(entry, target.id);
      throw new Error('Runtime.enable failed');
    }
    await command(entry, 'Runtime.addBinding', { name: BINDING_NAME });
    return entry;
  };

  const isSameLoopbackOrigin = (targetUrl, expectedOrigins) => {
    const list = Array.isArray(expectedOrigins) ? expectedOrigins : (expectedOrigins ? [expectedOrigins] : []);
    if (!list.length) return false;
    try {
      const tu = new URL(targetUrl);
      const loop = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
      if (!loop.has(tu.hostname.toLowerCase())) return false;
      for (const exp of list) {
        try {
          const eu = new URL(exp);
          if (tu.protocol === eu.protocol && tu.port === eu.port && loop.has(eu.hostname.toLowerCase())) return true;
        } catch {}
      }
      return false;
    } catch { return false; }
  };

  const listPages = async () => {
    const now = Date.now();
    if (lastListAt && now - lastListAt < 4000) return cachedPages;

    const { files } = resolveDevToolsPortCandidates();
    const portCandidates = [];
    const seen = new Set();
    const addPort = p => {
      const s = String(p || '').trim();
      if (/^\d{1,5}$/.test(s) && Number(s) >= 1 && Number(s) <= 65535 && !seen.has(s)) {
        seen.add(s);
        portCandidates.push(s);
      }
    };
    for (const f of files) {
      try { addPort(readFileSync(f, 'utf8').split(/\r?\n/)[0].trim()); } catch {}
    }
    for (const entry of sockets.values()) {
      try { if (!entry.closed && entry.ws?.url) addPort(new URL(entry.ws.url).port); } catch {}
    }
    for (const t of cachedPages) {
      try { if (t?.webSocketDebuggerUrl) addPort(new URL(t.webSocketDebuggerUrl).port); } catch {}
    }
    if (lastWorkingPort) addPort(lastWorkingPort);
    const persisted = readPersistedPort();
    if (persisted) addPort(persisted);

    let hadCdp = false;
    const probePort = async port => {
      const res = await loopbackFetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1800), redirect: 'error' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const targets = await res.json();
      if (!Array.isArray(targets)) throw new Error('invalid /json/list');
      hadCdp = true;
      const origin = await composerOrigin();
      const loop = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
      const matched = targets.filter(t => {
        if (!origin || t?.type !== 'page' || typeof t.id !== 'string' || !t.id || !URL.canParse(t.url) || !isSameLoopbackOrigin(t.url, origin) || !URL.canParse(t.webSocketDebuggerUrl)) return false;
        const ws = new URL(t.webSocketDebuggerUrl);
        return ws.protocol === 'ws:'
          && Number(ws.port) === Number(port)
          && loop.has(ws.hostname.toLowerCase())
          && ws.pathname === '/devtools/page/' + t.id
          && !ws.username
          && !ws.password;
      });
      if (origin && matched.length === 0 && targets.some(t => t?.type === 'page')) return null;
      cachedPages = matched;
      lastListAt = now;
      cdpState = origin ? 'ok' : 'unverified';
      if (matched.length > 0) {
        lastWorkingPort = String(port);
        writePersistedPort(port);
      }
      const ids = new Set(cachedPages.map(t => t.id));
      for (const [id, entry] of sockets) {
        if (!ids.has(id) || !isSameLoopbackOrigin(entry.origin, origin)) retire(entry, id);
      }
      return cachedPages;
    };

    let lastFetchErr = null;
    for (const port of portCandidates) {
      try {
        const res = await probePort(port);
        if (res !== null) return res;
      } catch (err) {
        lastFetchErr = err;
        if (String(port) === lastWorkingPort) lastWorkingPort = '';
      }
    }

    if (now - lastProcessScanAt >= 15_000) {
      lastProcessScanAt = now;
      processScanPorts = await discoverHostPorts();
    }
    let probedExtra = false;
    for (const port of processScanPorts) {
      if (seen.has(String(port))) continue;
      addPort(port);
      probedExtra = true;
      try {
        const res = await probePort(port);
        if (res !== null) return res;
      } catch (err) { lastFetchErr = err; }
    }

    if (files.length === 0 && !hadCdp && (portCandidates.length === 0 || !probedExtra)) {
      cdpState = 'missing';
      logOnce('DevToolsActivePort not found');
      return [];
    }
    cdpState = 'unreachable';
    logOnce('CDP list failed: ' + (lastFetchErr?.message || 'unreachable'));
    return [];
  };

  const tick = async () => {
    if (stopped) return;
    if (busy) { tickQueued = true; return; }
    busy = true;
    try {
      bundle = getCompiledRuntimeBundle(owner);
      const pages = await listPages();
      const settings = getSettings ? getSettings() : {};
      const revMeta = getSettingsMeta ? getSettingsMeta() : { ackClientRev: 0, sidecarRev: 0 };
      const settingsJson = JSON.stringify(settings);
      const settingsKey = `${settingsJson}:${revMeta.ackClientRev}:${revMeta.sidecarRev}`;
      let okPages = 0;

      for (const target of pages) {
        if (stopped) break;
        try {
          const entry = sockets.get(target.id) || (await connect(target));
          const ctx = entry.context;
          if (!ctx) continue;

          const status = await evaluate(
            entry,
            ctx,
            `globalThis.__agyCockpitRuntime ? { owner: globalThis.__agyCockpitRuntime.owner, hash: globalThis.__agyCockpitRuntime.hash, convId: globalThis.__agyCockpitRuntime.readConversationId() } : null`,
          );
          if (status === undefined || stopped) continue;
          if (status?.owner > owner) { await stop(); return; }

          let convId = status?.convId || '';
          if (!status || status.owner !== owner || status.hash !== bundle.hash) {
            const installed = await evaluate(entry, ctx, bundle.buildCode(settings), 8000);
            if (installed === 'superseded') { await stop(); return; }
            if (!installed) continue;
            entry.lastSettingsKey = settingsKey;
            entry.lastLiveJson = '';
            entry.lastQuotasJson = '';
            convId = (await evaluate(entry, ctx, `globalThis.__agyCockpitRuntime?.readConversationId() || ''`)) || '';
          } else if (entry.lastSettingsKey !== settingsKey) {
            await evaluate(entry, ctx, `globalThis.__agyCockpitRuntime?.updateSettings(${settingsJson},${JSON.stringify(revMeta)})`);
            entry.lastSettingsKey = settingsKey;
          }

          if (getQuotas) {
            const quotas = await getQuotas();
            const qJson = JSON.stringify(quotas);
            if (entry.lastQuotasJson !== qJson) {
              await evaluate(entry, ctx, `globalThis.__agyCockpitRuntime?.updateQuotas(${qJson})`);
              entry.lastQuotasJson = qJson;
            }
          }
          if (getLiveTelemetry) {
            const live = await getLiveTelemetry(convId);
            const liveJson = JSON.stringify(live);
            if (entry.lastLiveJson !== liveJson) {
              await evaluate(entry, ctx, `globalThis.__agyCockpitRuntime?.updateLive(${liveJson})`);
              entry.lastLiveJson = liveJson;
            }
          }
          if (convId && convId !== entry.convId) entry.lastActiveAt = Date.now();
          entry.convId = convId || '';
          okPages++;
          lastErr = '';
        } catch (err) {
          const entry = sockets.get(target.id);
          if (entry) retire(entry, target.id);
          logOnce(`page ${target.id}: ${err.message}`);
        }
      }
      onStatus?.({ cdpState, pageCount: pages.length, attachedCount: okPages, bundleBytes: bundle.rawBytes });
    } finally {
      busy = false;
      if (tickQueued && !stopped) {
        tickQueued = false;
        void tick();
      }
    }
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await Promise.all([...sockets].map(async ([id, entry]) => {
      try {
        await evaluate(entry, entry.context, `globalThis.__agyCockpitRuntime?.owner===${owner}&&globalThis.__agyCockpitRuntime.dispose()`);
      } finally {
        retire(entry, id);
      }
    }));
  };

  const triggerCompact = async () => {
    for (const entry of sockets.values()) {
      if (!entry.context || entry.closed) continue;
      const ok = await evaluate(entry, entry.context, `globalThis.__agyCockpitRuntime?.triggerCompact({ auto: false })`, 10000, { awaitPromise: true });
      if (ok !== undefined) return Boolean(ok);
    }
    return false;
  };

  const openMonitor = async () => {
    for (const entry of sockets.values()) {
      if (!entry.context || entry.closed) continue;
      const ok = await evaluate(entry, entry.context, `globalThis.__agyCockpitRuntime?.openMonitor()`);
      if (ok !== undefined) return Boolean(ok);
    }
    return false;
  };

  const submitPrompt = async (convId, text) => {
    const cid = String(convId || '').trim();
    if (!cid || !text) return false;
    for (const entry of sockets.values()) {
      if (!entry.context || entry.closed) continue;
      const ok = await evaluate(
        entry,
        entry.context,
        `globalThis.__agyCockpitRuntime?.submitPrompt?.(${JSON.stringify(cid)},${JSON.stringify(String(text))})`,
        10000,
        { awaitPromise: true },
      );
      if (ok) return true;
    }
    return false;
  };

  const getActiveConvId = () => {
    const active = [...sockets.values()].filter(e => e.context && !e.closed);
    if (!active.length) return '';
    active.sort((a, b) => ((b.convId ? 1 : 0) - (a.convId ? 1 : 0)) || ((b.lastActiveAt || 0) - (a.lastActiveAt || 0)));
    return active[0].convId || '';
  };

  const timer = setInterval(() => { void tick(); }, TICK_MS);
  timer.unref?.();
  void tick();

  return {
    tick,
    stop,
    triggerCompact,
    openMonitor,
    submitPrompt,
    getActiveConvId,
    status: () => cdpState,
    lastError: () => lastErr,
    bundleBytes: () => bundle.rawBytes,
  };
}
