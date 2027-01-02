<div align="center">
  <img src="assets/logo.svg" width="72" height="72" alt="AGY Cockpit Logo" />
  <h1>AGY Cockpit</h1>
  <p><strong>An ultra-fast, zero-dependency, English-native productivity suite for Google Antigravity Desktop (v2.40.0+)</strong></p>
  <p>
    <img src="https://img.shields.io/badge/Antigravity-2.40.0%2B-3b82f6?style=flat-square" alt="Antigravity 2.40.0+" />
    <img src="https://img.shields.io/badge/Version-1.0.0-10b981?style=flat-square" alt="Version 1.0.0" />
    <img src="https://img.shields.io/badge/Dependencies-Zero-6366f1?style=flat-square" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/Bundle-%3C115KB-0ea5e9?style=flat-square" alt="Bundle under 115KB" />
    <img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" />
  </p>
</div>

---

**AGY Cockpit** brings real-time telemetry, precision model-effort control, subagent-safe auto-compacting, red Action Needed sidebar triage, and an optional macOS No-TUN proxy launcher directly into **Google Antigravity Desktop**. It uses **zero npm dependencies**, mounts strictly inside isolated Shadow DOM roots inheriting Antigravity's native theme tokens, and never modifies `app.asar` or `/Applications/Antigravity.app`.

## Showcase

### Model Effort Bar, Live Thought Heartbeat & Quota Dock
Floating precision effort slider (`Off / Minimal / Low / Medium / High / XHigh / Max`) with GPU-composited rightward parallax flow, **2x Orchestrator** toggle, live thought & tool heartbeat card, and bottom-left context/quota dock.

<p align="center">
  <img src="docs/images/effort-bar-and-dock.png" alt="Model Effort Bar, Live Thought Heartbeat, and Quota Dock" width="100%" />
</p>

### On-Demand Monitor Dashboard
Full-screen cost, token, cache hit-rate, decode speed (`tok/s`), and Avg / P95 TTFT analytics powered by an incremental SQLite delta engine — zero background compute while closed.

<p align="center">
  <img src="docs/images/monitor-dashboard.png" alt="AGY Cockpit Monitor Dashboard" width="100%" />
</p>

