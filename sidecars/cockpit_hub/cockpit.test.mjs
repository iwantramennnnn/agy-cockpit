import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  evaluateAutoCompactGuard,
  getCompiledRuntimeBundle,
  inspectQueuedItemIsCompact,
  parseLsofListeningPorts,
  resolveDevToolsPortCandidates,
} from './cdp_injector.mjs';
import {
  buildMacCliProxySh,
  buildMacNoTunLauncherSh,
  buildMacNoTunRelaunchScript,
  createNoTunBridge,
  detectActiveTunAdapter,
  detectRunningProcessProxy,
  normalizeProxyUrl,
  NOTUN_APP_NAME,
  parseMacScutilProxy,
  parseProxyHostPort,
  verifyLoopbackImmunity,
} from './no_tun.mjs';
import { buildMacRelaunchScript, scheduleRelaunchWithCdp } from './server.mjs';
import { createSettingsStore, DEFAULT_SETTINGS, sanitizeSettings } from './settings.mjs';
import { createSidecarHtml, createSidecarScript } from './sidecar_ui.mjs';
import {
  computeDecodeSpeed,
  createTelemetryEngine,
  decideQuotaRefresh,
  estimateRequestCostUsd,
  formatToolStepLabel,
  hasDueQuotaReset,
  parseQuotaGroups,
  QUOTA_ACTIVE_FORCE_MS,
  QUOTA_IDLE_FORCE_MS,
  QUOTA_LOCAL_TTL_MS,
} from './telemetry.mjs';

import {
  createAutoResumeEngine,
  createAutoResumeStore,
  dispatchResumeMessage,
  evaluateAutoResumeEntry,
} from './auto_resume.mjs';
import {
  evaluateUsageBudget,
  normalizeUsageLimits,
} from './usage_limits.mjs';
import {
  handleMcpJsonRpc,
  USAGE_LIMITS_TOOLS,
} from '../../mcp/usage_limits_mcp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, '..', '..');

// ---------------- Protobuf Encoding Helpers for Synthetic SQLite Tests ----------------
function encodeVarint(n) {
  const out = [];
  let v = BigInt(n);
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}
function pbVarint(fn, val) {
  return Buffer.concat([encodeVarint((fn << 3) | 0), encodeVarint(val)]);
}
function pbBytes(fn, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  return Buffer.concat([encodeVarint((fn << 3) | 2), encodeVarint(b.length), b]);
}
function makeTimestampPb(sec) {
  return pbVarint(1, sec);
}
function makeDurationPb(sec) {
  const whole = Math.floor(sec);
  const nanos = Math.round((sec - whole) * 1e9);
  return Buffer.concat([pbVarint(1, whole), pbVarint(2, nanos)]);
}
function makeGenMetaPb({ stepIdx, uncachedIn, cachedIn, totalOut, thinkTokens, ttftSec, streamSec, maxCtx = 200000, displayName = 'Gemini 4 Neon (XHigh)', modelId = 'gemini-4-neon-xhigh' }) {
  const usage = Buffer.concat([
    pbVarint(2, uncachedIn),
    pbVarint(3, totalOut),
    pbVarint(5, cachedIn),
    pbVarint(9, thinkTokens),
    pbVarint(10, Math.max(0, totalOut - thinkTokens)),
  ]);
  const m10 = pbVarint(4, maxCtx);
  const m9 = pbBytes(10, m10);
  const m1 = Buffer.concat([
    pbBytes(4, usage),
    pbBytes(9, m9),
    pbBytes(11, makeDurationPb(ttftSec)),
    pbBytes(12, makeDurationPb(streamSec)),
    pbBytes(19, modelId),
    pbBytes(21, displayName),
  ]);
  return Buffer.concat([pbBytes(1, m1), pbVarint(2, stepIdx)]);
}
function makeToolMetaPb(name, argsObj, sec) {
  const inner = Buffer.concat([pbBytes(2, name), pbBytes(3, JSON.stringify(argsObj))]);
  return Buffer.concat([pbBytes(1, makeTimestampPb(sec)), pbBytes(8, makeTimestampPb(sec + 1)), pbBytes(15, inner)]);
}
function makeThoughtPayloadPb(thought, reply = '') {
  const f20 = Buffer.concat([
    thought ? pbBytes(3, thought) : Buffer.alloc(0),
    reply ? pbBytes(8, reply) : Buffer.alloc(0),
  ]);
  return pbBytes(20, f20);
}

// ---------------- 1. English-Only & Bundle Compilation Guardrails ----------------
test('Zero CJK characters and zero AI emojis anywhere in AGY Cockpit source or manifest', () => {
  const cjkRe = /[\u4e00-\u9fff\u3400-\u4dbf]/;
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u26FF\u2700-\u27BF]/u;
  const files = [
    join(PLUGIN_ROOT, 'plugin.json'),
    join(PLUGIN_ROOT, 'mcp_config.json'),
    join(PLUGIN_ROOT, 'mcp', 'usage_limits_mcp.mjs'),
    join(PLUGIN_ROOT, 'skills', 'usage-limits', 'SKILL.md'),
    join(PLUGIN_ROOT, 'skills', 'auto-resume', 'SKILL.md'),
    join(HERE, 'sidecar.json'),
    ...readdirSync(HERE).filter(f => f.endsWith('.mjs') && f !== 'cockpit.test.mjs').map(f => join(HERE, f)),
  ];
  for (const f of files) {
    const content = readFileSync(f, 'utf8');
    assert.equal(cjkRe.test(content), false, `Unexpected CJK character found in ${f}`);
    assert.equal(emojiRe.test(content), false, `Unexpected emoji character found in ${f}`);
  }
});

