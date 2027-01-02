import { existsSync, readdirSync, readFileSync, statSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { loopbackFetch } from './loopback_fetch.mjs';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}

export function isSqliteAvailable() {
  return typeof DatabaseSync === 'function';
}

// ---------------- Zero-Dependency Protobuf Reader ----------------

function readVarint(buf, offset) {
  let val = 0n;
  let shift = 0n;
  let i = offset;
  while (i < buf.length && i - offset < 10) {
    const b = buf[i++];
    if (i - offset === 10 && b > 1) throw new RangeError('Invalid varint');
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [Number(val), i];
    shift += 7n;
  }
  throw new RangeError('Truncated varint');
}

export function parsePbMap(buf) {
  const fields = new Map();
  if (!buf || !buf.length) return fields;
  let i = 0;
  while (i < buf.length) {
    try {
      const [tag, ni] = readVarint(buf, i);
      i = ni;
      const fn = tag >>> 3;
      const wt = tag & 7;
      if (fn === 0) break;
      let arr = fields.get(fn);
      if (!arr) {
        arr = [];
        fields.set(fn, arr);
      }
      if (wt === 0) {
        const [val, ni2] = readVarint(buf, i);
        i = ni2;
        arr.push(val);
      } else if (wt === 2) {
        const [len, ni2] = readVarint(buf, i);
        i = ni2;
        if (len < 0 || i + len > buf.length) break;
        arr.push(buf.subarray(i, i + len));
        i += len;
      } else if (wt === 5) {
        if (i + 4 > buf.length) break;
        arr.push(buf.subarray(i, i + 4));
        i += 4;
      } else if (wt === 1) {
        if (i + 8 > buf.length) break;
        arr.push(buf.subarray(i, i + 8));
        i += 8;
      } else {
        break;
      }
    } catch {
      break;
    }
  }
  return fields;
}

// ---------------- Model, Speed, Cost & Parsing Helpers ----------------

export const MIN_DECODE_SPEED_TOKENS = 50;
export const MIN_DECODE_SPEED_STREAM_SEC = 0.35;
export const MAX_SANE_DECODE_TOK_PER_SEC = 800;

function formatFallbackModelId(rawId) {
  const s = String(rawId || '').trim();
  if (!s) return '';
  if (/^gemini-3\.8-flash/i.test(s)) return 'Gemini 3.8 Flash';
  if (/^gemini-4-neon/i.test(s)) return 'Gemini 4 Neon';
  if (/^gemini-4-hydrogen/i.test(s)) return 'Gemini 4 Hydrogen';
  if (/^gemini-4-carbon/i.test(s)) return 'Gemini 4 Carbon';
  if (/^gemini-4-argon/i.test(s)) return 'Gemini 4 Argon';
  if (/^gemini-pro-coordinator|^gemini-pro-orchestrator/i.test(s)) return 'Gemini Orchestrator';
  return s
    .replace(/-preview.*$/i, '')
    .replace(/-n\d*$/i, '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map(w => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export function normalizeModelFamily(rawName) {
  const s = String(rawName || '').trim();
  if (!s) return 'Unknown Model';
  return s.replace(/\s*\((?:off|low|medium|high|extra|xhigh|max|minimal|extra high)(?:\s+thinking)?\)\s*$/i, '').trim() || s;
}

export function detectModelProvider(modelName, rawModelId = '') {
  const s = `${modelName || ''} ${rawModelId || ''}`.toLowerCase();
  if (/gemini|gemma|google|palm/.test(s)) return 'Google';
  if (/claude|opus|sonnet|haiku|anthropic/.test(s)) return 'Anthropic';
  if (/gpt|codex|openai|\bo[134](?:-|\b)/.test(s)) return 'OpenAI';
  if (/deepseek/.test(s)) return 'DeepSeek';
  if (/qwen/.test(s)) return 'Alibaba';
  return 'Local';
}

function detectAppNameFromDir(convDir) {
  const norm = String(convDir || '').replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/antigravity-cli/')) return 'AGY CLI';
  if (norm.includes('/antigravity-ide/')) return 'AGY IDE';
  return 'Antigravity';
}

export function getModelPricingUsdPerM(modelName) {
  const n = String(modelName || '').toLowerCase();
  if (n.includes('opus')) return { inPerM: 15.0, cachedPerM: 1.5, outPerM: 75.0 };
  if (n.includes('sonnet')) return { inPerM: 3.0, cachedPerM: 0.3, outPerM: 15.0 };
  if (n.includes('haiku')) return { inPerM: 0.8, cachedPerM: 0.08, outPerM: 4.0 };
  if (n.includes('neon') || n.includes('ultra')) return { inPerM: 2.5, cachedPerM: 0.25, outPerM: 15.0 };
  if (n.includes('carbon') || n.includes('pro')) return { inPerM: 2.0, cachedPerM: 0.2, outPerM: 12.0 };
  if (n.includes('hydrogen') || n.includes('argon')) return { inPerM: 1.25, cachedPerM: 0.125, outPerM: 10.0 };
  if (n.includes('flash') || n.includes('lite') || n.includes('mini')) return { inPerM: 0.3, cachedPerM: 0.03, outPerM: 2.5 };
  if (n.includes('gpt') || n.includes('codex') || n.includes('o3') || n.includes('o4')) return { inPerM: 2.5, cachedPerM: 0.25, outPerM: 10.0 };
  return { inPerM: 2.0, cachedPerM: 0.2, outPerM: 12.0 };
}

export function estimateRequestCostUsd(req) {
  const p = getModelPricingUsdPerM(req.modelDisplayName);
  const inputUsd = ((req.uncachedIn || 0) / 1e6) * p.inPerM;
  const cachedUsd = ((req.cachedIn || 0) / 1e6) * p.cachedPerM;
  const outputUsd = ((req.totalOut || 0) / 1e6) * p.outPerM;
  const totalUsd = inputUsd + cachedUsd + outputUsd;
  const savedUsd = ((req.cachedIn || 0) / 1e6) * Math.max(0, p.inPerM - p.cachedPerM);
  return { inputUsd, cachedUsd, outputUsd, totalUsd, savedUsd, pricing: p };
}

export function computeDecodeSpeed({ totalOut = 0, ttft = null, streaming = null } = {}) {
  const out = Number(totalOut) || 0;
  const wait = typeof ttft === 'number' && Number.isFinite(ttft) && ttft >= 0 ? ttft : 0;
  const stream = typeof streaming === 'number' && Number.isFinite(streaming) && streaming >= 0 ? streaming : null;
  const totalSec = wait + (stream || 0);
  const e2eSpeed = totalSec > 0 && out > 0 ? Math.round((out / totalSec) * 10) / 10 : null;

  if (out <= 0 || stream === null || stream <= 0) {
    return { speed: null, e2eSpeed, speedSkipReason: 'no_stream' };
  }
  if (out < MIN_DECODE_SPEED_TOKENS || stream < MIN_DECODE_SPEED_STREAM_SEC) {
    return { speed: null, e2eSpeed, speedSkipReason: 'short_step' };
  }
  const rawDecode = out / stream;
  if (!Number.isFinite(rawDecode) || rawDecode <= 0) {
    return { speed: null, e2eSpeed, speedSkipReason: 'no_stream' };
  }
  if (rawDecode > MAX_SANE_DECODE_TOK_PER_SEC) {
    return { speed: null, e2eSpeed, speedSkipReason: 'buffered_burst' };
  }
  return {
    speed: Math.round(rawDecode * 10) / 10,
    e2eSpeed,
    speedSkipReason: '',
  };
}

export function parseCompactStepTokens(metadataBuf, payloadBuf) {
  let summaryTokens = 0;
  let summaryBytes = 0;
  let extraBytes = 0;

  if (metadataBuf) {
    const mm = parsePbMap(Buffer.isBuffer(metadataBuf) ? metadataBuf : Buffer.from(metadataBuf));
    const u9 = mm.get(9)?.[0];
    if (Buffer.isBuffer(u9)) {
      const um = parsePbMap(u9);
      const replyTok = um.get(10)?.[0] || 0;
      const totalOut = um.get(3)?.[0] || 0;
      const thinkTok = um.get(9)?.[0] || 0;
      summaryTokens = replyTok || Math.max(0, totalOut - thinkTok) || 0;
    }
  }
  if (payloadBuf) {
    const pm = parsePbMap(Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf));
    const f30 = pm.get(30)?.[0];
    if (Buffer.isBuffer(f30)) {
      const m30 = parsePbMap(f30);
      const sumBuf = m30.get(5)?.[0];
      if (Buffer.isBuffer(sumBuf)) summaryBytes = sumBuf.length;
      for (const fn of [14, 30]) {
        for (const v of m30.get(fn) || []) {
          if (Buffer.isBuffer(v)) extraBytes += v.length;
        }
      }
    }
  }
  if (!summaryTokens && summaryBytes > 0) {
    summaryTokens = Math.round(summaryBytes / 3.2);
  }
  const extraTokens = extraBytes > 0 ? Math.min(8_000, Math.round(extraBytes / 3.5)) : 0;
  return { summaryTokens, summaryBytes, extraTokens };
}

