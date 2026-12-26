import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ensureLoopbackNoProxy } from '../sidecars/cockpit_hub/loopback_fetch.mjs';
import { evaluateUsageBudget, readUsageLimits } from '../sidecars/cockpit_hub/usage_limits.mjs';

const SERVER_INFO = {
  name: 'agy-cockpit',
  version: '1.0.0',
};

export const USAGE_LIMITS_TOOLS = [
  {
    name: 'get_usage_limits',
    description:
      'Read live Google Antigravity usage limits directly from the local daemon: 5-hour and weekly quota percentages (remainingPct and usedPct), reset countdowns for Gemini and Claude/GPT pools, active conversation context %, and today token/USD totals.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: {
          type: 'string',
          description: 'Optional conversation ID to include context % for. Defaults to the active conversation.',
        },
        include_today: {
          type: 'boolean',
          description: 'Include today token/USD totals (default true).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'check_usage_budget',
    description:
      'Check live Antigravity quota limits against a user-defined stop threshold (for example "stop at 50% of 5-hour limit" or "pause when weekly limit drops below 20% remaining"). Returns shouldStop (boolean), exact used/remaining %, remaining headroom marginPct, and reset countdown.',
    inputSchema: {
      type: 'object',
      properties: {
        window: {
          type: 'string',
          enum: ['5h', 'weekly', 'both'],
          description: 'Quota window to check: "5h" (default), "weekly", or "both".',
        },
        pool: {
          type: 'string',
          enum: ['auto', 'gemini', 'claude', 'gpt', '3p', 'any'],
          description: 'Model quota pool: "auto" infers from the active conversation model (default), or choose "gemini", "claude", "gpt", "3p", or "any".',
        },
        max_used_pct: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description: 'Stop once used percentage reaches or exceeds this value (e.g., 50 for "stop after using 50% of 5-hour limit").',
        },
        min_remaining_pct: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description: 'Stop once remaining percentage drops to or below this value (e.g., 50 for "keep at least 50% remaining", or 20 for "stop at 20% left").',
        },
        conversation_id: {
          type: 'string',
          description: 'Optional conversation ID for auto pool inference and context %.',
        },
      },
      additionalProperties: false,
    },
  },
];

export async function handleMcpJsonRpc(msg, { readLimitsImpl = readUsageLimits } = {}) {
  const hasId = msg && msg.id !== undefined && msg.id !== null;
  const okRes = result => (hasId ? { jsonrpc: '2.0', id: msg.id, result } : null);
  const errRes = (code, message) => (hasId ? { jsonrpc: '2.0', id: msg.id, error: { code, message } } : null);

  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
    return errRes(-32600, 'Invalid Request');
  }

  const { method, params = {} } = msg;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;
  if (method === 'ping') return okRes({});
  if (method === 'initialize') {
    const protocolVersion = typeof params?.protocolVersion === 'string' && params.protocolVersion
      ? params.protocolVersion
      : '2024-11-05';
    return okRes({
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
  }
  if (method === 'tools/list') {
    return okRes({ tools: USAGE_LIMITS_TOOLS });
  }
  if (method === 'tools/call') {
    const name = String(params?.name || '');
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    try {
      if (name === 'get_usage_limits') {
        const snapshot = await readLimitsImpl({
          conversationId: typeof args.conversation_id === 'string' ? args.conversation_id : '',
          includeToday: args.include_today !== false,
        });
        return okRes({
          content: [{ type: 'text', text: JSON.stringify(snapshot, null, 2) }],
          isError: !snapshot.ok,
        });
      }
      if (name === 'check_usage_budget') {
        const snapshot = await readLimitsImpl({
          conversationId: typeof args.conversation_id === 'string' ? args.conversation_id : '',
          includeToday: false,
        });
        const verdict = evaluateUsageBudget(snapshot, {
          pool: args.pool || 'auto',
          window: args.window || '5h',
          maxUsedPct: args.max_used_pct,
          minRemainingPct: args.min_remaining_pct,
        });
        return okRes({
          content: [{ type: 'text', text: JSON.stringify({ ...verdict, pools: snapshot.pools, conversation: snapshot.conversation, fetchedAt: snapshot.fetchedAt }, null, 2) }],
          isError: false,
        });
      }
      return errRes(-32602, `Unknown tool: ${name}`);
    } catch (err) {
      return okRes({
        content: [{ type: 'text', text: `Error reading Antigravity usage limits: ${err?.message || String(err)}` }],
        isError: true,
      });
    }
  }
  return hasId ? errRes(-32601, `Method not found: ${method}`) : null;
}

function startStdioServer() {
  ensureLoopbackNoProxy();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let inFlight = 0;
  let stdinClosed = false;
  const maybeExit = () => { if (stdinClosed && inFlight <= 0) process.exit(0); };
  const writeMsg = obj => {
    if (!obj) return;
    try { process.stdout.write(JSON.stringify(obj) + '\n'); } catch {}
  };
  rl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed = null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeMsg({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    inFlight++;
    void handleMcpJsonRpc(parsed)
      .then(writeMsg)
      .catch(err => {
        if (parsed?.id !== undefined && parsed?.id !== null) {
          writeMsg({ jsonrpc: '2.0', id: parsed.id, error: { code: -32603, message: err?.message || 'Internal error' } });
        }
      })
      .finally(() => {
        inFlight--;
        maybeExit();
      });
  });
  rl.on('close', () => { stdinClosed = true; maybeExit(); });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
}

const isEntry = (() => {
  try {
    return Boolean(process.argv[1]) && fileURLToPath(import.meta.url) === process.argv[1];
  } catch {
    return false;
  }
})();

if (isEntry) {
  startStdioServer();
}
