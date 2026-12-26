#!/usr/bin/env node
/**
 * AGY Cockpit — Model-readable live Antigravity usage limits & budget guard.
 * Reads live 5-hour / weekly quota pools directly from Antigravity's local daemon
 * plus active conversation context % and today's spend/token totals.
 *
 * CLI usage:
 *   node usage_limits.mjs
 *   node usage_limits.mjs --window 5h --max-used 50
 *   node usage_limits.mjs --window weekly --min-remaining 20 --pool gemini
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureLoopbackNoProxy } from './loopback_fetch.mjs';
import { createTelemetryEngine } from './telemetry.mjs';

const round1 = n => Math.round(Number(n) * 10) / 10;

export function getDefaultProductRoots() {
  const out = [];
  const push = p => { if (p && !out.includes(p)) out.push(p); };
  if (process.env.AGY_PRODUCT_ROOTS) {
    for (const p of process.env.AGY_PRODUCT_ROOTS.split(':')) push(p.trim());
  }
  const appData = process.env.ANTIGRAVITY_APP_DATA_DIR || '';
  if (appData) push(appData);
  for (const name of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    push(join(homedir(), '.gemini', name));
  }
  return out;
}

export function formatResetCountdown(resetIso, nowMs = Date.now()) {
  if (!resetIso) return { resetInMinutes: null, resetInHuman: '' };
  const ts = Date.parse(resetIso);
  if (!Number.isFinite(ts)) return { resetInMinutes: null, resetInHuman: '' };
  const diffMs = Math.max(0, ts - nowMs);
  const mins = Math.round(diffMs / 60_000);
  if (mins < 1) return { resetInMinutes: 0, resetInHuman: 'soon' };
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;
  if (days > 0) return { resetInMinutes: mins, resetInHuman: `${days}d ${hours}h` };
  if (hours > 0) return { resetInMinutes: mins, resetInHuman: `${hours}h ${remMins}m` };
  return { resetInMinutes: mins, resetInHuman: `${remMins}m` };
}

function classifyPoolId(group) {
  const winId = String(group?.windows?.[0]?.id || '').toLowerCase();
  const name = String(group?.name || '').toLowerCase();
  if (winId.startsWith('gemini') || name.includes('gemini')) return 'gemini';
  if (winId.startsWith('3p') || /claude|gpt|openai|anthropic/.test(name)) return '3p';
  return name.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'default';
}

function normalizeWindow(w, nowMs) {
  if (!w) return null;
  const raw = Number(w.remainingFraction);
  const frac = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : null;
  if (frac === null) return null;
  const remainingPct = round1(frac * 100);
  const usedPct = round1(Math.max(0, 100 - remainingPct));
  const { resetInMinutes, resetInHuman } = formatResetCountdown(w.resetTime || '', nowMs);
  return {
    window: w.window === 'weekly' ? 'weekly' : '5h',
    label: w.label || (w.window === 'weekly' ? 'Weekly' : '5-Hour'),
    remainingPct,
    usedPct,
    remainingFraction: Math.round(frac * 10000) / 10000,
    resetTime: w.resetTime || '',
    resetInMinutes,
    resetInHuman,
  };
}

export function normalizeUsageLimits({ quotas = [], conversation = null, today = null, nowMs = Date.now() } = {}) {
  const pools = (Array.isArray(quotas) ? quotas : []).map(g => {
    const wins = Array.isArray(g?.windows) ? g.windows : [];
    const w5 = wins.find(w => w.window === '5h') || null;
    const ww = wins.find(w => w.window === 'weekly') || null;
    return {
      id: classifyPoolId(g),
      name: String(g?.name || 'Models'),
      fiveHour: normalizeWindow(w5, nowMs),
      weekly: normalizeWindow(ww, nowMs),
    };
  });

  return {
    ok: pools.length > 0,
    fetchedAt: new Date(nowMs).toISOString(),
    pools,
    conversation: conversation
      ? {
          conversationId: conversation.conversationId || '',
          modelName: conversation.modelName || '',
          contextPct: round1(conversation.contextPct || 0),
          usedContext: Number(conversation.usedContext) || 0,
          maxContext: Number(conversation.maxContext) || 200_000,
          speedTokPerSec: conversation.speedTokPerSec ?? null,
        }
      : null,
    today: today
      ? {
          costUsd: Number(today.costUsd) || 0,
          tokens: Number(today.tokens) || 0,
          requests: Number(today.requests) || 0,
        }
      : null,
  };
}

function inferTargetPoolIds(snapshot, poolArg = 'auto') {
  const p = String(poolArg || 'auto').trim().toLowerCase();
  const pools = Array.isArray(snapshot?.pools) ? snapshot.pools : [];
  if (!pools.length) return [];
  if (p === 'any' || p === 'all') return pools.map(x => x.id);
  if (p === 'gemini') return pools.filter(x => x.id === 'gemini').map(x => x.id);
  if (p === '3p' || p === 'claude' || p === 'gpt' || p === 'openai' || p === 'anthropic') {
    return pools.filter(x => x.id === '3p').map(x => x.id);
  }
  // 'auto': infer from active conversation model name, falling back to 'gemini' then first pool
  const model = String(snapshot?.conversation?.modelName || '').toLowerCase();
  const prefer3p = /claude|sonnet|opus|haiku|gpt|codex|\bo[134]\b/.test(model);
  const preferredId = prefer3p ? '3p' : 'gemini';
  const match = pools.find(x => x.id === preferredId);
  return [match ? match.id : pools[0].id];
}

function parsePct(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

export function evaluateUsageBudget(snapshot, {
  pool = 'auto',
  window = '5h',
  maxUsedPct = null,
  minRemainingPct = null,
} = {}) {
  const maxUsed = parsePct(maxUsedPct);
  const minRem = parsePct(minRemainingPct);
  const winRaw = String(window || '5h').trim().toLowerCase();
  const winTargets = winRaw === 'both' || winRaw === 'all'
    ? ['5h', 'weekly']
    : (winRaw === 'weekly' || winRaw === 'week' || winRaw === '7d' ? ['weekly'] : ['5h']);

  const pools = Array.isArray(snapshot?.pools) ? snapshot.pools : [];
  if (!pools.length) {
    return {
      shouldStop: false,
      status: 'unavailable',
      reason: 'Live Antigravity quota could not be read from the local daemon.',
      checks: [],
      triggered: [],
    };
  }

  const targetIds = new Set(inferTargetPoolIds(snapshot, pool));
  const selectedPools = pools.filter(p => targetIds.has(p.id));
  const checks = [];
  for (const p of selectedPools) {
    for (const wt of winTargets) {
      const w = wt === 'weekly' ? p.weekly : p.fiveHour;
      if (!w) continue;
      const usedBreach = maxUsed !== null && w.usedPct >= maxUsed - 1e-9;
      const remBreach = minRem !== null && w.remainingPct <= minRem + 1e-9;
      const exceeded = Boolean(usedBreach || remBreach);
      const margins = [];
      if (maxUsed !== null) margins.push(round1(maxUsed - w.usedPct));
      if (minRem !== null) margins.push(round1(w.remainingPct - minRem));
      const marginPct = margins.length ? Math.min(...margins) : null;
      checks.push({
        poolId: p.id,
        poolName: p.name,
        window: wt,
        label: w.label,
        usedPct: w.usedPct,
        remainingPct: w.remainingPct,
        maxUsedPct: maxUsed,
        minRemainingPct: minRem,
        marginPct,
        exceeded,
        resetTime: w.resetTime,
        resetInMinutes: w.resetInMinutes,
        resetInHuman: w.resetInHuman,
      });
    }
  }

  if (!checks.length) {
    return {
      shouldStop: false,
      status: 'unavailable',
      reason: `No quota window (${winTargets.join(', ')}) available for pool "${pool}".`,
      checks: [],
      triggered: [],
    };
  }

  if (maxUsed === null && minRem === null) {
    const summary = checks.map(c => `${c.poolName} ${c.label}: ${c.usedPct}% used (${c.remainingPct}% remaining)`).join('; ');
    return {
      shouldStop: false,
      status: 'no_threshold',
      reason: summary,
      checks,
      triggered: [],
    };
  }

  const triggered = checks.filter(c => c.exceeded);
  const shouldStop = triggered.length > 0;
  const fmtTarget = c => {
    const parts = [];
    if (c.maxUsedPct !== null) parts.push(`>=${c.maxUsedPct}% used`);
    if (c.minRemainingPct !== null) parts.push(`<=${c.minRemainingPct}% remaining`);
    return parts.join(' or ');
  };
  const primary = triggered[0] || checks.reduce((a, b) => ((b.marginPct ?? 999) < (a.marginPct ?? 999) ? b : a), checks[0]);
  const resetNote = primary.resetInHuman ? ` Resets in ${primary.resetInHuman}.` : '';
  const reason = shouldStop
    ? `STOP: ${primary.poolName} ${primary.label} reached ${primary.usedPct}% used (${primary.remainingPct}% remaining; limit ${fmtTarget(primary)}).${resetNote}`
    : `OK: ${primary.poolName} ${primary.label} is ${primary.usedPct}% used (${primary.remainingPct}% remaining; ${primary.marginPct}% headroom before ${fmtTarget(primary)}).${resetNote}`;

  return {
    shouldStop,
    status: shouldStop ? 'limit_reached' : 'within_budget',
    reason,
    checks,
    triggered,
  };
}

export async function readUsageLimits({
  conversationId = process.env.ANTIGRAVITY_CONVERSATION_ID || '',
  includeToday = true,
  force = true,
  productRoots = getDefaultProductRoots(),
} = {}) {
  ensureLoopbackNoProxy();
  const engine = createTelemetryEngine({
    conversationDirs: productRoots.map(r => join(r, 'conversations')),
    daemonDirs: productRoots.map(r => join(r, 'daemon')),
  });
  try {
    const quotas = await engine.fetchQuota({ force });
    const conversation = engine.getConversationMetrics(conversationId || '');
    const today = includeToday ? engine.getTodaySummary() : null;
    return normalizeUsageLimits({ quotas, conversation, today });
  } finally {
    engine.close();
  }
}

function parseCliArgs(argv) {
  const opts = { pool: 'auto', window: '5h', maxUsedPct: null, minRemainingPct: null, check: false, compact: false, conversationId: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pool' && argv[i + 1]) opts.pool = argv[++i];
    else if (a === '--window' && argv[i + 1]) opts.window = argv[++i];
    else if (a === '--max-used' && argv[i + 1]) { opts.maxUsedPct = Number(argv[++i]); opts.check = true; }
    else if (a === '--min-remaining' && argv[i + 1]) { opts.minRemainingPct = Number(argv[++i]); opts.check = true; }
    else if (a === '--conversation-id' && argv[i + 1]) opts.conversationId = argv[++i];
    else if (a === '--check') opts.check = true;
    else if (a === '--compact') opts.compact = true;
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
  const opts = parseCliArgs(process.argv.slice(2));
  readUsageLimits({ conversationId: opts.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '' })
    .then(snapshot => {
      const payload = opts.check ? { ...evaluateUsageBudget(snapshot, opts), ...snapshot } : snapshot;
      process.stdout.write(JSON.stringify(payload, null, opts.compact ? 0 : 2) + '\n');
    })
    .catch(err => {
      process.stdout.write(JSON.stringify({ ok: false, error: err?.message || String(err) }) + '\n');
      process.exit(1);
    });
}
