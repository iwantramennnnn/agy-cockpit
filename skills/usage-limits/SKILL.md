---
name: agy-cockpit-usage-limits
description: Read live Google Antigravity usage limits (5-hour and weekly quota used/remaining %, reset countdowns, conversation context %, and today's spend) and enforce user-defined quota stop rules such as "stop at 50% of 5-hour limit" or "pause if weekly quota drops below 20%". Use whenever the user asks about remaining limits/quota or gives a quota budget constraint for a task.
---

# AGY Cockpit Usage Limits & Budget Guard

Use this skill whenever the user asks to inspect Antigravity usage limits or sets a quota threshold (e.g., "stop using limits at 50% of 5-hour limit", "keep at least 30% of weekly quota remaining", "how much 5-hour quota do I have left?").

## Reading Live Limits

Prefer the `agy-cockpit` MCP server tools (zero shell prompts, reads directly from Antigravity's local daemon):

1. **`get_usage_limits`** — returns live `pools` (`gemini` and `3p` Claude/GPT), each with `fiveHour` and `weekly` (`usedPct`, `remainingPct`, `resetTime`, `resetInMinutes`, `resetInHuman`), plus current `conversation` context % and `today` spend/tokens.
2. **`check_usage_budget`** — evaluates a user stop threshold directly and returns `{ shouldStop, status, reason, checks, triggered }`.
   - `window`: `"5h"` (default), `"weekly"`, or `"both"`
   - `pool`: `"auto"` (infers Gemini vs Claude/GPT from active model), `"gemini"`, `"claude"`, `"gpt"`, `"3p"`, or `"any"`
   - `max_used_pct`: stop when `usedPct >= max_used_pct` (e.g., "stop after using 50% of 5-hour limit" -> `max_used_pct: 50`)
   - `min_remaining_pct`: stop when `remainingPct <= min_remaining_pct` (e.g., "stop when 20% remaining" -> `min_remaining_pct: 20`)

### CLI Fallback (if MCP tools are unavailable in a subagent or shell)

```bash
node ~/.gemini/config/plugins/agy-cockpit/sidecars/cockpit_hub/usage_limits.mjs --window 5h --max-used 50
```

Flags: `--window 5h|weekly|both`, `--pool auto|gemini|claude|gpt|3p|any`, `--max-used <0-100>`, `--min-remaining <0-100>`, `--compact`.

## Enforcing a User Quota Stop Rule

1. **Interpret phrasing accurately:**
   - "stop at 50% of 5-hour limit" / "don't use more than 50%" -> `max_used_pct: 50` (note: at 50% these are identical, since `usedPct >= 50` equals `remainingPct <= 50`).
   - "stop when 20% is left" / "keep 20% remaining" -> `min_remaining_pct: 20`.
   - "stop after using 20% of the limit" -> `max_used_pct: 20`.
2. **Check before starting and between major steps:**
   - Call `check_usage_budget` right before beginning heavy work, and again between major milestones, batches, or subagent waves.
3. **Stop cleanly the moment `shouldStop` is `true`:**
   - Do not launch new subagents, long commands, or additional edit cycles.
   - Leave files in a clean state, summarize completed work and remaining steps clearly, and report the exact `usedPct`, `remainingPct`, and `resetInHuman` from the check result.
   - If the user also wants the task to continue automatically after reset (Auto-Resume), call `set_auto_resume` with the current `conversation_id`, `enabled: true`, `await_reset: true`, and a concrete `resume_prompt` naming the exact next step before ending your turn.