export function estimatePostCompactContext({
  firstGenCtx = 0,
  learnedBaseTokens = 0,
  maxContext = 200_000,
  prevUsedContext = 0,
  summaryTokens = 0,
  extraTokens = 0,
}) {
  const baseCap = Math.max(16_000, Math.round((maxContext || 200_000) * 0.25));
  const baseSystemTokens = learnedBaseTokens > 0
    ? Math.min(learnedBaseTokens, baseCap)
    : firstGenCtx > 0
      ? Math.min(firstGenCtx, baseCap)
      : 16_000;
  const est = Math.max(summaryTokens + extraTokens, baseSystemTokens + summaryTokens + extraTokens);
  return prevUsedContext > 0 ? Math.min(prevUsedContext, est) : est;
}

export function parseGenMetadataRow(idx, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
  const top = parsePbMap(buf);
  if (!top.has(1)) return null;

  const stepIndices = [];
  for (const val of top.get(2) || []) {
    if (typeof val === 'number') stepIndices.push(val);
    else if (Buffer.isBuffer(val)) {
      for (let off = 0; off < val.length;) {
        const [n, next] = readVarint(val, off);
        stepIndices.push(n);
        off = next;
      }
    }
  }

  const m1 = parsePbMap(top.get(1)[0]);
  const usage = parsePbMap(m1.get(4)?.[0] || Buffer.alloc(0));
  const uncachedIn = usage.get(2)?.[0] || 0;
  const cachedIn = usage.get(5)?.[0] || 0;
  const totalOut = usage.get(3)?.[0] || 0;
  const thinkTokens = usage.get(9)?.[0] || 0;
  const replyTokens = usage.get(10)?.[0] || Math.max(0, totalOut - thinkTokens);
  const contextTokens = uncachedIn + cachedIn;

  const readDuration = fn => {
    const raw = m1.get(fn)?.[0];
    if (!raw) return null;
    const d = parsePbMap(raw);
    const sec = (d.get(1)?.[0] || 0) + (d.get(2)?.[0] || 0) / 1e9;
    return Number.isFinite(sec) && sec >= 0 && sec < 3600 ? sec : null;
  };
  const ttft = readDuration(11);
  const streaming = readDuration(12);
  const { speed, e2eSpeed, speedSkipReason } = computeDecodeSpeed({ totalOut, ttft, streaming });

  let maxContextTokens = 0;
  const m9 = m1.get(9)?.[0] ? parsePbMap(m1.get(9)[0]) : null;
  const m10 = m9?.get(10)?.[0] ? parsePbMap(m9.get(10)[0]) : null;
  if (m10?.has(4)) maxContextTokens = m10.get(4)[0] || 0;

  const rawDisplay = Buffer.isBuffer(m1.get(21)?.[0]) ? m1.get(21)[0].toString('utf8').trim() : '';
  const rawModelId = Buffer.isBuffer(m1.get(19)?.[0]) ? m1.get(19)[0].toString('utf8').trim() : '';
  const modelDisplayName = rawDisplay || formatFallbackModelId(rawModelId);

  return {
    idx,
    stepIndices,
    uncachedIn,
    cachedIn,
    contextTokens,
    replyTokens,
    thinkTokens,
    totalOut,
    maxContextTokens,
    ttft,
    streaming,
    speed,
    e2eSpeed,
    speedSkipReason,
    modelDisplayName,
    rawModelId,
    atMs: 0,
  };
}

export function extractPrimaryCommand(cmdLine, platform = process.platform) {
  if (typeof cmdLine !== 'string') return '';
  const text = cmdLine.trim();
  if (!text) return '';
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  for (const line of lines) {
    const cleaned = line
      .replace(/^(?:cd|Set-Location)\s+[^;&|]+(?:&&|;)\s*/i, '')
      .replace(/^export\s+[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/i, '')
      .replace(/^(?:(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+))\s+)+/, '')
      .replace(/^(?:sudo|env)\s+(?:-[A-Za-z]+\s+)*/, '')
      .trim();
    if (!cleaned || /^(?:if|then|elif|else|fi|for|while|until|do|done|case|esac)\b/.test(cleaned)) continue;
    const first = /^["']?([a-zA-Z0-9_.:\\/+-]+)["']?/.exec(cleaned)?.[1] || '';
    if (!first) continue;
    if (first.includes('\\') || first.includes('/')) {
      const base = basename(first).replace(/\.(?:exe|cmd|bat|ps1)$/i, '');
      if (/^python/i.test(base)) return 'python';
      return base || '';
    }
    if (/^python(?:\d|\.)*$/i.test(first)) return 'python';
    if (/^[a-zA-Z][a-zA-Z0-9_.-]{1,28}$/.test(first)) return first;
  }
  return platform === 'win32' ? 'powershell' : 'bash';
}

export function extractSkillName(pathStr) {
  if (typeof pathStr !== 'string' || !/SKILL\.md$/i.test(pathStr.trim())) return '';
  const norm = pathStr.trim().replace(/\\/g, '/');
  const direct = /\/skills\/([^/]+)\/SKILL\.md$/i.exec(norm);
  if (direct && direct[1] && direct[1].toLowerCase() !== 'skills') return direct[1];
  const pluginLevel = /\/([^/]+)\/skills\/SKILL\.md$/i.exec(norm);
  if (pluginLevel && pluginLevel[1]) return pluginLevel[1];
  const fallback = /\/([^/]+)\/SKILL\.md$/i.exec(norm);
  return fallback ? fallback[1] : '';
}

function parseWorkspaceInfo(workspaceUrisRaw) {
  if (!workspaceUrisRaw || typeof workspaceUrisRaw !== 'string') {
    return { label: 'Global', pathHint: '' };
  }
  try {
    const arr = JSON.parse(workspaceUrisRaw);
    const first = Array.isArray(arr) ? String(arr[0] || '') : '';
    if (!first) return { label: 'Global', pathHint: '' };
    const clean = decodeURIComponent(first.replace(/^file:\/\/(?:localhost)?/i, ''))
      .replace(/^\/([a-zA-Z]:)/, '$1')
      .replace(/[\\/]+$/, '');
    const parts = clean.split(/[\\/]+/).filter(Boolean);
    return { label: parts[parts.length - 1] || 'Global', pathHint: clean.replace(/\\/g, '/') };
  } catch {
    return { label: 'Global', pathHint: '' };
  }
}

export function getConversationDirs(dataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
  if (dataDir) {
    const root = resolve(dataDir);
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') return [join(dirname(dir), 'conversations')];
    }
    return [join(root, 'conversations')];
  }
  return ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(p => join(homedir(), '.gemini', p, 'conversations'));
}

function readStepTimestamps(metadataBuf) {
  if (!metadataBuf) return { startMs: 0, endMs: 0, durationSec: 0, map: null };
  const sm = parsePbMap(Buffer.isBuffer(metadataBuf) ? metadataBuf : Buffer.from(metadataBuf));
  const readTs = fn => {
    const raw = sm.get(fn)?.[0];
    if (!raw || !Buffer.isBuffer(raw)) return 0;
    const p = parsePbMap(raw);
    const sec = p.has(1) ? Number(p.get(1)[0]) : 0;
    const nano = p.has(2) ? Number(p.get(2)[0]) : 0;
    return sec > 0 ? sec * 1000 + Math.floor(nano / 1e6) : 0;
  };
  const ts1 = readTs(1);
  const ts7 = readTs(7);
  const ts8 = readTs(8);
  const startMs = ts1 || ts7 || ts8 || 0;
  const endMs = Math.max(ts8, ts7, ts1);
  const rawDur = startMs > 0 && endMs > startMs ? (endMs - startMs) / 1000 : 0;
  const durationSec = rawDur > 0 && rawDur <= 600 ? rawDur : 0;
  return { startMs, endMs, durationSec, map: sm };
}

function extractToolCallFromMeta(sm) {
  if (!sm) return null;
  for (const vals of sm.values()) {
    for (const v of vals) {
      if (!Buffer.isBuffer(v) || v.length < 6) continue;
      const inner = parsePbMap(v);
      const nBuf = inner.get(2)?.[0];
      const aBuf = inner.get(3)?.[0];
      if (!Buffer.isBuffer(nBuf) || !Buffer.isBuffer(aBuf)) continue;
      const name = nBuf.toString('utf8').trim();
      if (!name || name.length > 80 || !/^[a-zA-Z0-9_.:-]+$/.test(name)) continue;
      const argsStr = aBuf.toString('utf8');
      if (!argsStr.startsWith('{')) continue;
      let command = '';
      let skillName = '';
      let toolSummary = '';
      let targetPath = '';
      let query = '';
      let mcpServer = '';
      let mcpTool = '';
      try {
        const args = JSON.parse(argsStr);
        if (name === 'call_mcp_tool') {
          mcpServer = String(args.ServerName || args.serverName || '').trim();
          mcpTool = String(args.ToolName || args.toolName || '').trim();
        }
        if (name === 'run_command' || name.includes('command') || name.includes('bash')) {
          command = extractPrimaryCommand(args.CommandLine || args.command || args.cmd || '');
        }
        if (typeof args.toolSummary === 'string' && args.toolSummary.trim()) {
          toolSummary = args.toolSummary.trim();
        }
        const pathArg = args.Path || args.AbsolutePath || args.TargetFile || args.FilePath || args.DirectoryPath || '';
        if (typeof pathArg === 'string' && pathArg.trim()) {
          targetPath = pathArg.trim();
          if (/SKILL\.md$/i.test(targetPath)) skillName = extractSkillName(targetPath);
        }
        if (typeof args.query === 'string' && args.query.trim()) query = args.query.trim();
        else if (typeof args.Query === 'string' && args.Query.trim()) query = args.Query.trim();
        else if (typeof args.focus === 'string' && args.focus.trim()) toolSummary = args.focus.trim();
        else if (name === 'invoke_subagent' && typeof args.Role === 'string' && args.Role.trim()) {
          toolSummary = `${args.Role.trim()}${args.TypeName ? ` (${args.TypeName})` : ''}`;
        }
      } catch {}
      return { name, command, skillName, toolSummary, targetPath, query, mcpServer, mcpTool };
    }
  }
  return null;
}

