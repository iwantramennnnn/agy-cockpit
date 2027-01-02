import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensureLoopbackNoProxy, loopbackFetch } from './loopback_fetch.mjs';
import { getConfigDir } from './settings.mjs';
import { formatResetCountdown, normalizeUsageLimits, readUsageLimits } from './usage_limits.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_RESUME_PROMPT =
  'Usage limit has reset. Please pick up right where you left off and continue the task.';

const CONV_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;
const RESUME_COOLDOWN_MS = 120_000;
const MIN_WAIT_AFTER_EXHAUST_MS = 15_000;
const MAX_ARMED_ENTRIES = 50;

export function getAutoResumePath(configDir = getConfigDir()) {
  return join(configDir, 'auto_resume.json');
}

export function isValidConversationId(id) {
  return typeof id === 'string' && CONV_ID_RE.test(id.trim());
}

export function normalizePoolChoice(pool, modelName = '') {
  const p = String(pool || 'auto').trim().toLowerCase();
  if (p === 'gemini') return 'gemini';
  if (p === '3p' || p === 'claude' || p === 'gpt' || p === 'openai' || p === 'anthropic') return '3p';
  const m = String(modelName || '').toLowerCase();
  if (/claude|sonnet|opus|haiku|gpt|codex|\bo[134]\b/.test(m)) return '3p';
  return 'gemini';
}

export function sanitizeResumePrompt(prompt) {
  const clean = String(prompt ?? '').replace(/\0/g, '').trim().slice(0, 800);
  return clean || DEFAULT_RESUME_PROMPT;
}

function clampPct(v, min, max, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n * 10) / 10)) : fallback;
}

export function sanitizeAutoResumeEntry(raw, fallbackCid = '') {
  if (!raw || typeof raw !== 'object') return null;
  const cid = String(raw.conversationId || fallbackCid || '').trim();
  if (!isValidConversationId(cid)) return null;
  const win = String(raw.window || '5h').trim().toLowerCase() === 'weekly' ? 'weekly' : '5h';
  const state = raw.armedState === 'waiting_reset' ? 'waiting_reset' : 'armed';
  return {
    conversationId: cid,
    enabled: raw.enabled !== false,
    pool: normalizePoolChoice(raw.pool || 'gemini'),
    window: win,
    continuous: raw.continuous !== false,
    resumePrompt: sanitizeResumePrompt(raw.resumePrompt),
    armedAt: Number.isFinite(Number(raw.armedAt)) ? Number(raw.armedAt) : Date.now(),
    armedState: state,
    pauseThresholdPct: clampPct(raw.pauseThresholdPct, 0, 95, 5),
    sawExhaustedAt: Number.isFinite(Number(raw.sawExhaustedAt)) ? Number(raw.sawExhaustedAt) : 0,
    exhaustedResetTime: typeof raw.exhaustedResetTime === 'string' ? raw.exhaustedResetTime.slice(0, 64) : '',
    lowestRemainingPct: clampPct(raw.lowestRemainingPct, 0, 100, 100),
    explicitAwaitReset: Boolean(raw.explicitAwaitReset),
    lastResumedAt: Number.isFinite(Number(raw.lastResumedAt)) ? Number(raw.lastResumedAt) : 0,
    resumeCount: Math.max(0, Math.round(Number(raw.resumeCount) || 0)),
    lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 240) : '',
    title: typeof raw.title === 'string' ? raw.title.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 80) : '',
  };
}

export function sanitizeAutoResumeDoc(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const entries = {};
  const rawEntries = src.entries && typeof src.entries === 'object' ? src.entries : {};
  let count = 0;
  for (const [k, v] of Object.entries(rawEntries)) {
    if (count >= MAX_ARMED_ENTRIES) break;
    const clean = sanitizeAutoResumeEntry(v, k);
    if (clean && clean.enabled) {
      entries[clean.conversationId] = clean;
      count++;
    }
  }
  return { version: 1, updatedAt: Number(src.updatedAt) || 0, entries };
}

/**
 * Disk-backed Auto-Resume store that automatically reloads when another process
 * (such as the MCP server) updates auto_resume.json atomically.
 */
