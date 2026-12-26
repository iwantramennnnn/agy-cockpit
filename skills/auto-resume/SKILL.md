---
name: agy-cockpit-auto-resume
description: Turn on, inspect, or turn off AGY Cockpit Auto-Resume for the current conversation so paused or quota-exhausted tasks automatically continue when the 5-hour or weekly usage limit resets. Use whenever the user says "turn on autoresume", "enable auto-resume", "turn off autoresume", "auto-resume this chat", "continue after usage resets", or asks about auto-resume status.
---

# AGY Cockpit Auto-Resume

Use this skill whenever the user asks to enable, disable, or check Auto-Resume for a conversation (for example: "Turn on autoresume", "Enable auto-resume for this chat", "Keep continuing after quota resets", or "Turn off autoresume").

## Turning Auto-Resume On or Off

Always pass the exact **Conversation ID** from `<user_information>` as `conversation_id` (never omit or guess it).

1. **Turn on Auto-Resume:**
   Call the `agy-cockpit` MCP tool `set_auto_resume`:
   - `conversation_id`: exact Conversation ID from `<user_information>`
   - `enabled`: `true`
   - `pool`: `"auto"` (automatically matches Gemini vs Claude/GPT for this chat)
   - `window`: `"5h"` (default) or `"weekly"` if requested
   - `resume_prompt`: optional tailored continuation instructions if the user is mid-task
   - `await_reset`: leave `false` normally (AGY Cockpit automatically watches for exhaustion `<= 5%` and resumes after reset, even if the chat slams into `0%` or Antigravity restarts). Set `await_reset: true` ONLY when you are intentionally pausing right now above 5% to wait for the next reset window.

2. **Turn off Auto-Resume:**
   Call `set_auto_resume` with `conversation_id` and `enabled: false`.

3. **Check Auto-Resume status:**
   Call `get_auto_resume_status` with `conversation_id`.

### CLI Fallback (if MCP tools are unavailable)

```bash
node ~/.gemini/config/plugins/agy-cockpit/sidecars/cockpit_hub/auto_resume.mjs --conversation-id "$ANTIGRAVITY_CONVERSATION_ID" --enable
node ~/.gemini/config/plugins/agy-cockpit/sidecars/cockpit_hub/auto_resume.mjs --conversation-id "$ANTIGRAVITY_CONVERSATION_ID" --disable
node ~/.gemini/config/plugins/agy-cockpit/sidecars/cockpit_hub/auto_resume.mjs --conversation-id "$ANTIGRAVITY_CONVERSATION_ID" --status
```

## Pairing With Long-Horizon Tasks

- When Auto-Resume is armed, this conversation displays a subtle green right-edge gradient in the sidebar and a green `Auto-Resume` chip in the composer footer.
- Even if a long task hits `0%` remaining quota, AGY Cockpit's background sidecar persists the armed state to disk, detects the live quota refill, verifies the chat is idle, and sends the continuation prompt automatically.
- If the user also asks to stop gracefully at a specific quota buffer (e.g. "pause at 5% remaining and resume after reset"), check `check_usage_budget` between major milestones; once `shouldStop` is true, summarize progress cleanly, call `set_auto_resume` with `enabled: true`, `await_reset: true`, and a crisp `resume_prompt` naming the exact next step, then end your turn.
- If the user simply says "Turn on autoresume", confirm immediately that Auto-Resume is armed for this chat (including watched pool and current remaining quota) and leave it armed.
- When a multi-cycle task that was running under Auto-Resume completely finishes all work, let the user know (or disarm Auto-Resume if they asked for one-shot continuation).