test('Compiled browser runtime bundle parses cleanly in V8, flows particles rightwards, and stays under 115 KB', () => {
  const bundle = getCompiledRuntimeBundle(12345);
  assert.ok(bundle.hash.length === 16);
  assert.ok(bundle.rawBytes < 115_000, `Expected runtime bundle < 115 KB, got ${bundle.rawBytes} bytes`);
  const code = bundle.buildCode(DEFAULT_SETTINGS);
  assert.match(code, /flowRight\s*\{\s*from\s*\{\s*transform:\s*translate3d\(-50%,\s*0,\s*0\)/);
  // Compile with V8 to verify zero syntax errors
  new vm.Script(code, { filename: 'page_runtime_bundle.js' });
  // Second call returns cached object instantly (same reference)
  assert.strictEqual(getCompiledRuntimeBundle(12345), bundle);
});

test('Sidecar HTML & JS script compile cleanly, load preload.js, and authenticate POST calls', () => {
  const html = createSidecarHtml();
  const js = createSidecarScript();
  assert.match(html, /AGY Cockpit/);
  assert.match(html, /Relaunch with debug port/);
  assert.match(html, /<script src="\/preload\.js"><\/script>/);
  // Guardrail: never define bare shadcn token names (--muted, --card, --border) that preload.js overwrites!
  assert.doesNotMatch(html.replace(/\/\*[\s\S]*?\*\//g, ''), /(?:^|[\s{;])--(?:muted|card|border|background|foreground)\s*:/m);
  assert.match(html, /data-key="actionNeededEnabled"/);
  assert.match(html, /data-key="autoResumeEnabled"/);
  assert.match(html, /data-key="hideArchiveButton"/);
  assert.match(js, /window\.sidecar\.fetch/);
  assert.match(js, /x-sidecar-token/);
  assert.match(js, /esc\(g\.name\)/);
  new vm.Script(js, { filename: 'sidecar_app.js' });
});

// ---------------- 2. Settings Store ----------------
test('Settings store persists atomically, sanitizes types, and clamps autoCompactThreshold', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-settings-'));
  try {
    const fp = join(dir, 'settings.json');
    const store = createSettingsStore(fp);
    assert.deepEqual(store.read(), DEFAULT_SETTINGS);
    const updated = store.update({
      autoCompactThreshold: 120,
      autoCompactEnabled: true,
      monitorEnabled: false,
      hideArchiveButton: true,
      actionNeededEnabled: true,
      actionNeededIds: ['abc-1234', 'abc-1234', 'bad id!;<script>', 'def_5678'],
    });
    assert.equal(updated.autoCompactThreshold, 95);
    assert.equal(updated.autoCompactEnabled, true);
    assert.equal(updated.monitorEnabled, false);
    assert.equal(updated.hideArchiveButton, true);
    assert.deepEqual(updated.actionNeededIds, ['abc-1234', 'def_5678']);
    updated.actionNeededIds.push('mutated');
    assert.deepEqual(store.read().actionNeededIds, ['abc-1234', 'def_5678']);
    const clampedLow = sanitizeSettings({ autoCompactThreshold: 5 });
    assert.equal(clampedLow.autoCompactThreshold, 40);
    // Fresh instance reads persisted JSON
    const store2 = createSettingsStore(fp);
    assert.equal(store2.read().autoCompactThreshold, 95);
    assert.equal(store2.read().monitorEnabled, false);
    assert.equal(store2.read().hideArchiveButton, true);
    assert.deepEqual(store2.read().actionNeededIds, ['abc-1234', 'def_5678']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- 3. Telemetry Pure Helpers ----------------
test('computeDecodeSpeed filters short bursts and buffered anomalies accurately', () => {
  assert.equal(computeDecodeSpeed({ totalOut: 30, ttft: 1.0, streaming: 1.0 }).speed, null);
  assert.equal(computeDecodeSpeed({ totalOut: 200, ttft: 1.0, streaming: 0.1 }).speed, null);
  assert.equal(computeDecodeSpeed({ totalOut: 5000, ttft: 1.0, streaming: 1.0 }).speed, null);
  const ok = computeDecodeSpeed({ totalOut: 400, ttft: 1.5, streaming: 4.0 });
  assert.equal(ok.speed, 100);
  assert.equal(ok.e2eSpeed, 72.7);
});

test('parseQuotaGroups & formatToolStepLabel produce clean English labels', () => {
  const groups = parseQuotaGroups({
    groups: [{
      displayName: 'Gemini Models',
      buckets: [
        { window: 'weekly', remainingFraction: 0.85, resetTime: '2026-12-20T00:00:00Z' },
        { window: '5h', remainingFraction: 0.62, resetTime: '2026-12-13T12:00:00Z' },
      ],
    }],
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].windows[0].label, '5-Hour');
  assert.equal(groups[0].windows[1].label, 'Weekly');

  const rf = formatToolStepLabel({ name: 'read_file', targetPath: '/a/b/server.mjs' });
  assert.equal(rf.label, 'Reading server.mjs');
  assert.equal(rf.kind, 'file');
  assert.equal(formatToolStepLabel({ name: 'edit_file', targetPath: '/a/b/ui.mjs' }).label, 'Editing ui.mjs');
  assert.equal(formatToolStepLabel({ name: 'run_command', command: 'git' }).label, 'Running git');

  const cost = estimateRequestCostUsd({ modelDisplayName: 'Gemini 4 Neon', uncachedIn: 100_000, cachedIn: 900_000, totalOut: 10_000 });
  assert.ok(cost.totalUsd > 0 && cost.savedUsd > 0);
});

test('Quota forceRefresh stays live after turns, throttles while idle, triggers on reset due, and falls back to {}', async () => {
  const t0 = Date.parse('2027-01-02T08:00:00Z');
  assert.deepEqual(decideQuotaRefresh({ force: false, now: t0, hasCache: false }), { shouldFetch: true, forceRefresh: true });
  assert.deepEqual(
    decideQuotaRefresh({ force: false, now: t0 + 5_000, fetchedAt: t0, lastForceAt: t0, hasCache: true, activityChanged: true }),
    { shouldFetch: false, forceRefresh: false },
  );
  assert.deepEqual(
    decideQuotaRefresh({ force: false, now: t0 + QUOTA_LOCAL_TTL_MS, fetchedAt: t0, lastForceAt: t0, hasCache: true, activityChanged: false }),
    { shouldFetch: true, forceRefresh: false },
  );
  assert.deepEqual(
    decideQuotaRefresh({ force: false, now: t0 + QUOTA_ACTIVE_FORCE_MS, fetchedAt: t0 + QUOTA_LOCAL_TTL_MS, lastForceAt: t0, hasCache: true, activityChanged: true }),
    { shouldFetch: true, forceRefresh: true },
  );
  assert.deepEqual(
    decideQuotaRefresh({ force: false, now: t0 + QUOTA_ACTIVE_FORCE_MS, fetchedAt: t0 + QUOTA_LOCAL_TTL_MS, lastForceAt: t0, hasCache: true, activityChanged: false }),
    { shouldFetch: false, forceRefresh: false },
  );
  assert.deepEqual(
    decideQuotaRefresh({ force: false, now: t0 + QUOTA_IDLE_FORCE_MS, fetchedAt: t0 + QUOTA_IDLE_FORCE_MS - 5_000, lastForceAt: t0, hasCache: true, activityChanged: false }),
    { shouldFetch: true, forceRefresh: true },
  );
  assert.deepEqual(
    decideQuotaRefresh({ force: false, now: t0 + 16_000, fetchedAt: t0 + 10_000, lastForceAt: t0, hasCache: true, activityChanged: false, resetDue: true }),
    { shouldFetch: true, forceRefresh: true },
  );
  assert.equal(hasDueQuotaReset([{ windows: [{ resetTime: '2027-01-02T07:59:59Z' }] }], t0), true);
  assert.equal(hasDueQuotaReset([{ windows: [{ resetTime: '2027-01-02T09:00:00Z' }] }], t0), false);

  // Live fetchQuota fallback test: if forceRefresh returns 400, seamlessly retries {}
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-quota-'));
  try {
    writeFileSync(join(dir, 'hub_1.json'), JSON.stringify({ httpPort: 55555, csrfToken: 'tok' }));
    const bodies = [];
    let fakeNow = t0;
    const engine = createTelemetryEngine({
      conversationDirs: [],
      daemonDirs: [dir],
      enableFsWatch: false,
      nowImpl: () => fakeNow,
      fetchImpl: async (_url, opts) => {
        bodies.push(opts.body);
        if (opts.body.includes('forceRefresh') && bodies.length === 1) {
          return { ok: false, status: 400 };
        }
        return {
          ok: true,
          json: async () => ({
            groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.58, resetTime: '2027-01-02T09:00:00Z' }] }],
          }),
        };
      },
    });
    const prevAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
    const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
    delete process.env.ANTIGRAVITY_LS_ADDRESS;
    delete process.env.ANTIGRAVITY_CSRF_TOKEN;
    try {
      const g1 = await engine.fetchQuota({ force: false });
      assert.equal(g1[0].windows[0].remainingFraction, 0.58);
      assert.deepEqual(bodies, ['{"forceRefresh":true}', '{}']);
      // Subsequent explicit force:true sends forceRefresh:true and succeeds on first try
      fakeNow += 5_000;
      const g2 = await engine.fetchQuota({ force: true });
      assert.equal(g2[0].windows[0].remainingFraction, 0.58);
      assert.equal(bodies[2], '{"forceRefresh":true}');
    } finally {
      if (prevAddr !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = prevAddr;
      if (prevCsrf !== undefined) process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
      engine.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- 4. Incremental SQLite Engine Correctness & Speed ----------------
test('Incremental SQLite engine matches cold full-scan identically on appended rows and recovers from DB shrink', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-sqlite-'));
  try {
    const convDir = join(dir, 'conversations');
    const dbPath = join(convDir, '11111111-1111-1111-1111-111111111111.db');
    mkdtempSync(join(dir, 'dummy-'));
    // Create conversations dir
    const dbInit = new DatabaseSync(':memory:');
    dbInit.close();
    // Ensure convDir exists
    execFileSync('mkdir', ['-p', convDir]);

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);

    const nowSec = Math.floor(Date.now() / 1000) - 600;
    const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
    const insGen = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');

    // Seed 400 steps (mix of user turns, thoughts, and tool calls) + 50 gen_metadata rows
    db.exec('BEGIN');
    for (let i = 0; i < 400; i++) {
      const sec = nowSec + i;
      if (i % 40 === 0) {
        insStep.run(i, 14, 3, pbBytes(1, makeTimestampPb(sec)), null);
      } else if (i % 2 === 0) {
        insStep.run(i, 15, 3, pbBytes(1, makeTimestampPb(sec)), makeThoughtPayloadPb(`Reasoning step ${i}`, i % 40 === 38 ? `Done ${i}` : ''));
      } else {
        insStep.run(i, 132, 3, makeToolMetaPb('read_file', { Path: `/repo/file_${i}.mjs` }, sec), null);
      }
    }
    for (let g = 0; g < 50; g++) {
      insGen.run(g, makeGenMetaPb({
        stepIdx: g * 8,
        uncachedIn: 2000,
        cachedIn: 40000 + g * 500,
        totalOut: 400,
        thinkTokens: 150,
        ttftSec: 1.2,
        streamSec: 4.0,
      }));
    }
    db.exec('COMMIT');

    const incEngine = createTelemetryEngine({ conversationDirs: [convDir], daemonDirs: [] });
    const first = incEngine.inspectDbFile(dbPath, { includeActivity: true });
    assert.equal(first.totalSteps, 400);
    assert.equal(first.requestCount, 50);
    assert.equal(first.speedTokPerSec, 100);

    // Append a live running user turn + active thinking step + running tool call + new gen_metadata row
    const liveSec = Math.floor(Date.now() / 1000);
    db.exec('BEGIN');
    insStep.run(400, 14, 3, pbBytes(1, makeTimestampPb(liveSec)), null);
    insStep.run(401, 15, 3, pbBytes(1, makeTimestampPb(liveSec + 1)), makeThoughtPayloadPb('Inspecting incremental delta path carefully'));
    insStep.run(402, 132, 2, makeToolMetaPb('edit_file', { Path: '/repo/page_runtime.mjs' }, liveSec + 2), null);
    insGen.run(50, makeGenMetaPb({
      stepIdx: 401,
      uncachedIn: 3000,
      cachedIn: 80000,
      totalOut: 600,
      thinkTokens: 200,
      ttftSec: 0.9,
      streamSec: 5.0,
    }));
    db.exec('COMMIT');

    const delta = incEngine.inspectDbFile(dbPath, { includeActivity: true });
    const coldEngine = createTelemetryEngine({ conversationDirs: [convDir], daemonDirs: [] });
    const cold = coldEngine.inspectDbFile(dbPath, { includeActivity: true });

    assert.equal(delta.totalSteps, cold.totalSteps);
    assert.equal(delta.requestCount, cold.requestCount);
    assert.equal(delta.usedContext, cold.usedContext);
    assert.equal(delta.speedTokPerSec, cold.speedTokPerSec);
    assert.equal(delta.activity.running, true);
    assert.equal(delta.activity.phase, 'tool');
    assert.equal(delta.activity.activeTool.label, 'Editing page_runtime.mjs');
    assert.equal(delta.activity.thoughtText, 'Inspecting incremental delta path carefully');

    // Now finish running step 402 (status 2 -> 3) and verify openStepIndices re-queries it cleanly!
    db.prepare('UPDATE steps SET status = 3 WHERE idx = 402').run();
    const afterFinish = incEngine.inspectDbFile(dbPath, { includeActivity: true });
    assert.equal(afterFinish.activity.running, false);
    assert.equal(afterFinish.activity.phase, 'idle');

    // Dashboard memoization & todaySummary consistency
    const dash1 = incEngine.getUsageDashboard();
    const dash2 = incEngine.getUsageDashboard();
    assert.strictEqual(dash1, dash2, 'Dashboard should return memoized object when DBs unchanged');
    const todaySum = incEngine.getTodaySummary();
    assert.equal(todaySum.requests, dash1.totals.today.requests);
    assert.equal(todaySum.tokens, dash1.totals.today.tokens);
    assert.equal(todaySum.costUsd, dash1.totals.today.costUsd);

    // Shrink DB test: delete half the rows and verify full rescan recovers accurately
    db.prepare('DELETE FROM steps WHERE idx >= 200').run();
    const afterShrink = incEngine.inspectDbFile(dbPath, { includeActivity: true });
    assert.equal(afterShrink.totalSteps, 200);

    incEngine.close();
    coldEngine.close();
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Terminated, INVALID(4), WAITING(9), and >8 parallel long-horizon open steps never stick activity.running', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-stuck-'));
  const convDir = dir;
  const dbPath = join(convDir, 'longrun.db');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);
    const ins = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
    const nowSec = Math.floor(Date.now() / 1000);
    const engine = createTelemetryEngine({ conversationDirs: [convDir], daemonDirs: [] });

    // 1. User turn + 12 simultaneous open steps (> old 8-step cap!) including GENERATING(8)
    ins.run(1, 14, 3, pbBytes(1, makeTimestampPb(nowSec - 20)), Buffer.alloc(0));
    for (let i = 2; i <= 12; i++) {
      ins.run(i, 132, 2, makeToolMetaPb('run_command', { CommandLine: `echo ${i}` }, nowSec - 15), Buffer.alloc(0));
    }
    ins.run(13, 15, 8, pbBytes(1, makeTimestampPb(nowSec - 10)), makeThoughtPayloadPb('Long horizon reasoning'));
    const midRun = engine.inspectDbFile(dbPath, { keepWarm: true });
    assert.equal(midRun.activity.running, true);

    // 2. Terminate / finish all 12 steps using mixed terminal statuses: DONE(3), INVALID(4), CANCELED(6), WAITING(9), INTERRUPTED(12), and delete one
    db.prepare('UPDATE steps SET status = 3 WHERE idx BETWEEN 2 AND 5').run();
    db.prepare('UPDATE steps SET status = 4 WHERE idx IN (6, 7)').run();
    db.prepare('UPDATE steps SET status = 6 WHERE idx IN (8, 9)').run();
    db.prepare('UPDATE steps SET status = 9 WHERE idx = 10').run();
    db.prepare('UPDATE steps SET status = 12 WHERE idx = 11').run();
    db.prepare('DELETE FROM steps WHERE idx = 12').run();
    db.prepare('UPDATE steps SET status = 6 WHERE idx = 13').run();
    const afterTerm = engine.inspectDbFile(dbPath, { keepWarm: true });
    assert.equal(afterTerm.activity.running, false);
    assert.equal(afterTerm.activity.phase, 'idle');

    // 3. New user turn with zero model steps >25s old must NOT stay stuck in 'connecting'
    ins.run(20, 14, 3, pbBytes(1, makeTimestampPb(nowSec - 40)), Buffer.alloc(0));
    const staleEmpty = engine.inspectDbFile(dbPath, { keepWarm: true });
    assert.equal(staleEmpty.activity.running, false);
    assert.equal(staleEmpty.activity.phase, 'idle');

    engine.close();
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- 5. Auto-Compact 4-Layer Safety Guard ----------------
test('evaluateAutoCompactGuard enforces all 4 subagent/queue/cooldown safety layers', () => {
  const baseCtrl = { isRunning: false, hasQueuedCompact: false, queuedCount: 0, hasActiveBackgroundWork: false };
  const baseCtx = { conversationId: 'c1', contextPct: 85, requestCount: 10, completedCompactCount: 1, hasPendingCompact: false, compacted: false, activity: { running: false } };

  assert.equal(evaluateAutoCompactGuard({ threshold: 80, context: baseCtx, control: baseCtrl, activeConversationId: 'c1' }).allow, true);
  assert.equal(evaluateAutoCompactGuard({ threshold: 80, context: baseCtx, control: { ...baseCtrl, isRunning: true } }).reason, 'agent-running');
  assert.equal(evaluateAutoCompactGuard({ threshold: 80, context: baseCtx, control: { ...baseCtrl, hasQueuedCompact: true } }).reason, 'queued-compact-exists');
  assert.equal(evaluateAutoCompactGuard({ threshold: 80, context: baseCtx, control: { ...baseCtrl, queuedCount: 1 } }).reason, 'queued-messages-pending');
  assert.equal(evaluateAutoCompactGuard({ threshold: 80, context: baseCtx, control: { ...baseCtrl, hasActiveBackgroundWork: true } }).reason, 'background-work-active');
  assert.equal(evaluateAutoCompactGuard({ threshold: 80, context: { ...baseCtx, hasPendingCompact: true }, control: baseCtrl }).reason, 'pending-compact-step');
  assert.equal(evaluateAutoCompactGuard({ threshold: 80, context: { ...baseCtx, activity: { running: true } }, control: baseCtrl }).reason, 'telemetry-step-running');
  assert.equal(evaluateAutoCompactGuard({ threshold: 80, context: { ...baseCtx, contextPct: 79 }, control: baseCtrl }).reason, 'below-threshold');
  assert.equal(
    evaluateAutoCompactGuard({
      threshold: 80,
      context: baseCtx,
      control: baseCtrl,
      prevRecord: { at: Date.now() - 120_000, reqCount: 8, completedCompactCount: 1 },
    }).reason,
    'awaiting-previous-compact-completion',
  );
  assert.equal(inspectQueuedItemIsCompact('/compact'), true);
  assert.equal(inspectQueuedItemIsCompact({ step: { items: [{ chunk: { case: 'item', value: { scopeItem: { case: 'slashCommand', value: { info: { name: 'compact' } } } } } }] } }), true);
  assert.equal(inspectQueuedItemIsCompact('hello world'), false);
});

// ---------------- 6. macOS CDP Discovery & Fixed Relauncher ----------------
test('CDP lsof port parsing and macOS launchctl relaunch script are valid', async () => {
  const ports = parseLsofListeningPorts('Antigravi 123 user 45u IPv4 0x1 0t0 TCP 127.0.0.1:59211 (LISTEN)\nAntigravi 123 user 46u IPv4 0x2 0t0 TCP 127.0.0.1:59211 (LISTEN)');
  assert.deepEqual(ports, ['59211']);
  const cands = resolveDevToolsPortCandidates({ platform: 'darwin', existsImpl: () => false });
  assert.match(cands.fallbackFile, /Application Support\/Antigravity\/DevToolsActivePort$/);

  const dir = mkdtempSync(join(tmpdir(), 'cockpit-relaunch-'));
  try {
    const script = buildMacRelaunchScript('com.agycockpit.test');
    assert.match(script, /open -a Antigravity --args --remote-debugging-port=0 --remote-debugging-address=127\.0\.0\.1/);
    const sp = join(dir, 'check.sh');
    writeFileSync(sp, script, 'utf8');
    // Validate bash syntax without executing it!
    execFileSync('/bin/bash', ['-n', sp]);

    const calls = [];
    const res = await scheduleRelaunchWithCdp({
      platform: 'darwin',
      configDir: dir,
      execFileImpl: async (bin, args) => { calls.push([bin, ...args]); return { stdout: '', stderr: '' }; },
    });
    assert.equal(res.ok, true);
    assert.equal(res.method, 'launchctl');
    assert.ok(calls.some(c => c[0] === '/bin/launchctl' && c[1] === 'submit'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- 7. macOS No-TUN Proxy Bridge, Icon, Safety Net & Loopback ----------------
test('No-TUN proxy parser rejects shell injection, parses scutil output, and detects TUN adapters accurately', () => {
  assert.equal(normalizeProxyUrl('127.0.0.1:7897'), 'http://127.0.0.1:7897');
  assert.equal(normalizeProxyUrl('socks://127.0.0.1:10808'), 'socks5://127.0.0.1:10808');
  assert.equal(normalizeProxyUrl('http://127.0.0.1:7897; rm -rf /'), '');
  assert.equal(normalizeProxyUrl('http://127.0.0.1:7897`whoami`'), '');
  assert.equal(normalizeProxyUrl('http://127.0.0.1:99999'), '');
  assert.equal(parseProxyHostPort('http://u:p@127.0.0.1:7897')?.auth, 'u:p');

  const httpsScutil = parseMacScutilProxy(`
    <dictionary> {
      HTTPEnable : 1
      HTTPProxy : 127.0.0.1
      HTTPPort : 7897
      HTTPSEnable : 1
      HTTPSProxy : 127.0.0.1
      HTTPSPort : 7897
    }`);
  assert.equal(httpsScutil.enabled, true);
  assert.equal(httpsScutil.url, 'http://127.0.0.1:7897');
  assert.equal(httpsScutil.pacEnabled, false);

  const pacScutil = parseMacScutilProxy(`
    <dictionary> {
      ProxyAutoConfigEnable : 1
      ProxyAutoConfigURLString : http://127.0.0.1:6152/proxy.pac
    }`);
  assert.equal(pacScutil.enabled, false);
  assert.equal(pacScutil.pacEnabled, true);
  assert.match(pacScutil.pacUrl, /proxy\.pac$/);

  const idleMac = detectActiveTunAdapter({
    en0: [{ address: '192.168.1.5', family: 'IPv4', internal: false }],
    utun0: [{ address: 'fe80::1', family: 'IPv6', internal: false }],
    utun1: [{ address: '169.254.1.2', family: 'IPv4', internal: false }],
  });
  assert.equal(idleMac.active, false);

  const fakeIpTun = detectActiveTunAdapter({
    utun4: [{ address: '198.18.0.1', family: 'IPv4', internal: false }],
  });
  assert.equal(fakeIpTun.active, true);

  assert.equal(detectRunningProcessProxy({}).injected, false);
  assert.equal(detectRunningProcessProxy({ HTTPS_PROXY: 'http://127.0.0.1:7897', NODE_USE_ENV_PROXY: '1', AGY_COCKPIT_NOTUN: '1' }).launchedByNoTun, true);
});

test('No-TUN shell scripts pass bash -n, bundle generates distinct AppIcon.icns, and safety net toggles cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-notun-'));
  try {
    const appsDir = join(dir, 'Applications');
    const desktopDir = join(dir, 'Desktop');
    const cfgDir = join(dir, 'cfg');

    const relaunchNoTunScript = buildMacNoTunRelaunchScript({ mode: 'notun', appPath: join(appsDir, NOTUN_APP_NAME), launcherShPath: join(cfgDir, 'notun', 'launch_notun.sh') });
    assert.match(relaunchNoTunScript, /\/usr\/bin\/open -n /);
    for (const [name, content] of [
      ['launch_notun.sh', buildMacNoTunLauncherSh()],
      ['agy-proxy.sh', buildMacCliProxySh()],
      ['relaunch_notun.sh', relaunchNoTunScript],
      ['relaunch_direct.sh', buildMacNoTunRelaunchScript({ mode: 'direct' })],
    ]) {
      const p = join(dir, name);
      writeFileSync(p, content, 'utf8');
      execFileSync('/bin/bash', ['-n', p]);
    }

    let curSettings = { ...DEFAULT_SETTINGS, noTunEnabled: false };
    let fakeTunActive = false;
    const bridge = createNoTunBridge({
      configDir: cfgDir,
      appsDir,
      desktopDir,
      getSettings: () => curSettings,
      detectTunImpl: () => (fakeTunActive ? { active: true, adapters: [{ name: 'utun6', address: '198.18.0.1' }] } : { active: false, adapters: [] }),
    });

    // When disabled, safety net stays quiet
    assert.equal(bridge.getSafetyNetSignal().needsRelaunch, false);

    // Enable No-TUN -> builds Antigravity (No-TUN).app with distinct NO-TUN badge icon
    curSettings = { ...curSettings, noTunEnabled: true, noTunDesktopShortcut: false };
    const enabledRes = await bridge.applySettings(curSettings);
    assert.equal(enabledRes.ok, true);
    const appPath = join(appsDir, NOTUN_APP_NAME);
    const plist = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8');
    assert.match(plist, /Antigravity \(No-TUN\)/);
    assert.match(plist, /<key>LSUIElement<\/key><true\/>/);
    assert.match(plist, /<key>CFBundleIconFile<\/key><string>AppIcon<\/string>/);
    const icnsBuf = readFileSync(join(appPath, 'Contents', 'Resources', 'AppIcon.icns'));
    assert.equal(icnsBuf.slice(0, 4).toString('ascii'), 'icns');

    // Safety net fires when TUN is OFF and running process lacks HTTPS_PROXY
    const expectedNeeds = !detectRunningProcessProxy().injected;
    assert.equal(bridge.getSafetyNetSignal().needsRelaunch, expectedNeeds);

    // When TUN is ON, safety net stays quiet (no false-alarm relaunch loop!)
    fakeTunActive = true;
    assert.equal(bridge.getSafetyNetSignal().needsRelaunch, false);
    assert.equal(bridge.getSafetyNetSignal().tunActive, true);
    fakeTunActive = false;

    // Preflight guard refuses to kill/relaunch Antigravity if no local proxy port is reachable
    curSettings = { ...curSettings, noTunSource: 'manual', noTunProxyUrl: 'http://127.0.0.1:19' };
    const blockedRelaunch = await bridge.scheduleRelaunch('notun');
    assert.equal(blockedRelaunch.ok, false);
    assert.equal(blockedRelaunch.noProxy, true);
    assert.match(blockedRelaunch.message, /System Proxy/i);
    curSettings = { ...curSettings, noTunSource: 'auto', noTunProxyUrl: '' };

    // Cached repeat getStatus returns identical reference in <1ms
    const st1 = await bridge.getStatus({ force: true });
    const st2 = await bridge.getStatus({ force: false });
    assert.strictEqual(st1, st2);

    // Disable No-TUN -> removes launcher app cleanly
    curSettings = { ...curSettings, noTunEnabled: false };
    const disabledRes = await bridge.applySettings(curSettings);
    assert.equal(disabledRes.status.appInstalled, false);

    // Verify loopback immunity directly
    const lb = await verifyLoopbackImmunity();
    assert.equal(lb.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- 8. Model-Readable Usage Limits & MCP Server ----------------
test('Usage limits normalizer, budget evaluator, and MCP JSON-RPC server work end-to-end', async () => {
  const nowMs = Date.parse('2026-12-26T12:00:00Z');
  const mockSnap = normalizeUsageLimits({
    nowMs,
    quotas: [
      {
        name: 'Gemini Models',
        windows: [
          { id: 'gemini-5h', window: '5h', label: '5-Hour', remainingFraction: 0.48, resetTime: '2026-12-26T14:30:00Z' },
          { id: 'gemini-weekly', window: 'weekly', label: 'Weekly', remainingFraction: 0.72, resetTime: '2026-12-28T12:00:00Z' },
        ],
      },
      {
        name: 'Claude and GPT models',
        windows: [
          { id: '3p-5h', window: '5h', label: '5-Hour', remainingFraction: 0.90, resetTime: '' },
          { id: '3p-weekly', window: 'weekly', label: 'Weekly', remainingFraction: 0.15, resetTime: '2027-01-01T12:00:00Z' },
        ],
      },
    ],
    conversation: { conversationId: 'conv-1', modelName: 'Gemini 4 Neon (XHigh)', contextPct: 62.4, usedContext: 124800, maxContext: 200000, speedTokPerSec: 120.5 },
    today: { costUsd: 4.5, tokens: 1200000, requests: 25 },
  });

  assert.equal(mockSnap.ok, true);
  assert.equal(mockSnap.pools.length, 2);
  assert.equal(mockSnap.pools[0].id, 'gemini');
  assert.equal(mockSnap.pools[0].fiveHour.usedPct, 52);
  assert.equal(mockSnap.pools[0].fiveHour.remainingPct, 48);
  assert.equal(mockSnap.pools[0].fiveHour.resetInHuman, '2h 30m');

  // Auto pool infers Gemini -> 52% used >= 50% maxUsedPct => STOP!
  const b1 = evaluateUsageBudget(mockSnap, { pool: 'auto', window: '5h', maxUsedPct: 50 });
  assert.equal(b1.shouldStop, true);
  assert.equal(b1.status, 'limit_reached');
  assert.match(b1.reason, /STOP: Gemini Models 5-Hour reached 52% used/);

  // Weekly pool for Gemini is 28% used (72% remaining) -> OK under 50% maxUsed
  const b2 = evaluateUsageBudget(mockSnap, { pool: 'gemini', window: 'weekly', maxUsedPct: 50 });
  assert.equal(b2.shouldStop, false);
  assert.equal(b2.status, 'within_budget');

  // Claude/3p weekly is 15% remaining <= 20% minRemaining -> STOP!
  const b3 = evaluateUsageBudget(mockSnap, { pool: 'claude', window: 'weekly', minRemainingPct: 20 });
  assert.equal(b3.shouldStop, true);
  assert.equal(b3.triggered[0].poolId, '3p');

  // Auto pool infers 3p when conversation runs on Claude
  const claudeSnap = { ...mockSnap, conversation: { ...mockSnap.conversation, modelName: 'Claude Sonnet 4' } };
  const b4 = evaluateUsageBudget(claudeSnap, { pool: 'auto', window: '5h', maxUsedPct: 50 });
  assert.equal(b4.shouldStop, false);
  assert.equal(b4.checks[0].poolId, '3p');

  // Unavailable daemon returns clean status without crashing
  const unavail = evaluateUsageBudget(normalizeUsageLimits({ quotas: [] }), { window: '5h', maxUsedPct: 50 });
  assert.equal(unavail.shouldStop, false);
  assert.equal(unavail.status, 'unavailable');

  // Full MCP JSON-RPC flow: initialize -> tools/list -> tools/call
  const initRes = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(initRes.result.serverInfo.name, 'agy-cockpit');
  assert.equal(initRes.result.protocolVersion, '2025-03-26');

  const listRes = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listRes.result.tools.length, USAGE_LIMITS_TOOLS.length);
  assert.deepEqual(listRes.result.tools.map(t => t.name), [
    'get_usage_limits',
    'check_usage_budget',
    'set_auto_resume',
    'get_auto_resume_status',
  ]);

  const callGet = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_usage_limits', arguments: {} } },
    { readLimitsImpl: async () => mockSnap },
  );
  assert.equal(callGet.result.isError, false);
  assert.equal(JSON.parse(callGet.result.content[0].text).pools[0].fiveHour.remainingPct, 48);

  const callCheck = await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'check_usage_budget', arguments: { window: '5h', max_used_pct: 50 } } },
    { readLimitsImpl: async () => mockSnap },
  );
  const verdict = JSON.parse(callCheck.result.content[0].text);
  assert.equal(verdict.shouldStop, true);
  assert.equal(verdict.status, 'limit_reached');

  // Notification returns null
  assert.equal(await handleMcpJsonRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});

// ---------------- 9. Auto-Resume Store, State Machine, Dispatcher & MCP ----------------
test('Auto-Resume store reloads cross-process edits, evaluates resets safely, dispatches 3-tier fallbacks, and wires MCP tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-autoresume-'));
  try {
    const fp = join(dir, 'auto_resume.json');
    const storeA = createAutoResumeStore(fp);
    const storeB = createAutoResumeStore(fp);

    const t0 = Date.parse('2026-12-26T12:00:00Z');
    const snapAt = (rem5h, remWeekly, reset5h = '2026-12-26T15:00:00Z', nowMs = t0) => normalizeUsageLimits({
      nowMs,
      quotas: [{
        name: 'Gemini Models',
        windows: [
          { id: 'gemini-5h', window: '5h', label: '5-Hour', remainingFraction: rem5h / 100, resetTime: reset5h },
          { id: 'gemini-weekly', window: 'weekly', label: 'Weekly', remainingFraction: remWeekly / 100, resetTime: '2026-12-30T00:00:00Z' },
        ],
      }],
      conversation: { conversationId: 'conv-auto-1', modelName: 'Gemini 4 Neon (XHigh)', contextPct: 40 },
    });

    // 1. MCP set_auto_resume requires valid conversation_id
    const badMcp = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'set_auto_resume', arguments: { conversation_id: '', enabled: true } } },
      { readLimitsImpl: async () => snapAt(65, 80), autoResumeStore: storeA },
    );
    assert.equal(badMcp.result.isError, true);

    // 2. Arm via MCP (storeA) while healthy (65% left); storeB sees it automatically on disk reload
    const armMcp = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'set_auto_resume', arguments: { conversation_id: 'conv-auto-1', enabled: true, resume_prompt: 'Continue refactor step 4.' } } },
      { readLimitsImpl: async () => snapAt(65, 80), autoResumeStore: storeA },
    );
    assert.equal(armMcp.result.isError, false);
    const entry0 = storeB.getEntry('conv-auto-1');
    assert.equal(entry0.pool, 'gemini');
    assert.equal(entry0.armedState, 'armed');
    assert.equal(entry0.resumePrompt, 'Continue refactor step 4.');

    // 3. No false resume when healthy quota naturally rolls from 65% -> 100% (chat never hit exhaustion!)
    const noFalse = evaluateAutoResumeEntry(entry0, snapAt(100, 80, '2026-12-26T20:00:00Z', t0 + 4 * 3600_000), t0 + 4 * 3600_000);
    assert.equal(noFalse.action, 'none');

    // 4. Hit 0% remaining -> transitions cleanly to waiting_reset
    const hitZero = evaluateAutoResumeEntry(entry0, snapAt(0, 80, '2026-12-26T15:00:00Z', t0 + 1800_000), t0 + 1800_000);
    assert.equal(hitZero.action, 'update');
    assert.equal(hitZero.patch.armedState, 'waiting_reset');
    const waitingEntry = { ...entry0, ...hitZero.patch };

    // 5. While weekly is 0%, 5h refill does NOT fire prematurely
    const weeklyBlocked = evaluateAutoResumeEntry(waitingEntry, snapAt(100, 0, '2026-12-26T20:00:00Z', t0 + 3 * 3600_000), t0 + 3 * 3600_000);
    assert.equal(weeklyBlocked.action, 'none');
    assert.equal(weeklyBlocked.reason, 'weekly-still-exhausted');

    // 6. Once 5h resets to 100% and weekly > 0 -> triggers resume!
    const readyResume = evaluateAutoResumeEntry(waitingEntry, snapAt(100, 80, '2026-12-26T20:00:00Z', t0 + 3 * 3600_000), t0 + 3 * 3600_000);
    assert.equal(readyResume.action, 'resume');
    assert.equal(readyResume.reason, 'quota-refilled');

    // 7. Explicit await_reset pause at 50% waits until reset window actually rolls over
    const pauseAt50 = storeA.setArmed('conv-auto-2', {
      enabled: true,
      pool: 'gemini',
      window: '5h',
      awaitReset: true,
      currentRemainingPct: 50,
      currentResetTime: '2026-12-26T15:00:00Z',
      nowMs: t0,
    }).entry;
    assert.equal(pauseAt50.armedState, 'waiting_reset');
    assert.equal(evaluateAutoResumeEntry(pauseAt50, snapAt(50, 80, '2026-12-26T15:00:00Z', t0 + 60_000), t0 + 60_000).action, 'none');
    assert.equal(evaluateAutoResumeEntry(pauseAt50, snapAt(100, 80, '2026-12-26T20:00:00Z', t0 + 3 * 3600_000 + 20_000), t0 + 3 * 3600_000 + 20_000).action, 'resume');

    // 8. 3-tier dispatcher falls back cleanly: --as-user -> agentapi message -> CDP composer
    const calls = [];
    const r1 = await dispatchResumeMessage('conv-auto-1', 'Go', {
      agentApiBin: '/bin/agentapi',
      execFileImpl: async (_bin, args) => { calls.push(args); return { stdout: '', stderr: '' }; },
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.method, 'agentapi-as-user');
    assert.equal(calls[0][1], '--as-user');

    let cdpCalled = false;
    const r3 = await dispatchResumeMessage('conv-auto-1', 'Go', {
      agentApiBin: '/bin/agentapi',
      execFileImpl: async () => { throw new Error('denied'); },
      cdpSubmitImpl: async (cid, txt) => { cdpCalled = cid === 'conv-auto-1' && txt === 'Go'; return true; },
    });
    assert.equal(r3.ok, true);
    assert.equal(r3.method, 'cdp-composer');
    assert.equal(cdpCalled, true);

    // 9. Engine skips running conversations and dispatches once idle, keeping continuous chat armed
    let runState = 'RUN_STATE_RUNNING';
    let quotaRem = 0;
    const dispatched = [];
    const engine = createAutoResumeEngine({
      store: storeB,
      fetchQuotas: async () => [{
        name: 'Gemini Models',
        windows: [
          { id: 'gemini-5h', window: '5h', label: '5-Hour', remainingFraction: quotaRem / 100, resetTime: '2026-12-26T15:00:00Z' },
          { id: 'gemini-weekly', window: 'weekly', label: 'Weekly', remainingFraction: 0.8, resetTime: '2026-12-30T00:00:00Z' },
        ],
      }],
      queryConversationImpl: async () => ({ ok: true, runState, archived: false, notFound: false, title: 'Refactor' }),
      dispatchImpl: async (cid, txt) => { dispatched.push([cid, txt]); return { ok: true, method: 'agentapi-as-user' }; },
    });
    storeB.removeEntry('conv-auto-2');
    // Observe 0% exhaustion
    await engine.tick({ forceQuota: true });
    assert.equal(storeB.getEntry('conv-auto-1').armedState, 'waiting_reset');
    // Backdate sawExhaustedAt past 15s wait and refill quota to 100% while still RUNNING
    storeB.updateEntry('conv-auto-1', { sawExhaustedAt: Date.now() - 60_000 });
    quotaRem = 100;
    await engine.tick({ forceQuota: true });
    assert.equal(dispatched.length, 0, 'Must never interrupt a RUNNING conversation');
    // Now idle -> resumes!
    runState = 'RUN_STATE_IDLE';
    await engine.tick({ forceQuota: true });
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0][0], 'conv-auto-1');
    assert.equal(storeB.getEntry('conv-auto-1').resumeCount, 1);
    assert.equal(storeB.getEntry('conv-auto-1').armedState, 'armed');

    // 10. MCP status + disarm
    const statusRes = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'get_auto_resume_status', arguments: { conversation_id: 'conv-auto-1' } } },
      { readLimitsImpl: async () => snapAt(100, 80), autoResumeStore: storeA },
    );
    assert.equal(JSON.parse(statusRes.result.content[0].text).isArmed, true);

    const disarmRes = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'set_auto_resume', arguments: { conversation_id: 'conv-auto-1', enabled: false } } },
      { readLimitsImpl: async () => snapAt(100, 80), autoResumeStore: storeA },
    );
    assert.equal(JSON.parse(disarmRes.result.content[0].text).enabled, false);
    assert.equal(storeB.getEntry('conv-auto-1'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