export function createAutoResumeStore(filePath = getAutoResumePath()) {
  let cachedDoc = null;
  let cachedSig = '';

  const statSig = () => {
    try {
      const st = statSync(filePath);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return '';
    }
  };

  const cloneDoc = doc => ({
    version: 1,
    updatedAt: doc.updatedAt || 0,
    entries: Object.fromEntries(
      Object.entries(doc.entries || {}).map(([k, v]) => [k, { ...v }]),
    ),
  });

  const saveAtomic = doc => {
    const next = sanitizeAutoResumeDoc({ ...doc, updatedAt: Date.now() });
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, filePath);
      cachedDoc = next;
      cachedSig = statSig();
    } catch {}
    return cloneDoc(next);
  };

  const read = () => {
    const sig = statSig();
    if (cachedDoc && sig === cachedSig) return cloneDoc(cachedDoc);
    if (!sig) {
      cachedDoc = { version: 1, updatedAt: 0, entries: {} };
      cachedSig = '';
      return cloneDoc(cachedDoc);
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      cachedDoc = sanitizeAutoResumeDoc(parsed);
      cachedSig = sig;
      return cloneDoc(cachedDoc);
    } catch {
      cachedDoc = { version: 1, updatedAt: 0, entries: {} };
      cachedSig = sig;
      return cloneDoc(cachedDoc);
    }
  };

  const mutate = fn => {
    const cur = read();
    const res = fn(cur);
    const saved = saveAtomic(cur);
    return { doc: saved, result: res };
  };

  const setArmed = (conversationId, {
    enabled = true,
    pool = 'auto',
    modelName = '',
    window = '5h',
    continuous = true,
    resumePrompt = '',
    pauseThresholdPct = 5,
    awaitReset = false,
    currentRemainingPct = null,
    currentResetTime = '',
    title = '',
    nowMs = Date.now(),
  } = {}) => {
    const cid = String(conversationId || '').trim();
    if (!isValidConversationId(cid)) {
      return { ok: false, error: 'Valid conversation_id is required.' };
    }
    const { doc, result } = mutate(d => {
      if (!enabled) {
        const existed = Boolean(d.entries[cid]);
        delete d.entries[cid];
        return { enabled: false, existed, entry: null };
      }
      const prev = d.entries[cid];
      const resolvedPool = pool && pool !== 'auto'
        ? normalizePoolChoice(pool)
        : (prev?.pool || normalizePoolChoice('auto', modelName));
      const thresh = clampPct(pauseThresholdPct, 0, 95, prev?.pauseThresholdPct ?? 5);
      const rem = Number.isFinite(Number(currentRemainingPct)) ? clampPct(currentRemainingPct, 0, 100, 100) : null;
      const alreadyLow = rem !== null && rem <= thresh;
      const startWaiting = Boolean(awaitReset || alreadyLow);
      const entry = sanitizeAutoResumeEntry({
        conversationId: cid,
        enabled: true,
        pool: resolvedPool,
        window: window || prev?.window || '5h',
        continuous: typeof continuous === 'boolean' ? continuous : (prev?.continuous ?? true),
        resumePrompt: resumePrompt ? sanitizeResumePrompt(resumePrompt) : (prev?.resumePrompt || DEFAULT_RESUME_PROMPT),
        armedAt: prev?.armedAt || nowMs,
        armedState: startWaiting ? 'waiting_reset' : 'armed',
        pauseThresholdPct: thresh,
        sawExhaustedAt: startWaiting ? (prev?.sawExhaustedAt || nowMs) : 0,
        exhaustedResetTime: startWaiting ? (currentResetTime || prev?.exhaustedResetTime || '') : '',
        lowestRemainingPct: rem !== null ? rem : (prev?.lowestRemainingPct ?? 100),
        explicitAwaitReset: Boolean(awaitReset),
        lastResumedAt: prev?.lastResumedAt || 0,
        resumeCount: prev?.resumeCount || 0,
        lastError: '',
        title: title || prev?.title || '',
      }, cid);
      d.entries[cid] = entry;
      return { enabled: true, existed: Boolean(prev), entry };
    });
    return { ok: true, ...result, armedCount: Object.keys(doc.entries).length };
  };

  const getEntry = cid => {
    const clean = String(cid || '').trim();
    if (!clean) return null;
    const doc = read();
    return doc.entries[clean] || null;
  };

  const listEntries = () => Object.values(read().entries);

  const removeEntry = cid => {
    const clean = String(cid || '').trim();
    if (!clean) return false;
    let removed = false;
    mutate(d => {
      if (d.entries[clean]) {
        delete d.entries[clean];
        removed = true;
      }
    });
    return removed;
  };

  const updateEntry = (cid, patch) => {
    const clean = String(cid || '').trim();
    if (!clean) return null;
    const { result } = mutate(d => {
      const prev = d.entries[clean];
      if (!prev) return null;
      const next = sanitizeAutoResumeEntry({ ...prev, ...(patch || {}), conversationId: clean }, clean);
      if (!next || !next.enabled) {
        delete d.entries[clean];
        return null;
      }
      d.entries[clean] = next;
      return next;
    });
    return result;
  };

  return { filePath, read, setArmed, getEntry, listEntries, removeEntry, updateEntry };
}