### Auto-Resume on Quota Reset
Say `Turn on autoresume` inside any chat (or toggle **Auto-Resume on Reset** from a chat's `...` menu) to arm automatic continuation when your 5-hour or weekly quota resets — even if a long-horizon task hits `0%` or Antigravity restarts. Armed chats show a subtle emerald gradient from the right edge of their sidebar row and an emerald `Auto-Resume` chip in the active chat composer footer.

<p align="center">
  <img src="docs/images/auto-resume.png" alt="Auto-Resume green right-edge sidebar gradient and active chat indicator" width="760" />
</p>

### Action Needed Chat Highlight & Archive-Button Guard
Chats waiting on your approval/input automatically turn crimson in the sidebar, and any chat can be manually flagged via right-click or the `...` menu (`Action Needed`) so it stays red across clicks and restarts until cleared. Optionally hide the hover quick-archive icon to prevent accidental archiving.

<p align="center">
  <img src="docs/images/action-needed-sidebar.png" alt="Action Needed red chat highlight and context menu" width="560" />
</p>

### Sidecar Control Panel
Compact side-panel hub with live context/speed/spend metrics, quota progress bars, No-TUN proxy controls, and per-module switches — automatically synced to Antigravity's Light and Dark themes.

<p align="center">
  <img src="docs/images/sidecar-panel.png" alt="AGY Cockpit Sidecar Control Panel" width="380" />
</p>

### Optional macOS No-TUN Proxy Launcher & Safety Net
Route Antigravity and `language_server` through your macOS System Proxy (`scutil --proxy`) or local HTTP/Mixed port with **TUN completely off**. Generates `~/Applications/Antigravity (No-TUN).app` with a distinct obsidian-cobalt `NO-TUN` badge icon, a subtle `No-TUN` status chip next to `Settings`, and a prominent safety-net banner if you accidentally launch directly without proxy env vars.

<p align="center">
  <img src="docs/images/notun-app-icon.png" alt="Antigravity vs Antigravity (No-TUN) macOS Dock and Spotlight Icons" width="760" />
</p>

<p align="center">
  <img src="docs/images/notun-safety-net.png" alt="In-window No-TUN safety-net alert in Light Mode" width="100%" />
</p>

---

## Features

1. **Monitor Dashboard (`Monitor` in left sidebar with live daily cost badge):**
   - Today / 7D / 30D / All-Time USD cost, cache savings, total tokens, cache hit rate, average decode speed (`tok/s`), and Avg / P95 TTFT.
   - 14-day bar chart (USD / Tokens), 20-week activity heatmap, Model Breakdown, Insights (time distribution, top tools/commands/skills/workspaces), Sessions view, and searchable/sortable **Call Logs** with click-to-jump.
2. **Model Effort & 2x Orchestrator Selector Bar:**
   - Click the composer model selector for an instant floating effort slider (`Off` through `Max`), **2x Orchestrator** toggle, and model family switcher.
   - Hold `Shift` + click anytime to open Antigravity's native menu.
   - GPU-composited rightward particle flow respects `prefers-reduced-motion`.
3. **Subagent-Safe Auto-Compact & Quota Dock:**
   - Bottom-left sidebar dock showing live Context %, interactive 40%–95% Auto-Compact threshold marker, 1-click **Compact** (queues safely mid-turn), decode speed (`tok/s`), and 5-hour / weekly quota bars with reset countdowns.
   - 4-layer safety guard prevents duplicate `/compact` triggers while subagents, background tasks, or queued messages are active.
4. **Live Thought Process & Tool Heartbeat:**
   - Streams current reasoning summary, active tool step, elapsed timer, and live heartbeat badge during active turns.
5. **Action Needed Sidebar Highlight & Archive-Button Guard:**
   - Automatically highlights waiting chats (`attention-dot`) in crimson red instead of standard unread blue.
   - Right-click any sidebar chat (or open its `...` menu) to toggle **Action Needed** manually — persists across clicks and restarts until you click **Clear Action Needed**.
   - Optional **Hide chat archive button** toggle removes the hover quick-archive icon on chat rows while preserving **Archive** inside the `...` menu.
6. **Model-Readable Usage Limits & Quota Budget Guard (MCP + Skill + CLI):**
   - Ships a zero-dependency local MCP server (`agy-cockpit`: `get_usage_limits`, `check_usage_budget`, `set_auto_resume`, `get_auto_resume_status`) and skills (`agy-cockpit-usage-limits`, `agy-cockpit-auto-resume`) so models can read live 5-hour & weekly quota directly from Antigravity's daemon.
   - Enables natural budget rules like *"stop using limits at 50% of 5-hour limit"* or *"pause if weekly quota drops below 20% remaining"* — works in main conversations, `/goal` runs, and subagents (with CLI fallback `usage_limits.mjs`).
7. **Chat-Initiated Auto-Resume on Quota Reset:**
   - Say **"Turn on autoresume"** / **"Turn off autoresume"** directly inside any chat (or toggle via right-click / `...` menu or the emerald composer chip).
   - Armed chats display a subtle green right-edge gradient on their sidebar row (composing cleanly with red Action Needed on the left edge) plus a green `Auto-Resume` chip in the active chat window.
   - Runs in AGY Cockpit's background Node.js sidecar (`auto_resume.mjs`, 0 tokens while waiting), persists across restarts to `auto_resume.json`, verifies live quota recovery and idle conversation state (`ConversationService/GetConversation`), and dispatches continuation via `agentapi send-message --as-user` (with automatic fallbacks).
8. **Optional macOS No-TUN Proxy Launcher & Safety Net:**
   - Auto-detects macOS System Proxy (`scutil --proxy`) or local HTTP/Mixed/SOCKS ports with zero TUN required.
   - Builds `~/Applications/Antigravity (No-TUN).app` (plus optional Desktop copy) with a 10-resolution Retina `AppIcon.icns` while delegating execution to the untouched, Apple-signed `/Applications/Antigravity.app` binary.
   - Displays a subtle `No-TUN` / `Direct` status chip beside `Settings` and a prominent safety-net banner if opened directly while No-TUN is enabled, with 1-click **Relaunch in No-TUN** or **Keep direct**.
   - Note: In Antigravity `v2.42.0`, Google Workspace plugin CLIs (`gcalendar`, `gmail`, `gdrive`) pass through Antigravity's signed `sandboxproxy` tunnel, which may dial `www.googleapis.com` directly when TUN is off; enable TUN briefly if a Workspace plugin CLI hits a 502 timeout.

---

## Installation

Clone directly into your Antigravity plugins directory:

```bash
git clone https://github.com/iwantramennnnn/agy-cockpit.git ~/.gemini/config/plugins/agy-cockpit
```

Then in **Google Antigravity Desktop**:
1. Open **Plugins / Customizations** and enable **AGY Cockpit**.
2. Open the **AGY Cockpit** side panel from the `+` menu.
3. Click **Relaunch with debug port** (or launch manually from Terminal):
   ```bash
   open -a Antigravity --args --remote-debugging-port=0 --remote-debugging-address=127.0.0.1
   ```

> **Tip:** To update later, run `git -C ~/.gemini/config/plugins/agy-cockpit pull` and toggle the plugin off and on once in Customizations.

---

## Architecture & Performance

| Component | Design |
| :--- | :--- |
| **Runtime bundle** | Zero external dependencies, single compacted Shadow DOM runtime (`<115 KB`), hot-reloads on edit without restarting Antigravity |
| **Telemetry engine** | Incremental SQLite delta reader (`node:sqlite` + warm 2-slot LRU handles + `fs.watch` dirty tracking) — O(1) live reads, on-demand dashboard |
| **CDP transport** | Split-channel updates (`updateQuotas` vs lightweight `updateLive`), raw `node:http` loopback fetch immune to proxy hijacking |
| **Sidebar integration** | Zero global `MutationObserver`; theme-synced CSS custom properties (`--ck-*` prefixed in sidecar to avoid `/preload.js` collisions) |
| **macOS relaunch** | Uses `launchctl submit` + `/usr/bin/open -n` to escape Electron's process tree cleanly on quit |

---

## Testing & Verification

Run the zero-dependency unit test suite (15 tests covering bundle compilation, zero-CJK/zero-emoji guardrails, settings sanitization, smart `forceRefresh` quota sync, incremental SQLite parity, terminated/long-horizon activity state, 4-layer Auto-Compact guards, CDP relaunch scripts, No-TUN icon/script validation, Usage Limits MCP tools, and Auto-Resume state transitions/dispatch):

```bash
node --test ~/.gemini/config/plugins/agy-cockpit/sidecars/cockpit_hub/cockpit.test.mjs
```

Run the standalone, zero-side-effect macOS No-TUN proxy verification outside Antigravity:

```bash
node ~/.gemini/config/plugins/agy-cockpit/sidecars/cockpit_hub/test_notun.mjs
```

---

## License

[MIT](LICENSE)