export function extractThoughtFromStepPayload(payloadBuf) {
  if (!payloadBuf) return { thought: '', reply: '', toolCallCount: 0 };
  try {
    const top = parsePbMap(Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf));
    const f20raw = top.get(20)?.[0];
    if (!Buffer.isBuffer(f20raw)) return { thought: '', reply: '', toolCallCount: 0 };
    const f20 = parsePbMap(f20raw);
    const readStr = fn => {
      const b = f20.get(fn)?.[0];
      return Buffer.isBuffer(b) && b.length ? b.toString('utf8').trim() : '';
    };
    const thought = readStr(3);
    const reply = readStr(8) || readStr(1) || readStr(2);
    const toolCallCount = Array.isArray(f20.get(7)) ? f20.get(7).length : 0;
    return { thought, reply, toolCallCount };
  } catch {
    return { thought: '', reply: '', toolCallCount: 0 };
  }
}

/**
 * Maps tool calls to semantic vector icon keys (zero Unicode emojis).
 */
export function formatToolStepLabel(tc) {
  if (!tc || !tc.name) return { kind: 'tool', label: 'Running tool', detail: '' };
  const n = tc.name.toLowerCase();
  const shortFile = tc.targetPath ? basename(tc.targetPath.replace(/\\/g, '/')) : '';
  if (n === 'read_file' || n.includes('view_file') || n.includes('read')) {
    return { kind: 'file', label: shortFile ? `Reading ${shortFile}` : 'Reading file', detail: tc.toolSummary || shortFile };
  }
  if (n === 'edit_file' || n.includes('replace') || n.includes('multi_replace')) {
    return { kind: 'edit', label: shortFile ? `Editing ${shortFile}` : 'Editing file', detail: tc.toolSummary || shortFile };
  }
  if (n === 'write_file' || n.includes('write_to_file')) {
    return { kind: 'write', label: shortFile ? `Writing ${shortFile}` : 'Writing file', detail: tc.toolSummary || shortFile };
  }
  if (n === 'run_command' || n.includes('command') || n.includes('bash')) {
    return { kind: 'terminal', label: tc.toolSummary || (tc.command ? `Running ${tc.command}` : 'Running command'), detail: tc.command || '' };
  }
  if (n.includes('search_web') || n.includes('web_search')) {
    return { kind: 'search', label: tc.query ? `Web search: ${tc.query.slice(0, 40)}` : 'Searching web', detail: tc.query || '' };
  }
  if (n.includes('grep') || n.includes('find') || n.includes('list_dir')) {
    return { kind: 'folder', label: tc.toolSummary || (shortFile ? `Scanning ${shortFile}` : 'Searching codebase'), detail: shortFile || tc.query || '' };
  }
  if (n.includes('subagent') || n.includes('browser')) {
    return { kind: 'layers', label: tc.toolSummary || `Subagent (${tc.name})`, detail: '' };
  }
  if (n === 'call_mcp_tool' && tc.mcpTool) {
    return { kind: 'plug', label: `MCP: ${tc.mcpTool}`, detail: tc.mcpServer || '' };
  }
  return { kind: 'tool', label: tc.toolSummary || `Tool: ${tc.name}`, detail: shortFile || tc.command || '' };
}

export function parseQuotaGroups(data) {
  const rawGroups = data?.response?.groups ?? data?.groups ?? [];
  const winRank = w => {
    const k = String(w || '').toLowerCase();
    if (k.includes('5h') || k.includes('five')) return 0;
    if (k.includes('day') || k.includes('24h')) return 1;
    if (k.includes('week')) return 2;
    return 3;
  };
  return (Array.isArray(rawGroups) ? rawGroups : []).map(g => {
    const rawList = Array.isArray(g.buckets)
      ? g.buckets
      : Array.isArray(g.quotaWindows)
        ? g.quotaWindows
        : Array.isArray(g.windows)
          ? g.windows
          : [];
    const windows = rawList
      .map(w => ({
        id: w.bucketId || w.id || '',
        window: w.window || w.windowType || '',
        label: w.window === '5h'
          ? '5-Hour'
          : w.window === 'weekly'
            ? 'Weekly'
            : (w.displayName || w.label || w.window || w.windowType || 'Window'),
        remainingFraction: typeof w.remainingFraction === 'number' ? w.remainingFraction : null,
        resetTime: typeof w.resetTime === 'string' ? w.resetTime : '',
      }))
      .sort((a, b) => winRank(a.window || a.id) - winRank(b.window || b.id));
    const primary = windows.find(w => typeof w.remainingFraction === 'number') || windows[0] || null;
    const soonestReset = windows
      .map(w => ({ ts: Date.parse(w.resetTime || ''), iso: w.resetTime }))
      .filter(x => Number.isFinite(x.ts) && x.ts > 0)
      .sort((a, b) => a.ts - b.ts)[0]?.iso || '';
    return {
      name: g.displayName || g.groupName || g.id || 'Model Pool',
      remainingFraction: typeof g.remainingFraction === 'number' ? g.remainingFraction : (primary?.remainingFraction ?? null),
      resetTime: g.resetTime || primary?.resetTime || soonestReset || '',
      windows,
    };
  });
}

