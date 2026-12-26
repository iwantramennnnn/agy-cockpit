import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  createAutoResumeStore,
  DEFAULT_RESUME_PROMPT,
  isValidConversationId,
  normalizePoolChoice,
  pickPoolWindow,
} from '../sidecars/cockpit_hub/auto_resume.mjs';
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
  {
    name: 'set_auto_resume',
    description:
      'Turn AGY Cockpit Auto-Resume on or off for a specific Antigravity conversation. When enabled, the chat row displays a green right-edge gradient in the sidebar and AGY Cockpit automatically resumes the conversation after the 5-hour or weekly quota resets (even if it hits 0% or Antigravity restarts). Always pass the exact Conversation ID from <user_information>.',
    inputSchema: {
      type: 'object',
      required: ['conversation_id', 'enabled'],
      properties: {
        conversation_id: {
          type: 'string',
          description: 'Required exact Conversation ID of the chat to arm or disarm (from <user_information>).',
        },
        enabled: {
          type: 'boolean',
          description: 'true to turn on Auto-Resume for this chat; false to turn it off.',
        },
        pool: {
          type: 'string',
          enum: ['auto', 'gemini', 'claude', 'gpt', '3p'],
          description: 'Quota pool to watch. Defaults to "auto" (inferred from this conversation model).',
        },
        window: {
          type: 'string',
          enum: ['5h', 'weekly'],
          description: 'Quota reset window to watch: "5h" (default) or "weekly".',
        },
        resume_prompt: {
          type: 'string',
          description: 'Optional custom continuation prompt sent automatically when quota resets.',
        },
        continuous: {
          type: 'boolean',
          description: 'Stay armed across multiple reset cycles until turned off (default true). Set false for one-shot resume.',
        },
        pause_threshold_pct: {
          type: 'number',
          minimum: 0,
          maximum: 95,
          description: 'Remaining quota % at or below which AGY Cockpit considers the chat quota-paused and awaits reset (default 5).',
        },
        await_reset: {
          type: 'boolean',
          description: 'Set true when explicitly pausing right now to wait for the next quota reset even if remaining quota is above pause_threshold_pct.',
        },
        title: {
          type: 'string',
          description: 'Optional short chat label for the AGY Cockpit sidecar panel.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_auto_resume_status',
    description:
      'Inspect AGY Cockpit Auto-Resume status for the current conversation or all armed conversations, including watched pool, armed/waiting state, resume count, and live reset countdown.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: {
          type: 'string',
          description: 'Optional conversation ID to inspect specifically alongside all armed conversations.',
        },
      },
      additionalProperties: false,
    },
  },
];

export async function handleMcpJsonRpc(msg, {
  readLimitsImpl = readUsageLimits,
  autoResumeStore = null,
} = {}) {
  const store = autoResumeStore || createAutoResumeStore();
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
      if (name === 'set_auto_resume') {
        const cid = typeof args.conversation_id === 'string' ? args.conversation_id.trim() : '';
        if (!isValidConversationId(cid)) {
          return okRes({
            content: [{ type: 'text', text: 'conversation_id is required — pass the exact Conversation ID from <user_information>.' }],
            isError: true,
          });
        }
        const enabled = Boolean(args.enabled);
        if (!enabled) {
          const res = store.setArmed(cid, { enabled: false });
          return okRes({
            content: [{
              type: 'text',
              text: JSON.stringify({
                ok: true,
                conversationId: cid,
                enabled: false,
                wasArmed: Boolean(res.existed),
                armedCount: res.armedCount,
                message: 'Auto-Resume turned off for this conversation.',
              }, null, 2),
            }],
            isError: false,
          });
        }
        const snapshot = await readLimitsImpl({ conversationId: cid, includeToday: false }).catch(() => ({ ok: false, pools: [], conversation: null }));
        const modelName = snapshot?.conversation?.modelName || '';
        const resolvedPool = normalizePoolChoice(args.pool || 'auto', modelName);
        const win = args.window === 'weekly' ? 'weekly' : '5h';
        const { target } = pickPoolWindow(snapshot, resolvedPool, win);
        const res = store.setArmed(cid, {
          enabled: true,
          pool: resolvedPool,
          modelName,
          window: win,
          continuous: typeof args.continuous === 'boolean' ? args.continuous : true,
          resumePrompt: typeof args.resume_prompt === 'string' ? args.resume_prompt : '',
          pauseThresholdPct: args.pause_threshold_pct ?? 5,
          awaitReset: Boolean(args.await_reset),
          currentRemainingPct: target ? target.remainingPct : null,
          currentResetTime: target?.resetTime || '',
          title: typeof args.title === 'string' ? args.title : '',
        });
        return okRes({
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: res.ok,
              conversationId: cid,
              enabled: true,
              entry: res.entry,
              armedCount: res.armedCount,
              currentQuota: target || null,
              defaultPromptUsed: !args.resume_prompt ? DEFAULT_RESUME_PROMPT : undefined,
              message: res.entry?.armedState === 'waiting_reset'
                ? `Auto-Resume armed and waiting for ${resolvedPool} ${win} reset${target?.resetInHuman ? ` (${target.resetInHuman})` : ''}.`
                : `Auto-Resume armed for ${resolvedPool} ${win} window. Sidebar green right-edge indicator is now active.`,
            }, null, 2),
          }],
          isError: !res.ok,
        });
      }
      if (name === 'get_auto_resume_status') {
        const cid = typeof args.conversation_id === 'string' ? args.conversation_id.trim() : '';
        const snapshot = await readLimitsImpl({ conversationId: cid, includeToday: false }).catch(() => ({ ok: false, pools: [], conversation: null }));
        const entries = store.listEntries().map(e => {
          const { target } = pickPoolWindow(snapshot, e.pool, e.window);
          return {
            ...e,
            currentRemainingPct: target ? target.remainingPct : null,
            resetInHuman: target?.resetInHuman || '',
          };
        });
        const current = cid ? (entries.find(e => e.conversationId === cid) || null) : null;
        return okRes({
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              conversationId: cid || null,
              isArmed: Boolean(current),
              current,
              armedCount: entries.length,
              armed: entries,
            }, null, 2),
          }],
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