// ---------------- Pure State Transition Evaluator ----------------

export function pickPoolWindow(normalizedSnapshot, poolId = 'gemini', windowName = '5h') {
  const pools = Array.isArray(normalizedSnapshot?.pools) ? normalizedSnapshot.pools : [];
  if (!pools.length) return { pool: null, target: null, weekly: null };
  const pool = pools.find(p => p.id === poolId) || pools[0];
  const target = windowName === 'weekly' ? (pool.weekly || pool.fiveHour) : (pool.fiveHour || pool.weekly);
  return { pool, target, weekly: pool.weekly || null };
}

/**
 * Pure state-machine step for a single armed Auto-Resume entry given current normalized quotas.
 * Returns { action: 'none' | 'update' | 'resume', patch, reason, resetInHuman, remainingPct }.
 */
export function evaluateAutoResumeEntry(entry, normalizedSnapshot, nowMs = Date.now()) {
  if (!entry || !entry.enabled) return { action: 'none', patch: null, reason: 'disabled' };
  const { pool, target, weekly } = pickPoolWindow(normalizedSnapshot, entry.pool, entry.window);
  if (!pool || !target) return { action: 'none', patch: null, reason: 'quota-unavailable' };

  const rem = Number(target.remainingPct);
  const weeklyBlocked = entry.window === '5h' && weekly && Number(weekly.remainingPct) <= 0.5;
  const threshold = Number(entry.pauseThresholdPct ?? 5);
  const resetTime = target.resetTime || '';
  const effectiveResetIso = weeklyBlocked && weekly?.resetTime ? weekly.resetTime : resetTime;
  const resetInHuman = formatResetCountdown(effectiveResetIso, nowMs).resetInHuman;

  if (entry.armedState !== 'waiting_reset') {
    const isExhausted = rem <= threshold || weeklyBlocked;
    if (isExhausted) {
      return {
        action: 'update',
        reason: weeklyBlocked ? 'weekly-exhausted' : 'quota-exhausted',
        remainingPct: rem,
        resetInHuman,
        patch: {
          armedState: 'waiting_reset',
          sawExhaustedAt: nowMs,
          exhaustedResetTime: effectiveResetIso,
          lowestRemainingPct: rem,
          lastError: '',
        },
      };
    }
    if (rem < entry.lowestRemainingPct) {
      return {
        action: 'update',
        reason: 'track-low-watermark',
        remainingPct: rem,
        resetInHuman,
        patch: { lowestRemainingPct: rem },
      };
    }
    return { action: 'none', patch: null, reason: 'armed-healthy', remainingPct: rem, resetInHuman };
  }

  // Entry is in 'waiting_reset'
  const patch = {};
  let dirty = false;
  if (rem < entry.lowestRemainingPct) {
    patch.lowestRemainingPct = rem;
    dirty = true;
  }
  if (!entry.exhaustedResetTime && effectiveResetIso) {
    patch.exhaustedResetTime = effectiveResetIso;
    dirty = true;
  }

  if (weeklyBlocked) {
    return { action: dirty ? 'update' : 'none', patch: dirty ? patch : null, reason: 'weekly-still-exhausted', remainingPct: rem, resetInHuman };
  }

  const sinceExhaust = nowMs - (entry.sawExhaustedAt || 0);
  const sinceLastResume = nowMs - (entry.lastResumedAt || 0);
  if (sinceExhaust < MIN_WAIT_AFTER_EXHAUST_MS || sinceLastResume < RESUME_COOLDOWN_MS) {
    return { action: dirty ? 'update' : 'none', patch: dirty ? patch : null, reason: 'cooldown', remainingPct: rem, resetInHuman };
  }

  const low = Math.min(entry.lowestRemainingPct, rem);
  const exhaustedTs = entry.exhaustedResetTime ? Date.parse(entry.exhaustedResetTime) : NaN;
  const resetTimePassed = Number.isFinite(exhaustedTs) && nowMs >= exhaustedTs + 15_000;
  const resetWindowRolled = Boolean(entry.exhaustedResetTime && effectiveResetIso && effectiveResetIso !== entry.exhaustedResetTime);

  const clearlyRefilled = rem >= Math.max(15, low + 12);
  const explicitPauseReset = Boolean(entry.explicitAwaitReset) && rem >= 15 && (
    (resetWindowRolled && rem >= Math.min(95, low + 5)) ||
    (resetTimePassed && (rem >= 95 || rem > low + 2))
  );

  if (clearlyRefilled || explicitPauseReset) {
    return {
      action: 'resume',
      reason: clearlyRefilled ? 'quota-refilled' : 'reset-window-rolled',
      remainingPct: rem,
      resetInHuman,
      patch: null,
    };
  }

  return { action: dirty ? 'update' : 'none', patch: dirty ? patch : null, reason: 'waiting-for-reset', remainingPct: rem, resetInHuman };
}