function dateKeyLocal(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function startOfTodayLocalMs(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const roundUsd = v => Math.round((Number(v) || 0) * 10000) / 10000;
const roundSec = v => Math.round((Number(v) || 0) * 10) / 10;

export const QUOTA_LOCAL_TTL_MS = 15_000;
export const QUOTA_ACTIVE_FORCE_MS = 25_000;
export const QUOTA_IDLE_FORCE_MS = 90_000;
export const QUOTA_EXPLICIT_FORCE_MIN_MS = 3_000;
export const QUOTA_RESET_DUE_FORCE_MS = 15_000;

export function hasDueQuotaReset(groups, now = Date.now()) {
  if (!Array.isArray(groups)) return false;
  for (const g of groups) {
    for (const w of Array.isArray(g?.windows) ? g.windows : []) {
      if (!w?.resetTime) continue;
      const ts = Date.parse(w.resetTime);
      if (Number.isFinite(ts) && ts > 0 && now >= ts) return true;
    }
  }
  return false;
}

export function decideQuotaRefresh({
  force = false,
  now = Date.now(),
  fetchedAt = 0,
  lastForceAt = 0,
  hasCache = false,
  activityChanged = false,
  resetDue = false,
} = {}) {
  const sinceFetch = now - fetchedAt;
  const sinceForce = now - lastForceAt;
  if (!hasCache) return { shouldFetch: true, forceRefresh: true };
  if (force) {
    return { shouldFetch: true, forceRefresh: sinceForce >= QUOTA_EXPLICIT_FORCE_MIN_MS };
  }
  if (resetDue && sinceForce >= QUOTA_RESET_DUE_FORCE_MS) {
    return { shouldFetch: true, forceRefresh: true };
  }
  if (activityChanged && sinceForce >= QUOTA_ACTIVE_FORCE_MS) {
    return { shouldFetch: true, forceRefresh: true };
  }
  if (!activityChanged && sinceForce >= QUOTA_IDLE_FORCE_MS) {
    return { shouldFetch: true, forceRefresh: true };
  }
  if (sinceFetch >= QUOTA_LOCAL_TTL_MS) {
    return { shouldFetch: true, forceRefresh: false };
  }
  return { shouldFetch: false, forceRefresh: false };
}

// ---------------- Ultra-Fast O(delta) Incremental Telemetry Engine ----------------

export function createTelemetryEngine({
  conversationDirs = getConversationDirs(),
  daemonDirs = [join(homedir(), '.gemini', 'antigravity', 'daemon')],
  enableFsWatch = true,
  fetchImpl = loopbackFetch,
  nowImpl = () => Date.now(),
} = {}) {
  const dbCache = new Map();
  const resolvedDbByConvId = new Map();
  const hotHandles = new Map(); // LRU (max 2) of warm read-only SQLite handles + prepared statements
  const watchers = [];
  let fsDirtyVersion = 1;
  let externalFsDirtyVersion = 1;
  let lastInspectedFile = '';
  let quotaCache = { groups: [], fetchedAt: 0, lastForceAt: 0, lastForceActivityVer: -1 };
  let convMetaCache = { map: new Map(), at: 0 };
  let dashboardMemo = { dirtyVer: -1, dayKey: '', at: 0, data: null };
  let todayByDb = new Map(); // dbPath -> { dayKey, costUsd, tokens, requests }
  let todayBootstrappedDay = '';
  let todayExtDirtyVer = -1;
  let todayLastFullScanAt = 0;
  let todayMemo = { ver: -1, dayKey: '', data: { costUsd: 0, tokens: 0, requests: 0 } };
  let todayLocalVer = 0;
  let closed = false;

  if (enableFsWatch) {
    for (const dir of conversationDirs) {
      if (!existsSync(dir)) continue;
      try {
        const w = watch(dir, { persistent: false }, (_ev, filename) => {
          fsDirtyVersion++;
          const base = String(filename || '').replace(/-(?:wal|shm)$/, '');
          if (!base || base !== lastInspectedFile) {
            externalFsDirtyVersion++;
          }
        });
        w.on('error', () => {});
        watchers.push(w);
      } catch {}
    }
  }

  const closeHotHandle = dbPath => {
    const h = hotHandles.get(dbPath);
    if (!h) return;
    clearTimeout(h.timer);
    hotHandles.delete(dbPath);
    try { h.db.close(); } catch {}
  };

  const prepareStatements = db => ({
    maxIdx: db.prepare('SELECT MAX(idx) AS maxIdx FROM steps'),
    lastUserIdx: db.prepare('SELECT MAX(idx) AS uIdx FROM steps WHERE step_type = 14'),
    allSteps: db.prepare(
      'SELECT idx, step_type, status, metadata, CASE WHEN step_type = 23 AND status = 3 THEN step_payload ELSE NULL END AS compact_payload, CASE WHEN step_type = 15 AND idx > ? THEN step_payload ELSE NULL END AS thought_payload FROM steps ORDER BY idx ASC',
    ),
    deltaSteps: db.prepare(
      'SELECT idx, step_type, status, metadata, CASE WHEN step_type = 23 AND status = 3 THEN step_payload ELSE NULL END AS compact_payload, CASE WHEN step_type = 15 THEN step_payload ELSE NULL END AS thought_payload FROM steps WHERE idx > ? ORDER BY idx ASC',
    ),
    stepByIdx: db.prepare(
      'SELECT idx, step_type, status, metadata, CASE WHEN step_type = 23 AND status = 3 THEN step_payload ELSE NULL END AS compact_payload, CASE WHEN step_type = 15 THEN step_payload ELSE NULL END AS thought_payload FROM steps WHERE idx = ?',
    ),
    allGen: db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC'),
    deltaGen: db.prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx ASC'),
  });

  const acquireHotDb = dbPath => {
    let h = hotHandles.get(dbPath);
    if (h) {
      clearTimeout(h.timer);
      h.timer = setTimeout(() => closeHotHandle(dbPath), 12_000);
      h.timer.unref?.();
      hotHandles.delete(dbPath);
      hotHandles.set(dbPath, h);
      return h;
    }
    if (hotHandles.size >= 2) {
      const oldestKey = hotHandles.keys().next().value;
      if (oldestKey) closeHotHandle(oldestKey);
    }
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const stmts = prepareStatements(db);
    const timer = setTimeout(() => closeHotHandle(dbPath), 12_000);
    timer.unref?.();
    h = { db, stmts, timer };
    hotHandles.set(dbPath, h);
    return h;
  };

  const close = () => {
    closed = true;
    for (const k of [...hotHandles.keys()]) closeHotHandle(k);
    for (const w of watchers) { try { w.close(); } catch {} }
    watchers.length = 0;
  };

  const readConversationMeta = (force = false) => {
    const now = Date.now();
    if (!force && convMetaCache.at && now - convMetaCache.at < 4000) return convMetaCache.map;
    const meta = new Map();
    if (!DatabaseSync) return meta;
    for (const dir of conversationDirs) {
      const sumPath = join(dirname(dir), 'conversation_summaries.db');
      if (!existsSync(sumPath)) continue;
      let db;
      try {
        db = new DatabaseSync(sumPath, { readOnly: true });
        const rows = db.prepare('SELECT conversation_id, title, preview, step_count, workspace_uris FROM conversation_summaries').all();
        for (const row of rows) {
          if (!row?.conversation_id) continue;
          const ws = parseWorkspaceInfo(row.workspace_uris);
          meta.set(String(row.conversation_id), {
            title: String(row.title || row.preview || '').trim(),
            workspace: ws.label,
            workspacePath: ws.pathHint,
            stepCount: Number(row.step_count) || 0,
          });
        }
      } catch {}
      finally { try { db?.close(); } catch {} }
    }
    convMetaCache = { map: meta, at: now };
    return meta;
  };

  const resolveDb = (conversationId, allowLatest = true) => {
    if (conversationId && /^[0-9a-zA-Z_-]+$/.test(conversationId)) {
      const cachedPath = resolvedDbByConvId.get(conversationId);
      if (cachedPath && statSync(cachedPath, { throwIfNoEntry: false })?.isFile()) return cachedPath;
      for (const dir of conversationDirs) {
        const p = join(dir, `${conversationId}.db`);
        if (statSync(p, { throwIfNoEntry: false })?.isFile()) {
          resolvedDbByConvId.set(conversationId, p);
          return p;
        }
      }
    }
    if (!allowLatest) return null;
    let best = null;
    let bestMtime = -1;
    for (const dir of conversationDirs) {
      let entries;
      try { entries = readdirSync(dir); } catch { continue; }
      for (const file of entries) {
        if (!file.endsWith('.db')) continue;
        const p = join(dir, file);
        const st = statSync(p, { throwIfNoEntry: false });
        if (!st) continue;
        const walSt = statSync(p + '-wal', { throwIfNoEntry: false });
        const mtime = Math.max(st.mtimeMs || 0, walSt?.mtimeMs || 0);
        if (mtime > bestMtime) {
          bestMtime = mtime;
          best = p;
        }
      }
    }
    return best;
  };

  const resetTurnState = (state, userIdx, userMs) => {
    state.lastUserStepIdx = userIdx;
    state.lastUserStepMs = userMs;
    state.turnStepCount = 0;
    state.turnStepIndices.clear();
    state.turnToolsByIdx.clear();
    state.turnRunningByIdx.clear();
    state.seenThoughtIndices.clear();
    // Prune stale open steps from earlier turns so abandoned steps never accumulate
    for (const oi of [...state.openStepIndices]) {
      if (oi < userIdx) state.openStepIndices.delete(oi);
    }
    state.latestThought = '';
    state.thoughtCount = 0;
    state.turnStartMs = userMs || 0;
    state.latestActMs = userMs || state.lastStepMs;
  };

  const processStepRow = (state, s, fallbackMs) => {
    const idx = Number(s.idx) || 0;
    if (idx > state.maxStepIdx) state.maxStepIdx = idx;

    const status = Number(s.status) || 0;
    // CortexStepStatus active states: 1=PENDING, 2=RUNNING, 8=GENERATING, 11=QUEUED
    // (4=INVALID, 5=CLEARED, 6=CANCELED, 7=ERROR, 9=WAITING, 12=INTERRUPTED are non-rolling)
    const isRun = status === 1 || status === 2 || status === 8 || status === 11;
    if (isRun) state.openStepIndices.add(idx);
    else state.openStepIndices.delete(idx);

    const { startMs, endMs, durationSec, map } = readStepTimestamps(s.metadata);
    const atMs = endMs || startMs || 0;
    if (atMs > 0) {
      state.stepTimeByIdx.set(idx, atMs);
      if (atMs > state.lastStepMs) state.lastStepMs = atMs;
    }

    if (s.step_type === 14) {
      state.userStepIndices.add(idx);
      if (idx > state.lastUserStepIdx) {
        resetTurnState(state, idx, atMs || state.lastStepMs || fallbackMs);
      } else if (idx === state.lastUserStepIdx && !state.lastUserStepMs && atMs) {
        state.lastUserStepMs = atMs;
        if (!state.turnStartMs) state.turnStartMs = atMs;
      }
    }

    if (s.step_type === 23) {
      if (status === 3) {
        state.pendingCompactIndices.delete(idx);
        if (!state.completedCompactsByIdx.has(idx)) {
          const { summaryTokens, extraTokens } = parseCompactStepTokens(s.metadata, s.compact_payload);
          const cp = { idx, summaryTokens, extraTokens };
          state.completedCompactsByIdx.set(idx, cp);
          state.completedCompactsSorted.push(cp);
          if (state.completedCompactsSorted.length > 1 && idx < state.completedCompactsSorted[state.completedCompactsSorted.length - 2].idx) {
            state.completedCompactsSorted.sort((a, b) => a.idx - b.idx);
          }
        }
      } else if (status === 1 || status === 2) {
        state.pendingCompactIndices.add(idx);
      } else {
        state.pendingCompactIndices.delete(idx);
      }
    }

    let toolCall = null;
    let toolFmt = null;
    if (s.step_type === 132 || map) {
      toolCall = extractToolCallFromMeta(map);
      if (toolCall) {
        toolFmt = formatToolStepLabel(toolCall);
        const ev = {
          idx,
          stepStatus: status,
          name: toolCall.name,
          effectiveName: toolCall.mcpTool || toolCall.name,
          kind: toolFmt.kind,
          label: toolFmt.label,
          detail: toolFmt.detail,
          command: toolCall.command,
          skillName: toolCall.skillName,
          atMs: atMs || state.lastStepMs || fallbackMs,
          durationSec,
        };
        const existingPos = state.toolEventPosByIdx.get(idx);
        if (existingPos !== undefined) {
          state.toolEventsSorted[existingPos] = ev;
        } else {
          state.toolEventPosByIdx.set(idx, state.toolEventsSorted.length);
          state.toolEventsSorted.push(ev);
          if (state.toolEventsSorted.length > 1 && idx < state.toolEventsSorted[state.toolEventsSorted.length - 2].idx) {
            state.toolEventsSorted.sort((a, b) => a.idx - b.idx);
            state.toolEventPosByIdx.clear();
            for (let i = 0; i < state.toolEventsSorted.length; i++) state.toolEventPosByIdx.set(state.toolEventsSorted[i].idx, i);
          }
        }
      }
    }

    // Incremental O(1) current-turn live activity update (eliminates turnTail rescan!)
    if (state.lastUserStepIdx >= 0 && idx > state.lastUserStepIdx) {
      state.turnStepIndices.add(idx);
      state.turnStepCount = state.turnStepIndices.size;
      if (!state.turnStartMs && startMs) state.turnStartMs = startMs;
      if (atMs > state.latestActMs) state.latestActMs = atMs;

      if (s.step_type === 15) {
        const { thought, reply } = extractThoughtFromStepPayload(s.thought_payload);
        if (thought) {
          if (!state.seenThoughtIndices.has(idx)) {
            state.seenThoughtIndices.add(idx);
            state.thoughtCount++;
          }
          state.latestThought = thought;
        }
        if (isRun) {
          state.turnRunningByIdx.set(idx, { stepType: 15, phase: reply ? 'responding' : 'thinking', tool: null });
        } else {
          state.turnRunningByIdx.delete(idx);
        }
      } else if (s.step_type === 132) {
        if (toolCall && toolCall.name !== 'update_focus' && toolCall.name !== 'update_steps' && toolFmt) {
          state.turnToolsByIdx.set(idx, {
            idx,
            kind: toolFmt.kind,
            label: toolFmt.label,
            status: isRun ? 'running' : 'done',
          });
        }
        if (isRun) {
          state.turnRunningByIdx.set(idx, {
            stepType: 132,
            phase: 'tool',
            tool: toolFmt ? { kind: toolFmt.kind, label: toolFmt.label } : { kind: 'tool', label: 'Running tool' },
          });
        } else {
          state.turnRunningByIdx.delete(idx);
        }
      } else if (isRun) {
        state.turnRunningByIdx.set(idx, { stepType: s.step_type, phase: 'thinking', tool: null });
      } else {
        state.turnRunningByIdx.delete(idx);
      }
    }

    state.seenStepIndices.add(idx);
  };

  const ingestGenRow = (state, row, fallbackMs) => {
    const item = parseGenMetadataRow(row.idx, row.data);
    if (!item) return;
    let atMs = 0;
    for (const si of item.stepIndices) {
      const ms = state.stepTimeByIdx.get(si);
      if (ms && ms > atMs) atMs = ms;
    }
    item.atMs = atMs || state.lastStepMs || fallbackMs;
    if (item.idx > state.maxGenIdx) state.maxGenIdx = item.idx;
    if (!state.firstWithContext && item.contextTokens > 0) state.firstWithContext = item;
    if (item.contextTokens > 0) state.lastWithContext = item;
    if (item.speed !== null) {
      state.lastWithSpeed = item;
      if (item.totalOut >= 80 && (item.streaming || 0) >= 1.0) state.lastSubstantialSpeed = item;
    }
    const existingPos = state.requestPosByIdx.get(item.idx);
    if (existingPos !== undefined) {
      state.requestsSorted[existingPos] = item;
    } else {
      state.requestPosByIdx.set(item.idx, state.requestsSorted.length);
      state.requestsSorted.push(item);
      if (state.requestsSorted.length > 1 && item.idx < state.requestsSorted[state.requestsSorted.length - 2].idx) {
        state.requestsSorted.sort((a, b) => a.idx - b.idx);
        state.requestPosByIdx.clear();
        for (let i = 0; i < state.requestsSorted.length; i++) state.requestPosByIdx.set(state.requestsSorted[i].idx, i);
      }
    }
  };

  const buildActivityFromState = (state, fallbackMs) => {
    if (state.lastUserStepIdx < 0) {
      return {
        running: false,
        phase: 'idle',
        startedAtMs: 0,
        lastActivityMs: fallbackMs,
        thoughtText: '',
        thoughtCount: 0,
        activeTool: null,
        recentSteps: [],
        turnStepCount: 0,
      };
    }

    let running = false;
    let phase = 'idle';
    let activeTool = null;
    if (state.turnRunningByIdx.size > 0) {
      // Pick highest-idx active running step
      let bestIdx = -1;
      let best = null;
      for (const [k, v] of state.turnRunningByIdx) {
        if (k > bestIdx) { bestIdx = k; best = v; }
      }
      if (best) {
        running = true;
        phase = best.phase;
        activeTool = best.tool;
      }
    } else if (state.turnStepCount === 0 && state.lastUserStepMs > 0 && Date.now() - state.lastUserStepMs < 25_000) {
      running = true;
      phase = 'connecting';
    }

    const recentSteps = state.turnToolsByIdx.size > 0
      ? [...state.turnToolsByIdx.values()].sort((a, b) => a.idx - b.idx).slice(-4)
      : [];

    return {
      running,
      phase,
      startedAtMs: state.turnStartMs || state.lastStepMs || fallbackMs,
      lastActivityMs: Math.max(state.latestActMs || 0, fallbackMs),
      thoughtText: state.latestThought ? state.latestThought.replace(/\r\n/g, '\n').trim().slice(0, 800) : '',
      thoughtCount: state.thoughtCount,
      activeTool,
      recentSteps,
      turnStepCount: state.turnStepCount,
    };
  };

  const updateTodayEntryForDb = (dbPath, requests) => {
    const todayKey = dateKeyLocal(Date.now());
    let costUsd = 0;
    let tokens = 0;
    let reqCount = 0;
    for (let i = requests.length - 1; i >= 0; i--) {
      const req = requests[i];
      if (dateKeyLocal(req.atMs) !== todayKey) continue;
      const tot = req.uncachedIn + req.cachedIn + req.totalOut;
      if (tot <= 0) continue;
      tokens += tot;
      costUsd += estimateRequestCostUsd(req).totalUsd;
      reqCount++;
    }
    const prev = todayByDb.get(dbPath);
    if (!prev || prev.dayKey !== todayKey || prev.tokens !== tokens || prev.requests !== reqCount || prev.costUsd !== costUsd) {
      todayByDb.set(dbPath, { dayKey: todayKey, costUsd, tokens, requests: reqCount });
      todayLocalVer++;
    }
  };

  const buildSnapshotFromState = (dbPath, state, fallbackMs) => {
    const parsed = state.requestsSorted;
    const completedCompacts = state.completedCompactsSorted;
    const lastWithContext = state.lastWithContext || parsed[parsed.length - 1] || null;
    const firstWithContext = state.firstWithContext;
    const pickedSpeed = state.lastSubstantialSpeed || state.lastWithSpeed;

    const maxContext = lastWithContext?.maxContextTokens || 200_000;
    const rawUsedContext = lastWithContext ? (lastWithContext.contextTokens + lastWithContext.replyTokens) : 0;
    const lastGenMaxStep = lastWithContext?.stepIndices?.length ? Math.max(...lastWithContext.stepIndices) : -1;
    const latestCompact = completedCompacts.length ? completedCompacts[completedCompacts.length - 1] : null;

    let compacted = false;
    let usedContext = rawUsedContext;
    if (latestCompact && latestCompact.idx > lastGenMaxStep) {
      let learnedBaseTokens = 0;
      for (let ci = completedCompacts.length - 2; ci >= 0; ci--) {
        const prevCp = completedCompacts[ci];
        const afterGen = parsed.find(g => g.contextTokens > 0 && g.stepIndices.length && Math.min(...g.stepIndices) > prevCp.idx);
        if (afterGen) {
          const base = afterGen.contextTokens - prevCp.summaryTokens - prevCp.extraTokens;
          if (base >= 4_000 && base <= maxContext * 0.35) {
            learnedBaseTokens = base;
            break;
          }
        }
      }
      compacted = true;
      usedContext = estimatePostCompactContext({
        firstGenCtx: firstWithContext?.contextTokens || 0,
        learnedBaseTokens,
        maxContext,
        prevUsedContext: rawUsedContext,
        summaryTokens: latestCompact.summaryTokens,
        extraTokens: latestCompact.extraTokens,
      });
    }

    return {
      conversationId: basename(dbPath, '.db'),
      requestCount: parsed.length,
      totalSteps: state.seenStepIndices.size,
      userTurns: state.userStepIndices.size,
      lastUpdatedMs: state.lastStepMs,
      modelName: lastWithContext?.modelDisplayName || '',
      usedContext,
      maxContext,
      contextPct: maxContext > 0 ? Math.min(100, Math.round((usedContext / maxContext) * 1000) / 10) : 0,
      compacted,
      completedCompactCount: completedCompacts.length,
      hasPendingCompact: state.pendingCompactIndices.size > 0,
      speedTokPerSec: pickedSpeed?.speed ?? null,
      activity: buildActivityFromState(state, fallbackMs),
      requests: parsed,
      toolEvents: state.toolEventsSorted,
    };
  };

  const inspectDbFile = (dbPath, { keepWarm = false } = {}) => {
    if (!DatabaseSync || closed) return null;
    const st = statSync(dbPath, { throwIfNoEntry: false });
    if (!st) return null;
    const walSt = statSync(dbPath + '-wal', { throwIfNoEntry: false });
    const sig = `${st.mtimeMs}:${st.size}:${walSt?.mtimeMs || 0}:${walSt?.size || 0}`;
    const hit = dbCache.get(dbPath);
    if (hit && hit.sig === sig) {
      // Re-evaluate time-bounded 'connecting' phase so terminated empty turns never stay cached as running
      if (hit.snapshot?.activity?.phase === 'connecting' && Date.now() - (hit.state?.lastUserStepMs || 0) >= 25_000) {
        const fallbackMs = Math.max(st.mtimeMs || 0, walSt?.mtimeMs || 0);
        hit.snapshot = { ...hit.snapshot, activity: buildActivityFromState(hit.state, fallbackMs) };
      }
      return hit.snapshot;
    }

    lastInspectedFile = basename(dbPath);
    let transientDb = null;
    let stmts;
    try {
      if (keepWarm) {
        stmts = acquireHotDb(dbPath).stmts;
      } else {
        transientDb = new DatabaseSync(dbPath, { readOnly: true });
        stmts = prepareStatements(transientDb);
      }

      const fallbackMs = Math.max(st.mtimeMs || 0, walSt?.mtimeMs || 0);
      let state = hit?.state || null;
      let needFullScan = !state;
      let prefetchedDeltaSteps = null;
      if (state) {
        try {
          // Fast path: fetch delta steps directly. Only check MAX(idx) for DB shrink when delta is empty!
          prefetchedDeltaSteps = stmts.deltaSteps.all(state.maxStepIdx);
          if (prefetchedDeltaSteps.length === 0) {
            const row = stmts.maxIdx.get();
            const dbMax = row?.maxIdx == null ? -1 : Number(row.maxIdx);
            if (dbMax < state.maxStepIdx) needFullScan = true;
          }
        } catch {
          needFullScan = true;
        }
      }

      let genChanged = false;
      if (needFullScan) {
        state = {
          maxStepIdx: -1,
          maxGenIdx: -1,
          lastStepMs: fallbackMs,
          lastUserStepIdx: -1,
          lastUserStepMs: 0,
          turnStartMs: 0,
          latestActMs: fallbackMs,
          turnStepCount: 0,
          turnStepIndices: new Set(),
          turnToolsByIdx: new Map(),
          turnRunningByIdx: new Map(),
          seenThoughtIndices: new Set(),
          latestThought: '',
          thoughtCount: 0,
          openStepIndices: new Set(),
          seenStepIndices: new Set(),
          userStepIndices: new Set(),
          stepTimeByIdx: new Map(),
          toolEventsSorted: [],
          toolEventPosByIdx: new Map(),
          completedCompactsByIdx: new Map(),
          completedCompactsSorted: [],
          pendingCompactIndices: new Set(),
          requestsSorted: [],
          requestPosByIdx: new Map(),
          firstWithContext: null,
          lastWithContext: null,
          lastWithSpeed: null,
          lastSubstantialSpeed: null,
        };
        try {
          const uRow = stmts.lastUserIdx.get();
          const lastU = uRow?.uIdx == null ? -1 : Number(uRow.uIdx);
          for (const s of stmts.allSteps.all(lastU)) processStepRow(state, s, fallbackMs);
        } catch {}
        try {
          for (const row of stmts.allGen.all()) {
            ingestGenRow(state, row, fallbackMs);
            genChanged = true;
          }
        } catch {}
      } else {
        // Re-check all open steps (up to 64) so long-horizon parallel batches never orphan steps beyond 8
        const openArr = [...state.openStepIndices].slice(-64);
        try {
          const delta = prefetchedDeltaSteps || stmts.deltaSteps.all(state.maxStepIdx);
          for (const s of delta) processStepRow(state, s, fallbackMs);
          for (let i = 0; i < openArr.length; i++) {
            const oi = openArr[i];
            const s = stmts.stepByIdx.get(oi);
            if (s) {
              processStepRow(state, s, fallbackMs);
            } else {
              state.openStepIndices.delete(oi);
              state.turnRunningByIdx.delete(oi);
            }
          }
        } catch {}
        try {
          for (const row of stmts.deltaGen.all(state.maxGenIdx)) {
            ingestGenRow(state, row, fallbackMs);
            genChanged = true;
          }
        } catch {}
      }

      if (genChanged || !todayByDb.has(dbPath)) {
        updateTodayEntryForDb(dbPath, state.requestsSorted);
      }

      const snapshot = buildSnapshotFromState(dbPath, state, fallbackMs);
      dbCache.set(dbPath, { sig, state, snapshot });
      fsDirtyVersion++;
      return snapshot;
    } catch {
      if (keepWarm) closeHotHandle(dbPath);
      return null;
    } finally {
      try { transientDb?.close(); } catch {}
    }
  };

  const getConversationMetrics = conversationId => {
    const dbPath = resolveDb(conversationId, true);
    if (!dbPath) {
      return {
        conversationId: conversationId || '',
        requestCount: 0,
        modelName: '',
        usedContext: 0,
        maxContext: 200_000,
        contextPct: 0,
        compacted: false,
        completedCompactCount: 0,
        hasPendingCompact: false,
        speedTokPerSec: null,
        activity: { running: false, phase: 'idle', startedAtMs: 0, lastActivityMs: 0, thoughtText: '', thoughtCount: 0, activeTool: null, recentSteps: [], turnStepCount: 0 },
      };
    }
    const snap = inspectDbFile(dbPath, { keepWarm: true });
    if (!snap) return null;
    return {
      conversationId: snap.conversationId,
      requestCount: snap.requestCount,
      modelName: snap.modelName,
      usedContext: snap.usedContext,
      maxContext: snap.maxContext,
      contextPct: snap.contextPct,
      compacted: snap.compacted,
      completedCompactCount: snap.completedCompactCount,
      hasPendingCompact: snap.hasPendingCompact,
      speedTokPerSec: snap.speedTokPerSec,
      activity: snap.activity,
    };
  };

  /**
   * O(1) memoized today spend summary:
   * Bootstraps today's active DBs once per day; active conversation updates maintain todayByDb incrementally.
   */
  const getTodaySummary = ({ force = false } = {}) => {
    const now = Date.now();
    const todayKey = dateKeyLocal(now);

    const externalChanged = todayExtDirtyVer !== externalFsDirtyVersion && (now - todayLastFullScanAt >= 2500);
    if (force || todayBootstrappedDay !== todayKey || externalChanged) {
      if (todayBootstrappedDay !== todayKey) {
        todayByDb.clear();
        todayBootstrappedDay = todayKey;
      }
      const todayStart = startOfTodayLocalMs(now);
      for (const dir of conversationDirs) {
        let entries;
        try { entries = readdirSync(dir); } catch { continue; }
        for (const file of entries) {
          if (!file.endsWith('.db')) continue;
          const p = join(dir, file);
          const st = statSync(p, { throwIfNoEntry: false });
          if (!st?.isFile()) continue;
          const walSt = statSync(p + '-wal', { throwIfNoEntry: false });
          if (Math.max(st.mtimeMs || 0, walSt?.mtimeMs || 0) < todayStart) continue;
          inspectDbFile(p, { keepWarm: false });
        }
      }
      todayExtDirtyVer = externalFsDirtyVersion;
      todayLastFullScanAt = now;
    }

    if (!force && todayMemo.dayKey === todayKey && todayMemo.ver === todayLocalVer) {
      return todayMemo.data;
    }

    let costUsd = 0;
    let tokens = 0;
    let requests = 0;
    for (const entry of todayByDb.values()) {
      if (entry.dayKey !== todayKey) continue;
      costUsd += entry.costUsd;
      tokens += entry.tokens;
      requests += entry.requests;
    }
    const data = { costUsd: roundUsd(costUsd), tokens, requests };
    todayMemo = { ver: todayLocalVer, dayKey: todayKey, data };
    return data;
  };

  const makeEmptyBucket = () => ({
    tokens: 0, requests: 0, cached: 0, uncached: 0, output: 0, think: 0, reply: 0,
    costUsd: 0, savedUsd: 0, inputUsd: 0, cachedUsd: 0, outputUsd: 0,
    toolCalls: 0, turns: 0,
    waitSec: 0, thinkSec: 0, replySec: 0, toolSec: 0,
    _speedOutSum: 0, _speedStreamSum: 0, _speedCount: 0,
    _ttftSum: 0, _ttftCount: 0, _ttftValues: [],
    _sessions: new Set(),
    _byModel: new Map(),
    _byTool: new Map(),
    _byCmd: new Map(),
    _bySkill: new Map(),
  });

  const finalizeBucket = b => {
    const avgSpeed = b._speedStreamSum > 0 ? Math.round((b._speedOutSum / b._speedStreamSum) * 10) / 10 : null;
    const avgTtft = b._ttftCount > 0 ? Math.round((b._ttftSum / b._ttftCount) * 10) / 10 : null;
    let p95Ttft = null;
    if (b._ttftValues.length > 0) {
      const sorted = [...b._ttftValues].sort((a, c) => a - c);
      p95Ttft = Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] * 10) / 10;
    }
    const totalSec = b.waitSec + b.thinkSec + b.replySec + b.toolSec;
    return {
      tokens: b.tokens,
      requests: b.requests,
      cached: b.cached,
      uncached: b.uncached,
      output: b.output,
      think: b.think,
      reply: b.reply,
      costUsd: roundUsd(b.costUsd),
      savedUsd: roundUsd(b.savedUsd),
      inputUsd: roundUsd(b.inputUsd),
      cachedUsd: roundUsd(b.cachedUsd),
      outputUsd: roundUsd(b.outputUsd),
      avgSpeed,
      speedSamples: b._speedCount,
      avgTtft,
      p95Ttft,
      toolCalls: b.toolCalls,
      turns: b.turns,
      sessions: b._sessions.size,
      timings: {
        waitSec: roundSec(b.waitSec),
        thinkSec: roundSec(b.thinkSec),
        replySec: roundSec(b.replySec),
        toolSec: roundSec(b.toolSec),
        totalSec: roundSec(totalSec),
      },
      byModel: [...b._byModel.values()]
        .map(({ _speedOutSum, _speedStreamSum, _speedCount, _ttftSum, _ttftCount, ...m }) => ({
          ...m,
          costUsd: roundUsd(m.costUsd),
          savedUsd: roundUsd(m.savedUsd),
          avgSpeed: _speedStreamSum > 0 ? Math.round((_speedOutSum / _speedStreamSum) * 10) / 10 : null,
          speedSamples: _speedCount || 0,
          avgTtft: _ttftCount > 0 ? Math.round((_ttftSum / _ttftCount) * 10) / 10 : null,
        }))
        .sort((a, b2) => b2.costUsd - a.costUsd)
        .slice(0, 8),
      topTools: [...b._byTool.values()]
        .map(t => ({ ...t, durationSec: roundSec(t.durationSec) }))
        .sort((a, b2) => b2.count - a.count)
        .slice(0, 10),
      topCommands: [...b._byCmd.values()].sort((a, b2) => b2.count - a.count).slice(0, 10),
      topSkills: [...b._bySkill.values()].sort((a, b2) => b2.count - a.count).slice(0, 10),
    };
  };

  const getUsageDashboard = ({ force = false } = {}) => {
    const now = Date.now();
    const todayKey = dateKeyLocal(now);

    if (!force && dashboardMemo.data && dashboardMemo.dayKey === todayKey && dashboardMemo.dirtyVer === fsDirtyVersion && now - dashboardMemo.at < 15_000) {
      return dashboardMemo.data;
    }

    const allDbFiles = [];
    for (const dir of conversationDirs) {
      let entries;
      try { entries = readdirSync(dir); } catch { continue; }
      const appName = detectAppNameFromDir(dir);
      for (const file of entries) {
        if (!file.endsWith('.db')) continue;
        allDbFiles.push({ path: join(dir, file), appName });
      }
    }

    const day7Cutoff = now - 7 * 86400_000;
    const day30Cutoff = now - 30 * 86400_000;
    const rawTotals = {
      today: makeEmptyBucket(),
      week: makeEmptyBucket(),
      month: makeEmptyBucket(),
      all: makeEmptyBucket(),
    };
    const byDay140 = new Map();
    const byWorkspace = new Map();
    const allConversations = [];
    const allRequestLogs = [];
    const metaMap = readConversationMeta(force);

    for (let i = 139; i >= 0; i--) {
      const ts = now - i * 86400_000;
      const d = new Date(ts);
      const dk = dateKeyLocal(ts);
      byDay140.set(dk, {
        date: dk,
        dow: (d.getDay() + 6) % 7,
        tokens: 0, cached: 0, uncached: 0, output: 0,
        requests: 0, costUsd: 0, savedUsd: 0,
        _sessions: new Set(),
      });
    }

    const addRequestToBucket = (bucket, req, cost, convId) => {
      const total = req.uncachedIn + req.cachedIn + req.totalOut;
      bucket.tokens += total;
      bucket.cached += req.cachedIn;
      bucket.uncached += req.uncachedIn;
      bucket.output += req.totalOut;
      bucket.think += req.thinkTokens;
      bucket.reply += req.replyTokens;
      bucket.requests += 1;
      bucket.costUsd += cost.totalUsd;
      bucket.savedUsd += cost.savedUsd;
      bucket.inputUsd += cost.inputUsd;
      bucket.cachedUsd += cost.cachedUsd;
      bucket.outputUsd += cost.outputUsd;
      bucket._sessions.add(convId);

      if (typeof req.ttft === 'number' && req.ttft > 0) {
        bucket.waitSec += req.ttft;
        bucket._ttftSum += req.ttft;
        bucket._ttftCount += 1;
        bucket._ttftValues.push(req.ttft);
      }
      if (typeof req.streaming === 'number' && req.streaming > 0) {
        const outSum = req.thinkTokens + req.replyTokens;
        const thinkShare = outSum > 0 ? req.thinkTokens / outSum : 0;
        bucket.thinkSec += req.streaming * thinkShare;
        bucket.replySec += req.streaming * (1 - thinkShare);
      }

      const validDecode = typeof req.speed === 'number'
        && req.speed > 0
        && typeof req.streaming === 'number'
        && req.streaming >= MIN_DECODE_SPEED_STREAM_SEC
        && req.totalOut >= MIN_DECODE_SPEED_TOKENS;
      if (validDecode) {
        bucket._speedOutSum += req.totalOut;
        bucket._speedStreamSum += req.streaming;
        bucket._speedCount += 1;
      }

      const fam = normalizeModelFamily(req.modelDisplayName);
      const m = bucket._byModel.get(fam) || {
        model: fam,
        tokens: 0, cached: 0, uncached: 0, output: 0, requests: 0,
        costUsd: 0, savedUsd: 0,
        inPerM: cost.pricing.inPerM, cachedPerM: cost.pricing.cachedPerM, outPerM: cost.pricing.outPerM,
        _speedOutSum: 0, _speedStreamSum: 0, _speedCount: 0,
        _ttftSum: 0, _ttftCount: 0,
      };
      m.tokens += total;
      m.cached += req.cachedIn;
      m.uncached += req.uncachedIn;
      m.output += req.totalOut;
      m.requests += 1;
      m.costUsd += cost.totalUsd;
      m.savedUsd += cost.savedUsd;
      if (validDecode) {
        m._speedOutSum += req.totalOut;
        m._speedStreamSum += req.streaming;
        m._speedCount += 1;
      }
      if (typeof req.ttft === 'number' && req.ttft > 0) {
        m._ttftSum += req.ttft;
        m._ttftCount += 1;
      }
      bucket._byModel.set(fam, m);
    };

    const addToolToBucket = (bucket, ev) => {
      bucket.toolCalls += 1;
      bucket.toolSec += ev.durationSec || 0;
      const t = bucket._byTool.get(ev.name) || { name: ev.name, count: 0, durationSec: 0 };
      t.count += 1;
      t.durationSec += ev.durationSec || 0;
      bucket._byTool.set(ev.name, t);
      if (ev.command) {
        const c = bucket._byCmd.get(ev.command) || { name: ev.command, count: 0 };
        c.count += 1;
        bucket._byCmd.set(ev.command, c);
      }
      if (ev.skillName) {
        const sk = bucket._bySkill.get(ev.skillName) || { name: ev.skillName, count: 0, lastUsedMs: 0 };
        sk.count += 1;
        if (ev.atMs > sk.lastUsedMs) sk.lastUsedMs = ev.atMs;
        bucket._bySkill.set(ev.skillName, sk);
      }
    };

    let scannedConversations = 0;
    for (const { path: dbPath, appName } of allDbFiles) {
      const snap = inspectDbFile(dbPath, { keepWarm: false });
      if (!snap) continue;
      scannedConversations++;
      const meta = metaMap.get(snap.conversationId);
      const title = meta?.title || snap.conversationId.slice(0, 8);
      const workspace = meta?.workspace || 'Global';

      let convTokens = 0;
      let convUncached = 0;
      let convCached = 0;
      let convOutput = 0;
      let convCost = 0;
      let convSaved = 0;
      let convReqs = 0;
      let convActiveSec = 0;

      for (const req of snap.requests) {
        const total = req.uncachedIn + req.cachedIn + req.totalOut;
        if (total <= 0) continue;
        const cost = estimateRequestCostUsd(req);
        convTokens += total;
        convUncached += req.uncachedIn || 0;
        convCached += req.cachedIn || 0;
        convOutput += req.totalOut || 0;
        convCost += cost.totalUsd;
        convSaved += cost.savedUsd;
        convReqs += 1;
        convActiveSec += (req.ttft || 0) + (req.streaming || 0);

        addRequestToBucket(rawTotals.all, req, cost, snap.conversationId);
        const dk = dateKeyLocal(req.atMs);
        if (dk === todayKey) addRequestToBucket(rawTotals.today, req, cost, snap.conversationId);
        if (req.atMs >= day7Cutoff) addRequestToBucket(rawTotals.week, req, cost, snap.conversationId);
        if (req.atMs >= day30Cutoff) addRequestToBucket(rawTotals.month, req, cost, snap.conversationId);

        allRequestLogs.push({
          idx: req.idx,
          atMs: req.atMs,
          dateKey: dk,
          app: appName,
          provider: detectModelProvider(req.modelDisplayName, req.rawModelId),
          model: req.modelDisplayName || normalizeModelFamily(req.rawModelId) || 'Unknown',
          modelFamily: normalizeModelFamily(req.modelDisplayName || req.rawModelId),
          convId: snap.conversationId,
          convTitle: title.slice(0, 48),
          workspace,
          costUsd: roundUsd(cost.totalUsd),
          savedUsd: roundUsd(cost.savedUsd),
          uncachedIn: req.uncachedIn || 0,
          cachedIn: req.cachedIn || 0,
          totalOut: req.totalOut || 0,
          thinkTokens: req.thinkTokens || 0,
          replyTokens: req.replyTokens || 0,
          ttft: typeof req.ttft === 'number' ? Math.round(req.ttft * 10) / 10 : null,
          streaming: typeof req.streaming === 'number' ? Math.round(req.streaming * 10) / 10 : null,
          speed: typeof req.speed === 'number' ? req.speed : null,
          e2eSpeed: typeof req.e2eSpeed === 'number' ? req.e2eSpeed : null,
        });

        const dayEntry = byDay140.get(dk);
        if (dayEntry) {
          dayEntry.tokens += total;
          dayEntry.cached += req.cachedIn;
          dayEntry.uncached += req.uncachedIn;
          dayEntry.output += req.totalOut;
          dayEntry.requests += 1;
          dayEntry.costUsd += cost.totalUsd;
          dayEntry.savedUsd += cost.savedUsd;
          dayEntry._sessions.add(snap.conversationId);
        }
      }

      for (const ev of snap.toolEvents || []) {
        convActiveSec += ev.durationSec || 0;
        addToolToBucket(rawTotals.all, ev);
        const dk = dateKeyLocal(ev.atMs);
        if (dk === todayKey) addToolToBucket(rawTotals.today, ev);
        if (ev.atMs >= day7Cutoff) addToolToBucket(rawTotals.week, ev);
        if (ev.atMs >= day30Cutoff) addToolToBucket(rawTotals.month, ev);
      }

      if (snap.userTurns > 0) {
        rawTotals.all.turns += snap.userTurns;
        if (dateKeyLocal(snap.lastUpdatedMs) === todayKey) rawTotals.today.turns += snap.userTurns;
        if (snap.lastUpdatedMs >= day7Cutoff) rawTotals.week.turns += snap.userTurns;
        if (snap.lastUpdatedMs >= day30Cutoff) rawTotals.month.turns += snap.userTurns;
      }

      if (convTokens > 0 || (snap.toolEvents?.length || 0) > 0) {
        const ws = byWorkspace.get(workspace) || { name: workspace, sessions: 0, tokens: 0, costUsd: 0, toolCalls: 0 };
        ws.sessions += 1;
        ws.tokens += convTokens;
        ws.costUsd += convCost;
        ws.toolCalls += snap.toolEvents?.length || 0;
        byWorkspace.set(workspace, ws);

        const promptIn = convUncached + convCached;
        allConversations.push({
          id: snap.conversationId,
          title,
          workspace,
          model: normalizeModelFamily(snap.modelName),
          tokens: convTokens,
          uncachedIn: convUncached,
          cachedIn: convCached,
          output: convOutput,
          cacheHitPct: promptIn > 0 ? Math.round((convCached / promptIn) * 100) : 0,
          costUsd: roundUsd(convCost),
          savedUsd: roundUsd(convSaved),
          requests: convReqs,
          turns: snap.userTurns || 0,
          steps: snap.totalSteps || meta?.stepCount || 0,
          toolCalls: snap.toolEvents?.length || 0,
          activeSec: roundSec(convActiveSec),
          usedContext: snap.usedContext || 0,
          maxContext: snap.maxContext || 200_000,
          contextPct: snap.contextPct || 0,
          lastUpdatedMs: snap.lastUpdatedMs,
        });
      }
    }

    const totals = {
      today: finalizeBucket(rawTotals.today),
      week: finalizeBucket(rawTotals.week),
      month: finalizeBucket(rawTotals.month),
      all: finalizeBucket(rawTotals.all),
    };
    const heatmap = [...byDay140.values()].map(({ _sessions, ...d }) => ({
      ...d,
      sessions: _sessions.size,
      costUsd: roundUsd(d.costUsd),
      savedUsd: roundUsd(d.savedUsd),
    }));
    const sortedConvs = allConversations.sort((a, b) => b.costUsd - a.costUsd);
    const recentRequests = allRequestLogs
      .sort((a, b) => (b.atMs - a.atMs) || (b.idx - a.idx))
      .slice(0, 300);

    const data = {
      scannedConversations,
      updatedAt: now,
      totals,
      daily14: heatmap.slice(-14),
      heatmap,
      byModel: totals.all.byModel,
      byWorkspace: [...byWorkspace.values()]
        .map(w => ({ ...w, costUsd: roundUsd(w.costUsd) }))
        .sort((a, b) => b.costUsd - a.costUsd)
        .slice(0, 12),
      conversations: sortedConvs,
      recentRequests,
    };
    dashboardMemo = { dirtyVer: fsDirtyVersion, dayKey: todayKey, at: now, data };
    todayBootstrappedDay = todayKey;
    todayExtDirtyVer = externalFsDirtyVersion;
    todayLastFullScanAt = now;
    todayMemo = {
      ver: todayLocalVer,
      dayKey: todayKey,
      data: { costUsd: totals.today.costUsd, tokens: totals.today.tokens, requests: totals.today.requests },
    };
    return data;
  };

  const discoverDaemonEndpoints = () => {
    const out = [];
    const envAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
    const envCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
    if (envAddr && envCsrf) {
      out.push({ url: `http://${envAddr}`, csrf: envCsrf });
    }
    for (const d of daemonDirs) {
      let files;
      try { files = readdirSync(d); } catch { continue; }
      const hubs = files
        .filter(f => f.startsWith('hub_') && f.endsWith('.json'))
        .map(f => ({ p: join(d, f), mtimeMs: statSync(join(d, f), { throwIfNoEntry: false })?.mtimeMs || 0 }))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const { p } of hubs) {
        try {
          const hub = JSON.parse(readFileSync(p, 'utf8'));
          const token = hub?.csrfToken;
          if (!token) continue;
          if (hub.httpPort) out.push({ url: `http://127.0.0.1:${hub.httpPort}`, csrf: token });
          if (hub.httpsPort) out.push({ url: `https://127.0.0.1:${hub.httpsPort}`, csrf: token });
        } catch {}
      }
    }
    return out;
  };

  const fetchQuota = async ({ force = false } = {}) => {
    const now = nowImpl();
    const activityVer = todayLocalVer + fsDirtyVersion;
    const hasCache = quotaCache.groups.length > 0;
    const decision = decideQuotaRefresh({
      force,
      now,
      fetchedAt: quotaCache.fetchedAt,
      lastForceAt: quotaCache.lastForceAt,
      hasCache,
      activityChanged: activityVer !== quotaCache.lastForceActivityVer,
      resetDue: hasDueQuotaReset(quotaCache.groups, now),
    });
    if (!decision.shouldFetch) return quotaCache.groups;

    const candidates = discoverDaemonEndpoints();
    const payloads = decision.forceRefresh ? ['{"forceRefresh":true}', '{}'] : ['{}'];
    for (const c of candidates) {
      for (const body of payloads) {
        try {
          const res = await fetchImpl(`${c.url}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': c.csrf },
            body,
            signal: AbortSignal.timeout(3500),
          });
          if (!res.ok) continue;
          const data = await res.json();
          const groups = parseQuotaGroups(data);
          if (groups.length) {
            const didForce = body.includes('forceRefresh');
            quotaCache = {
              groups,
              fetchedAt: now,
              lastForceAt: didForce ? now : quotaCache.lastForceAt,
              lastForceActivityVer: didForce ? activityVer : quotaCache.lastForceActivityVer,
            };
            return groups;
          }
        } catch {}
      }
    }
    return quotaCache.groups;
  };

  return {
    inspectDbFile,
    getConversationMetrics,
    getTodaySummary,
    getUsageDashboard,
    fetchQuota,
    close,
    _cacheSize: () => dbCache.size,
  };
}