// ---------------- Sidecar Live Watcher & Multi-Tier Dispatcher ----------------

export function resolveAgentApiBinary() {
  const appData = process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  const binName = process.platform === 'win32' ? 'agentapi.exe' : 'agentapi';
  const candidate = join(appData, 'bin', binName);
  return existsSync(candidate) ? candidate : binName;
}

export async function queryConversationState(conversationId, { fetchImpl = loopbackFetch } = {}) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) return { ok: false, runState: 'UNKNOWN', archived: false, notFound: false };
  try {
    const res = await fetchImpl(`http://${addr}/product.v1.ConversationService/GetConversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify({ conversationId }),
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 404) return { ok: false, runState: 'NOT_FOUND', archived: false, notFound: true };
    if (!res.ok) return { ok: false, runState: 'UNKNOWN', archived: false, notFound: false };
    const data = await res.json();
    return {
      ok: true,
      runState: String(data?.state?.runState || 'UNKNOWN'),
      archived: Boolean(data?.annotations?.archived),
      title: String(data?.annotations?.title || data?.state?.summary || '').slice(0, 80),
      notFound: false,
    };
  } catch {
    return { ok: false, runState: 'UNKNOWN', archived: false, notFound: false };
  }
}

export async function dispatchResumeMessage(conversationId, prompt, {
  execFileImpl = execFileAsync,
  cdpSubmitImpl = null,
  agentApiBin = resolveAgentApiBinary(),
} = {}) {
  const text = sanitizeResumePrompt(prompt);
  // Tier 1: official sidecar user-turn continuation (zero focus steal, works on background chats)
  try {
    await execFileImpl(agentApiBin, ['send-message', '--as-user', conversationId, text], { timeout: 15_000 });
    return { ok: true, method: 'agentapi-as-user' };
  } catch (err1) {
    // Tier 2: agent-message wakeup fallback (also background, zero focus steal)
    try {
      await execFileImpl(
        agentApiBin,
        ['send-message', '--title=AGY Cockpit Auto-Resume', conversationId, text],
        { timeout: 15_000 },
      );
      return { ok: true, method: 'agentapi-message' };
    } catch (err2) {
      // Tier 3: CDP composer submit fallback (if this exact conversation is active in the UI)
      if (typeof cdpSubmitImpl === 'function') {
        try {
          const ok = await cdpSubmitImpl(conversationId, text);
          if (ok) return { ok: true, method: 'cdp-composer' };
        } catch {}
      }
      const msg = err1?.stderr || err1?.message || err2?.stderr || err2?.message || 'Resume dispatch failed';
      return { ok: false, method: 'none', error: String(msg).trim().slice(0, 220) };
    }
  }
}

export function createAutoResumeEngine({
  store = createAutoResumeStore(),
  getEnabled = () => true,
  fetchQuotas = async () => [],
  getConversationMetrics = () => null,
  queryConversationImpl = queryConversationState,
  dispatchImpl = dispatchResumeMessage,
  cdpSubmitImpl = null,
  onChange = null,
  pollMs = 15_000,
} = {}) {
  let timer = null;
  let ticking = false;
  let lastQuotas = [];
  const inFlightCids = new Set();

  const buildClientPayload = (quotas = lastQuotas, nowMs = Date.now()) => {
    const doc = store.read();
    const norm = normalizeUsageLimits({ quotas, nowMs });
    const armed = {};
    const list = [];
    for (const entry of Object.values(doc.entries)) {
      if (!entry.enabled) continue;
      const { target, weekly } = pickPoolWindow(norm, entry.pool, entry.window);
      const weeklyBlocked = entry.window === '5h' && weekly && Number(weekly.remainingPct) <= 0.5;
      const resetIso = weeklyBlocked && weekly?.resetTime
        ? weekly.resetTime
        : (target?.resetTime || entry.exhaustedResetTime || '');
      const resetInHuman = formatResetCountdown(resetIso, nowMs).resetInHuman;
      armed[entry.conversationId] = {
        state: entry.armedState,
        pool: entry.pool,
        window: entry.window,
        resetInHuman,
        remainingPct: target ? target.remainingPct : null,
        resumeCount: entry.resumeCount,
      };
      list.push({
        conversationId: entry.conversationId,
        title: entry.title || '',
        state: entry.armedState,
        pool: entry.pool,
        window: entry.window,
        continuous: entry.continuous,
        resetInHuman,
        remainingPct: target ? target.remainingPct : null,
        resumeCount: entry.resumeCount,
        lastResumedAt: entry.lastResumedAt,
        lastError: entry.lastError,
      });
    }
    return { enabled: Boolean(getEnabled()), armed, list, updatedAt: doc.updatedAt };
  };

  const tick = async ({ forceQuota = false } = {}) => {
    if (ticking) return;
    const entries = store.listEntries();
    if (!entries.length) return;
    if (!getEnabled()) return;
    ticking = true;
    try {
      const nowMs = Date.now();
      const quotas = await fetchQuotas({ force: forceQuota });
      if (Array.isArray(quotas) && quotas.length) lastQuotas = quotas;
      const norm = normalizeUsageLimits({ quotas: lastQuotas, nowMs });
      if (!norm.ok) return;

      let changed = false;
      for (const entry of entries) {
        if (!entry.enabled || inFlightCids.has(entry.conversationId)) continue;
        const ev = evaluateAutoResumeEntry(entry, norm, nowMs);
        if (ev.action === 'update' && ev.patch) {
          store.updateEntry(entry.conversationId, ev.patch);
          changed = true;
          continue;
        }
        if (ev.action !== 'resume') continue;

        inFlightCids.add(entry.conversationId);
        try {
          const convState = await queryConversationImpl(entry.conversationId);
          if (convState.notFound) {
            store.removeEntry(entry.conversationId);
            changed = true;
            continue;
          }
          if (convState.archived) continue;
          if (convState.ok && convState.runState !== 'RUN_STATE_IDLE') continue;

          const metrics = getConversationMetrics?.(entry.conversationId);
          if (metrics?.activity?.running) continue;

          const sent = await dispatchImpl(entry.conversationId, entry.resumePrompt, { cdpSubmitImpl });
          if (sent.ok) {
            if (entry.continuous) {
              store.updateEntry(entry.conversationId, {
                armedState: 'armed',
                sawExhaustedAt: 0,
                exhaustedResetTime: '',
                explicitAwaitReset: false,
                lowestRemainingPct: ev.remainingPct ?? 100,
                lastResumedAt: Date.now(),
                resumeCount: (entry.resumeCount || 0) + 1,
                lastError: '',
                title: convState.title || entry.title || '',
              });
            } else {
              store.removeEntry(entry.conversationId);
            }
            changed = true;
          } else {
            store.updateEntry(entry.conversationId, { lastError: sent.error || 'Resume failed' });
            changed = true;
          }
        } finally {
          inFlightCids.delete(entry.conversationId);
        }
      }
      if (changed) onChange?.();
    } finally {
      ticking = false;
    }
  };

  const toggleConversation = async (conversationId, opts = {}) => {
    const cid = String(conversationId || '').trim();
    if (!isValidConversationId(cid)) return { ok: false, error: 'Invalid conversation ID' };
    const existing = store.getEntry(cid);
    const nextEnabled = typeof opts.enabled === 'boolean' ? opts.enabled : !existing;
    if (!nextEnabled) {
      const res = store.setArmed(cid, { enabled: false });
      onChange?.();
      return res;
    }
    const quotas = await fetchQuotas({ force: false }).catch(() => lastQuotas);
    if (Array.isArray(quotas) && quotas.length) lastQuotas = quotas;
    const metrics = getConversationMetrics?.(cid) || null;
    const convInfo = await queryConversationImpl(cid).catch(() => ({}));
    const norm = normalizeUsageLimits({ quotas: lastQuotas });
    const resolvedPool = normalizePoolChoice(opts.pool || 'auto', metrics?.modelName || '');
    const win = opts.window === 'weekly' ? 'weekly' : '5h';
    const { target } = pickPoolWindow(norm, resolvedPool, win);
    const res = store.setArmed(cid, {
      enabled: true,
      pool: resolvedPool,
      modelName: metrics?.modelName || '',
      window: win,
      continuous: typeof opts.continuous === 'boolean' ? opts.continuous : true,
      resumePrompt: opts.resumePrompt || '',
      pauseThresholdPct: opts.pauseThresholdPct ?? 5,
      awaitReset: Boolean(opts.awaitReset),
      currentRemainingPct: target ? target.remainingPct : null,
      currentResetTime: target?.resetTime || '',
      title: opts.title || convInfo?.title || '',
    });
    onChange?.();
    return res;
  };

  const start = () => {
    if (timer) return;
    timer = setInterval(() => { void tick({ forceQuota: false }); }, pollMs);
    timer.unref?.();
    void tick({ forceQuota: false });
  };

  const stop = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  };

  return {
    store,
    tick,
    start,
    stop,
    toggleConversation,
    getClientPayload: quotas => buildClientPayload(quotas || lastQuotas),
  };
}

// ---------------- Optional CLI Entrypoint ----------------

function parseCli(argv) {
  const opts = {
    conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || '',
    action: 'status',
    pool: 'auto',
    window: '5h',
    prompt: '',
    awaitReset: false,
    continuous: true,
    pauseThresholdPct: 5,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--conversation-id' && argv[i + 1]) opts.conversationId = argv[++i];
    else if (a === '--enable' || a === '--on') opts.action = 'enable';
    else if (a === '--disable' || a === '--off') opts.action = 'disable';
    else if (a === '--status') opts.action = 'status';
    else if (a === '--pool' && argv[i + 1]) opts.pool = argv[++i];
    else if (a === '--window' && argv[i + 1]) opts.window = argv[++i];
    else if (a === '--prompt' && argv[i + 1]) opts.prompt = argv[++i];
    else if (a === '--pause-threshold' && argv[i + 1]) opts.pauseThresholdPct = Number(argv[++i]);
    else if (a === '--await-reset') opts.awaitReset = true;
    else if (a === '--once') opts.continuous = false;
  }
  return opts;
}

const isEntry = (() => {
  try {
    return Boolean(process.argv[1]) && fileURLToPath(import.meta.url) === process.argv[1];
  } catch {
    return false;
  }
})();

if (isEntry) {
  ensureLoopbackNoProxy();
  const opts = parseCli(process.argv.slice(2));
  const store = createAutoResumeStore();
  (async () => {
    if (opts.action === 'disable') {
      const res = store.setArmed(opts.conversationId, { enabled: false });
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      process.exit(res.ok ? 0 : 1);
    }
    const snap = await readUsageLimits({ conversationId: opts.conversationId, includeToday: false }).catch(() => ({ ok: false, pools: [], conversation: null }));
    if (opts.action === 'enable') {
      const modelName = snap?.conversation?.modelName || '';
      const resolvedPool = normalizePoolChoice(opts.pool, modelName);
      const win = opts.window === 'weekly' ? 'weekly' : '5h';
      const { target } = pickPoolWindow(snap, resolvedPool, win);
      const res = store.setArmed(opts.conversationId, {
        enabled: true,
        pool: resolvedPool,
        modelName,
        window: win,
        continuous: opts.continuous,
        resumePrompt: opts.prompt,
        pauseThresholdPct: opts.pauseThresholdPct,
        awaitReset: opts.awaitReset,
        currentRemainingPct: target ? target.remainingPct : null,
        currentResetTime: target?.resetTime || '',
      });
      process.stdout.write(JSON.stringify({ ...res, currentQuota: target || null }, null, 2) + '\n');
      process.exit(res.ok ? 0 : 1);
    }
    const entries = store.listEntries();
    const current = opts.conversationId ? store.getEntry(opts.conversationId) : null;
    process.stdout.write(JSON.stringify({ ok: true, isArmed: Boolean(current), current, armedCount: entries.length, armed: entries }, null, 2) + '\n');
  })().catch(err => {
    process.stdout.write(JSON.stringify({ ok: false, error: err?.message || String(err) }) + '\n');
    process.exit(1);
  });
}
