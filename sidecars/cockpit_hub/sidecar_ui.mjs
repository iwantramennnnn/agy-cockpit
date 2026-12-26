export function createSidecarHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>AGY Cockpit</title>
<style>
  /* Use --ck-* prefixed tokens so Antigravity preload.js shadcn variables (e.g. --muted: rgba(255,255,255,0.05)) never collide with text colors */
  :root {
    --ck-bg: var(--background, #0f1117);
    --ck-surface: var(--card, #161922);
    --ck-well: var(--onyx-well, rgba(255,255,255,0.055));
    --ck-hover: var(--sidebar-muted, rgba(255,255,255,0.08));
    --ck-bd: var(--card-border, rgba(255,255,255,0.12));
    --ck-bd-sub: var(--border, rgba(255,255,255,0.085));
    --ck-fg: var(--foreground, #eef1f6);
    --ck-fg-sec: var(--secondary-foreground, #cdd5e3);
    --ck-fg-muted: var(--muted-foreground, #9aa4b8);
    --ck-accent: #6090ff;
    --ck-accent-btn: #2563eb;
    --ck-accent-btn-hover: #1d4ed8;
    --ck-accent-soft: rgba(96,144,255,0.16);
    --ck-ok: var(--success, #34d399);
    --ck-warn: var(--warning, #f59e0b);
    --ck-err: var(--error, #f87171);
    --ck-ease: cubic-bezier(0.23, 1, 0.32, 1);
  }
  @media (prefers-color-scheme: light) {
    :root:not([data-ck-theme="dark"]) {
      --ck-bg: var(--background, #ffffff);
      --ck-surface: var(--card, #f8f9fb);
      --ck-well: var(--onyx-well, rgba(15,23,42,0.045));
      --ck-hover: var(--sidebar-muted, rgba(15,23,42,0.06));
      --ck-bd: var(--card-border, rgba(15,23,42,0.12));
      --ck-bd-sub: var(--border, rgba(15,23,42,0.085));
      --ck-fg: var(--foreground, #0f172a);
      --ck-fg-sec: var(--secondary-foreground, #334155);
      --ck-fg-muted: var(--muted-foreground, #4b5563);
      --ck-accent: #2563eb;
      --ck-accent-btn: #2563eb;
      --ck-accent-btn-hover: #1d4ed8;
      --ck-accent-soft: rgba(37,99,235,0.10);
      --ck-ok: var(--success, #059669);
      --ck-warn: var(--warning, #d97706);
      --ck-err: var(--error, #dc2626);
    }
  }
  :root[data-ck-theme="light"] {
    --ck-bg: var(--background, #ffffff);
    --ck-surface: var(--card, #f8f9fb);
    --ck-well: var(--onyx-well, rgba(15,23,42,0.045));
    --ck-hover: var(--sidebar-muted, rgba(15,23,42,0.06));
    --ck-bd: var(--card-border, rgba(15,23,42,0.12));
    --ck-bd-sub: var(--border, rgba(15,23,42,0.085));
    --ck-fg: var(--foreground, #0f172a);
    --ck-fg-sec: var(--secondary-foreground, #334155);
    --ck-fg-muted: var(--muted-foreground, #4b5563);
    --ck-accent: #2563eb;
    --ck-accent-btn: #2563eb;
    --ck-accent-btn-hover: #1d4ed8;
    --ck-accent-soft: rgba(37,99,235,0.10);
    --ck-ok: var(--success, #059669);
    --ck-warn: var(--warning, #d97706);
    --ck-err: var(--error, #dc2626);
  }
  * { box-sizing: border-box; }
  *:focus-visible { outline: 2px solid var(--ck-accent); outline-offset: 1px; }
  html, body { width: 100%; max-width: 100%; overflow-x: hidden; }
  body {
    margin: 0; padding: 12px; background: var(--ck-bg); color: var(--ck-fg);
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", system-ui, sans-serif;
    font-size: 12.5px; line-height: 1.45;
  }
  .hd { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--ck-bd-sub); margin-bottom: 12px; min-width: 0; }
  .title { font-size: 14px; font-weight: 650; display: inline-flex; align-items: center; gap: 7px; letter-spacing: -0.01em; min-width: 0; }
  .ver { font-size: 11px; font-weight: 500; color: var(--ck-fg-muted); }
  .status {
    display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 500; flex-shrink: 0;
    padding: 2px 7px; border-radius: 4px; border: 1px solid var(--ck-bd-sub); background: var(--ck-well); color: var(--ck-fg-muted);
  }
  .sdot { width: 6px; height: 6px; border-radius: 50%; background: var(--ck-fg-muted); }
  .status.ok { color: var(--ck-ok); border-color: rgba(52,211,153,0.32); }
  .status.ok .sdot { background: var(--ck-ok); }
  .status.warn { color: var(--ck-warn); border-color: rgba(245,158,11,0.34); }
  .status.warn .sdot { background: var(--ck-warn); }

  .sec { border: 1px solid var(--ck-bd); border-radius: 6px; background: var(--ck-surface); padding: 11px 12px; margin-bottom: 10px; }
  .banner { border-color: rgba(245,158,11,0.42); border-left: 3px solid var(--ck-warn); }
  .banner-hd { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; color: var(--ck-warn); font-size: 12.5px; font-weight: 650; }
  .banner h3 { margin: 0 0 4px; font-size: 12.5px; font-weight: 600; color: var(--ck-warn); }
  .banner p { margin: 0 0 8px; font-size: 11.5px; color: var(--ck-fg-sec); line-height: 1.45; }
  .warn-btn { background: #f59e0b; border-color: #d97706; color: #0f172a; font-weight: 650; }
  .warn-btn:hover { background: #fbbf24; border-color: #d97706; color: #0f172a; }
  .inline-code { font-family: ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace; font-size: 10.5px; padding: 1px 4px; border-radius: 3px; background: var(--ck-well); color: var(--ck-fg-sec); }
  .link-btn { height: 20px; padding: 0 6px; font-size: 10.5px; border-radius: 3px; }
  .sec-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; min-width: 0; }
  .sec-top .sec-h { margin-bottom: 0; min-width: 0; flex-wrap: wrap; }
  .seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 5px; background: var(--ck-well); border: 1px solid var(--ck-bd-sub); flex-shrink: 0; }
  .sbtn { height: 22px; padding: 0 8px; border: 0; background: transparent; color: var(--ck-fg-muted); border-radius: 3px; font-size: 11px; font-weight: 500; }
  .sbtn:hover { background: transparent; color: var(--ck-fg); border-color: transparent; }
  .sbtn.on { background: var(--ck-surface); color: var(--ck-fg); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,0.16); }
  .inp-row { display: flex; gap: 6px; margin-top: 7px; min-width: 0; }
  .inp {
    flex: 1; min-width: 0; height: 27px; padding: 0 8px; border-radius: 4px; border: 1px solid var(--ck-bd);
    background: var(--ck-bg); color: var(--ck-fg); font-family: ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace; font-size: 11px;
  }
  .nt-meta { border-top: 1px solid var(--ck-bd-sub); border-bottom: 1px solid var(--ck-bd-sub); margin: 8px -12px; padding: 7px 12px; display: flex; flex-direction: column; gap: 4px; }
  .nt-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 11px; min-width: 0; }
  .nt-k { color: var(--ck-fg-muted); flex-shrink: 0; }
  .nt-v { color: var(--ck-fg-sec); font-family: ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace; font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; min-width: 0; text-align: right; }
  .nt-sub { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; flex-wrap: wrap; min-width: 0; }
  .msg.err { color: var(--ck-err); }
  .msg.warn { color: var(--ck-warn); }
  .code {
    display: block; padding: 7px 9px; border-radius: 4px; background: var(--ck-bg); border: 1px solid var(--ck-bd-sub);
    font-family: ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace; font-size: 10.5px;
    color: var(--ck-fg-sec); word-break: break-all; margin-bottom: 8px;
  }
  .sec-h { font-size: 12px; font-weight: 600; color: var(--ck-fg); margin-bottom: 8px; }
  .kstrip { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--ck-bd-sub); border-bottom: 1px solid var(--ck-bd-sub); margin: 0 -12px 9px; }
  .kbox { padding: 8px 10px; border-right: 1px solid var(--ck-bd-sub); min-width: 0; }
  .kbox:last-child { border-right: 0; }
  .kl { font-size: 10.5px; color: var(--ck-fg-muted); }
  .kv { font-size: 14px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .qrow { margin-top: 8px; }
  .qtop { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; margin-bottom: 3px; color: var(--ck-fg-sec); min-width: 0; }
  .qtop > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .qtop > span:last-child { flex-shrink: 0; }
  .qpct { font-weight: 600; color: var(--ck-fg); font-variant-numeric: tabular-nums; }
  .bar { height: 3px; border-radius: 1.5px; background: var(--ck-bd); overflow: hidden; }
  .fill { height: 100%; border-radius: 1.5px; transition: width 160ms var(--ck-ease); }

  .btns { display: flex; gap: 6px; flex-wrap: wrap; }
  button {
    height: 27px; padding: 0 10px; border-radius: 4px; border: 1px solid var(--ck-bd);
    background: var(--ck-well); color: var(--ck-fg-sec); font-family: inherit; font-size: 11.5px; font-weight: 500;
    cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
    transition: background 120ms ease, border-color 120ms ease, color 120ms ease, transform 90ms var(--ck-ease);
  }
  button:hover { background: var(--ck-hover); color: var(--ck-fg); border-color: var(--ck-accent); }
  button:active { transform: scale(0.97); }
  button.primary { background: var(--ck-accent-btn); border-color: var(--ck-accent-btn); color: #ffffff; font-weight: 600; }
  button.primary:hover { background: var(--ck-accent-btn-hover); border-color: var(--ck-accent-btn-hover); color: #ffffff; }

  .tog { display: flex; align-items: center; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid var(--ck-bd-sub); gap: 10px; min-width: 0; }
  .tog > div { min-width: 0; }
  .tog:first-of-type { padding-top: 2px; }
  .tog:last-child { border-bottom: 0; padding-bottom: 0; }
  .tlbl { font-weight: 550; font-size: 12px; color: var(--ck-fg); }
  .tdesc { font-size: 11px; color: var(--ck-fg-muted); margin-top: 1px; }

  /* Architectural Toggle Switch (native checkbox semantics, zero generic chrome) */
  input[type="checkbox"] {
    appearance: none; -webkit-appearance: none; position: relative; flex-shrink: 0;
    width: 30px; height: 17px; margin: 0; border-radius: 4px; cursor: pointer;
    background: var(--ck-well); border: 1px solid var(--ck-bd);
    transition: background 140ms ease, border-color 140ms ease;
  }
  input[type="checkbox"]::after {
    content: ""; position: absolute; left: 2px; top: 2px; width: 11px; height: 11px;
    border-radius: 2.5px; background: var(--ck-fg-muted);
    transition: transform 150ms var(--ck-ease), background 140ms ease;
  }
  input[type="checkbox"]:checked { background: var(--ck-accent-soft); border-color: var(--ck-accent); }
  input[type="checkbox"]:checked::after { transform: translateX(13px); background: var(--ck-accent); }

  /* Architectural Threshold Slider */
  .srow { display: flex; align-items: center; gap: 8px; margin-top: 7px; }
  input[type="range"] {
    appearance: none; -webkit-appearance: none; flex: 1; height: 4px; border-radius: 2px;
    background: var(--ck-bd); outline: none; cursor: pointer;
  }
  input[type="range"]::-webkit-slider-thumb {
    appearance: none; -webkit-appearance: none; width: 10px; height: 14px; border-radius: 2.5px;
    background: #ffffff; border: 1px solid rgba(15,23,42,0.28);
    box-shadow: 0 1px 3px rgba(0,0,0,0.34); cursor: ew-resize;
  }
  .meta-row { display: flex; justify-content: space-between; font-size: 11px; color: var(--ck-fg-muted); padding: 2px 0; font-variant-numeric: tabular-nums; }
  .msg { font-size: 11px; color: var(--ck-ok); margin-top: 6px; min-height: 0; }
  .msg:empty { display: none; }
  .ar-list { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
  .ar-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; border-radius: 5px; border: 1px solid rgba(16,185,129,0.28); background: linear-gradient(270deg, rgba(16,185,129,0.14) 0%, rgba(16,185,129,0.03) 75%); min-width: 0; }
  .ar-info { min-width: 0; flex: 1; }
  .ar-name { font-size: 11.5px; font-weight: 550; color: var(--ck-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ar-sub { font-size: 10.5px; color: var(--ck-ok); font-variant-numeric: tabular-nums; }
  .hide { display: none !important; }
</style>
</head>
<body>
  <div class="hd">
    <div class="title">
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 2.5v11h11"/><path d="M5 10l2.5-2.5 2 2 3.5-4"/></svg>
      <span>AGY Cockpit</span>
      <span class="ver">1.0</span>
    </div>
    <span class="status" id="cdpBadge"><span class="sdot"></span><span id="cdpTxt">Checking…</span></span>
  </div>

  <div class="sec banner hide" id="noTunAlert" role="alert">
    <div class="banner-hd">
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2L14.5 13.5H1.5L8 2.2z"/><path d="M8 6.2v3.3"/><circle cx="8" cy="11.6" r="0.6" fill="currentColor"/></svg>
      <span id="noTunAlertTitle">Running without No-TUN proxy</span>
    </div>
    <p id="noTunAlertDesc">Opened directly without your local proxy. Relaunch in No-TUN mode so API calls route through your proxy while TUN is off.</p>
    <div class="btns">
      <button type="button" class="warn-btn" id="alertRelaunchNoTunBtn">Relaunch in No-TUN</button>
      <button type="button" id="alertKeepDirectBtn">Keep direct</button>
    </div>
    <div class="msg" id="alertNoTunMsg"></div>
  </div>

  <div class="sec banner hide" id="cdpBanner">
    <h3>Debug port inactive</h3>
    <p>In-window controls attach through Antigravity's local debug port.</p>
    <code class="code" id="launchCmd">open -a Antigravity --args --remote-debugging-port=0 --remote-debugging-address=127.0.0.1</code>
    <div class="btns">
      <button type="button" class="primary" id="relaunchBtn">Relaunch with debug port</button>
      <button type="button" id="copyCmdBtn">Copy command</button>
    </div>
    <div class="msg" id="relaunchMsg"></div>
  </div>

  <div class="sec">
    <div class="sec-h">Session telemetry</div>
    <div class="kstrip">
      <div class="kbox"><div class="kl">Context</div><div class="kv" id="kCtx">—</div></div>
      <div class="kbox"><div class="kl">Speed</div><div class="kv" id="kSpd">—</div></div>
      <div class="kbox"><div class="kl">Today</div><div class="kv" style="color:var(--ck-ok)" id="kToday">$0.00</div></div>
    </div>
    <div id="quotaList"></div>
    <div class="btns" style="margin-top:10px;">
      <button type="button" class="primary" id="openMonBtn">Open Monitor</button>
      <button type="button" id="compactBtn">Compact now</button>
      <button type="button" id="refreshBtn">Refresh</button>
    </div>
    <div class="msg" id="actMsg"></div>
  </div>

  <div class="sec" id="autoResumeCard">
    <div class="sec-top">
      <div class="sec-h" style="display:inline-flex;align-items:center;gap:6px;">
        <span>Auto-Resume</span>
        <span class="status" id="arBadge"><span class="sdot"></span><span id="arBadgeTxt">Idle</span></span>
      </div>
      <input type="checkbox" data-key="autoResumeEnabled" aria-label="Toggle Auto-Resume on quota reset" />
    </div>
    <div class="tdesc">Say <code class="inline-code">Turn on autoresume</code> in any chat (or use its <code class="inline-code">...</code> menu) to continue automatically when 5-hour or weekly quota resets.</div>
    <div class="ar-list hide" id="arList"></div>
  </div>

  <div class="sec" id="noTunCard">
    <div class="sec-top">
      <div class="sec-h" style="display:inline-flex;align-items:center;gap:6px;">
        <span>No-TUN proxy</span>
        <span class="status" id="noTunBadge"><span class="sdot"></span><span id="noTunBadgeTxt">Off</span></span>
      </div>
      <input type="checkbox" id="noTunToggle" aria-label="Enable macOS No-TUN proxy launcher" />
    </div>
    <div class="tdesc" id="noTunLead">Route Antigravity through your local System Proxy without turning on TUN mode. Generates <code class="inline-code">Antigravity (No-TUN).app</code> with a distinct badge icon.</div>
    <div class="nt-meta">
      <div class="nt-row"><span class="nt-k">Detected proxy</span><span class="nt-v" id="ntDetected">Checking…</span></div>
      <div class="nt-row"><span class="nt-k">Launcher app</span><span style="display:inline-flex;align-items:center;gap:6px;min-width:0;"><span class="nt-v" id="ntAppState">Not installed</span><button type="button" class="link-btn hide" id="ntRevealBtn">Reveal</button></span></div>
    </div>
    <div id="ntConfigWrap" class="hide">
      <div class="nt-sub">
        <span class="nt-k" style="font-size:11px;">Proxy source</span>
        <div class="seg" role="group" aria-label="Proxy source">
          <button type="button" class="sbtn on" id="ntSrcAuto" data-src="auto">Auto (System)</button>
          <button type="button" class="sbtn" id="ntSrcManual" data-src="manual">Manual</button>
        </div>
      </div>
      <div class="inp-row hide" id="ntManualRow">
        <input type="text" class="inp" id="ntProxyInput" placeholder="http://127.0.0.1:7897" aria-label="Manual local proxy URL" />
        <button type="button" id="ntSaveProxyBtn">Save</button>
      </div>
      <div class="nt-sub" style="margin-top:8px;">
        <span class="nt-k" style="font-size:11px;">Also copy launcher to Desktop</span>
        <input type="checkbox" id="ntDesktopToggle" aria-label="Also copy Antigravity No-TUN launcher to Desktop" />
      </div>
    </div>
    <div class="btns" style="margin-top:10px;">
      <button type="button" id="ntTestBtn">Test proxy</button>
      <button type="button" id="ntRelaunchBtn">Relaunch No-TUN</button>
      <button type="button" id="ntDirectBtn" title="Relaunch stock Antigravity without proxy">Open direct</button>
    </div>
    <div class="msg" id="ntMsg"></div>
  </div>

  <div class="sec">
    <div class="sec-h">Modules</div>
    <div class="tog">
      <div><div class="tlbl">Monitor dashboard</div><div class="tdesc">Sidebar Monitor with costs, tokens, speed, TTFT, and call logs</div></div>
      <input type="checkbox" data-key="monitorEnabled" aria-label="Toggle Monitor dashboard" />
    </div>
    <div class="tog">
      <div><div class="tlbl">Model effort and 2x bar</div><div class="tdesc">Effort slider and 2x Orchestrator toggle (Shift+click for native menu)</div></div>
      <input type="checkbox" data-key="modelPickerEnabled" aria-label="Toggle model effort bar" />
    </div>
    <div class="tog">
      <div><div class="tlbl">Sidebar quota and context dock</div><div class="tdesc">5-hour and weekly quota bars, decode speed, and compact controls</div></div>
      <input type="checkbox" data-key="sidebarDockEnabled" aria-label="Toggle sidebar dock" />
    </div>
    <div class="tog">
      <div><div class="tlbl">Composer context indicator</div><div class="tdesc">Compact context % and tok/s readout in composer footer</div></div>
      <input type="checkbox" data-key="composerPillEnabled" aria-label="Toggle composer indicator" />
    </div>
    <div class="tog">
      <div><div class="tlbl">Live thought and tool heartbeat</div><div class="tdesc">Streams current reasoning, active tool step, and elapsed timer</div></div>
      <input type="checkbox" data-key="liveThoughtEnabled" aria-label="Toggle live thought display" />
    </div>
    <div class="tog">
      <div><div class="tlbl">Action Needed highlight</div><div class="tdesc">Turns waiting or flagged chats red in the sidebar (right-click or ... menu)</div></div>
      <input type="checkbox" data-key="actionNeededEnabled" aria-label="Toggle Action Needed chat highlight" />
    </div>
    <div class="tog">
      <div><div class="tlbl">Hide chat archive button</div><div class="tdesc">Removes the quick Archive icon from sidebar chat rows (still in ... menu)</div></div>
      <input type="checkbox" data-key="hideArchiveButton" aria-label="Toggle hiding sidebar chat archive button" />
    </div>
    <div class="tog">
      <div style="flex:1;">
        <div class="tlbl">Auto-Compact</div>
        <div class="tdesc">Runs /compact when idle above threshold (subagent-safe)</div>
        <div class="srow">
          <span style="font-size:11px;color:var(--ck-fg-muted);">Threshold</span>
          <input type="range" id="threshRng" min="40" max="95" step="1" value="80" aria-label="Auto-Compact threshold" />
          <strong id="threshVal" style="font-variant-numeric:tabular-nums;width:34px;text-align:right;">80%</strong>
        </div>
      </div>
      <input type="checkbox" data-key="autoCompactEnabled" aria-label="Toggle Auto-Compact" />
    </div>
  </div>

  <div class="sec">
    <div class="meta-row"><span>Runtime bundle</span><strong id="perfBundle">—</strong></div>
  </div>

  <script src="/preload.js"></script>
  <script src="/app.js"></script>
</body>
</html>`;
}

export function createSidecarScript() {
  return `(() => {
  const qs = s => document.querySelector(s);
  const qsa = s => [...document.querySelectorAll(s)];
  const api = async (path, body) => {
    const isPost = body !== undefined;
    const init = isPost
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { method: 'GET' };
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      const res = await window.sidecar.fetch(path, init);
      return res.json();
    }
    const token = (window.__ANTIGRAVITY_SIDECAR_CONFIG__ && window.__ANTIGRAVITY_SIDECAR_CONFIG__.token)
      || new URLSearchParams(location.search).get('token') || '';
    if (token) init.headers = { ...(init.headers || {}), 'x-sidecar-token': token };
    const res = await fetch(path, init);
    return res.json();
  };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtUsd = v => {
    const n = Number(v) || 0;
    return n >= 0.01 || n === 0 ? '$' + n.toFixed(2) : '$' + n.toFixed(4);
  };
  const fmtReset = iso => {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return '';
    const diff = ts - Date.now();
    if (diff <= 60_000) return 'soon';
    const mins = Math.ceil(diff / 60_000);
    const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + (m ? m + 'm' : '');
    return m + 'm';
  };

  let curSettings = {};
  let dismissedNoTunAlert = false;
  let lastNoTunState = null;

  const renderNoTun = nt => {
    if (!nt) return;
    lastNoTunState = nt;
    const card = qs('#noTunCard');
    if (nt.supported === false) { card.classList.add('hide'); return; }
    card.classList.remove('hide');

    const eff = nt.effectiveProxy || {};
    const tunOn = Boolean(nt.tun?.active);
    const alertEl = qs('#noTunAlert');
    alertEl.classList.toggle('hide', !(nt.needsRelaunch && !dismissedNoTunAlert));
    if (nt.needsRelaunch && !eff.alive) {
      qs('#noTunAlertTitle').textContent = 'No local System Proxy detected';
      qs('#noTunAlertDesc').textContent = 'TUN is off and no local HTTP proxy is listening. Enable System Proxy in your proxy app (or set a Manual port), then click Relaunch in No-TUN.';
    } else {
      qs('#noTunAlertTitle').textContent = 'Running without No-TUN proxy';
      qs('#noTunAlertDesc').textContent = 'Opened directly without your local proxy. Relaunch in No-TUN mode so API calls route through your proxy while TUN is off.';
    }

    const badge = qs('#noTunBadge');
    const bTxt = qs('#noTunBadgeTxt');
    if (nt.running?.injected) {
      badge.className = 'status ok';
      bTxt.textContent = 'Active';
    } else if (nt.enabled && tunOn) {
      badge.className = 'status ok';
      bTxt.textContent = 'TUN active';
    } else if (nt.enabled && !eff.alive) {
      badge.className = 'status warn';
      bTxt.textContent = 'Proxy offline';
    } else if (nt.enabled) {
      badge.className = 'status warn';
      bTxt.textContent = 'Relaunch needed';
    } else {
      badge.className = 'status';
      bTxt.textContent = 'Off';
    }

    qs('#noTunToggle').checked = Boolean(nt.enabled);
    qs('#ntConfigWrap').classList.toggle('hide', !nt.enabled);

    let detTxt = 'None detected';
    if (eff.url && eff.alive) {
      const srcLabel = eff.source === 'system' ? 'System' : eff.source === 'manual' ? 'Manual' : 'Detected';
      detTxt = eff.url + ' (' + srcLabel + ')';
    } else if (tunOn) {
      detTxt = 'System Proxy off (TUN active)';
    } else if (nt.osProxy?.pacEnabled) {
      detTxt = 'PAC-only (enable HTTP System Proxy or enter port)';
    } else if (eff.url) {
      detTxt = eff.url + ' (offline)';
    }
    qs('#ntDetected').textContent = detTxt;
    qs('#ntAppState').textContent = nt.appInstalled
      ? (nt.desktopAppInstalled ? '~/Applications + Desktop' : '~/Applications')
      : 'Off (stock app only)';
    qs('#ntRevealBtn').classList.toggle('hide', !nt.appInstalled);
    qs('#ntRelaunchBtn').classList.toggle('primary', Boolean(nt.needsRelaunch && eff.alive));

    const isManual = nt.source === 'manual';
    qs('#ntSrcAuto').classList.toggle('on', !isManual);
    qs('#ntSrcManual').classList.toggle('on', isManual);
    qs('#ntManualRow').classList.toggle('hide', !isManual);
    const inp = qs('#ntProxyInput');
    if (document.activeElement !== inp && nt.configuredProxyUrl !== undefined) {
      inp.value = nt.configuredProxyUrl || '';
    }
    qs('#ntDesktopToggle').checked = Boolean(nt.desktopShortcutEnabled);
  };

  const render = st => {
    if (!st) return;
    curSettings = st.settings || {};
    const ok = st.cdpState === 'ok' && (st.attachedCount || 0) > 0;
    const badge = qs('#cdpBadge');
    qs('#cdpTxt').textContent = ok ? 'Connected (' + st.attachedCount + ')' : 'Debug port needed';
    badge.className = 'status ' + (ok ? 'ok' : 'warn');
    qs('#cdpBanner').classList.toggle('hide', ok);
    if (st.relaunchCommand) qs('#launchCmd').textContent = st.relaunchCommand;
    renderNoTun(st.noTun);

    const ctx = st.live?.context || {};
    qs('#kCtx').textContent = (Math.round(ctx.contextPct || 0)) + '%';
    qs('#kSpd').textContent = ctx.speedTokPerSec ? ctx.speedTokPerSec + ' t/s' : '—';
    qs('#kToday').textContent = fmtUsd(st.live?.today?.costUsd || 0);
    qs('#perfBundle').textContent = st.bundleBytes ? (st.bundleBytes / 1024).toFixed(1) + ' KB' : '—';

    const qEl = qs('#quotaList');
    const groups = Array.isArray(st.live?.quotas) ? st.live.quotas : [];
    if (!groups.length) {
      qEl.innerHTML = '<div style="font-size:11px;color:var(--ck-fg-muted);">Waiting for local quota…</div>';
    } else {
      qEl.innerHTML = groups.slice(0, 2).map(g => (g.windows || []).map(w => {
        const pct = Math.max(0, Math.min(100, Math.round((w.remainingFraction ?? 0) * 100)));
        const col = pct <= 15 ? 'var(--ck-err)' : pct <= 35 ? 'var(--ck-warn)' : 'var(--ck-ok)';
        return '<div class="qrow"><div class="qtop"><span>' + esc(g.name) + ' · ' + esc(w.label) + ' <span class="qpct">' + pct + '%</span></span><span style="color:var(--ck-fg-muted)">' + esc(fmtReset(w.resetTime)) + '</span></div><div class="bar"><div class="fill" style="width:' + pct + '%;background:' + col + '"></div></div></div>';
      }).join('')).join('');
    }

    for (const cb of qsa('input[type="checkbox"][data-key]')) {
      cb.checked = Boolean(curSettings[cb.dataset.key]);
    }
    const th = Number(curSettings.autoCompactThreshold ?? 80);
    qs('#threshRng').value = String(th);
    qs('#threshVal').textContent = th + '%';

    const ar = st.autoResume || { enabled: true, list: [] };
    const arList = Array.isArray(ar.list) ? ar.list : [];
    const arBadge = qs('#arBadge');
    const arTxt = qs('#arBadgeTxt');
    if (curSettings.autoResumeEnabled === false) {
      arBadge.className = 'status';
      arTxt.textContent = 'Off';
    } else if (arList.length) {
      arBadge.className = 'status ok';
      arTxt.textContent = arList.length + ' armed';
    } else {
      arBadge.className = 'status';
      arTxt.textContent = 'Ready';
    }
    const listEl = qs('#arList');
    listEl.classList.toggle('hide', arList.length === 0);
    if (arList.length) {
      listEl.innerHTML = arList.map(item => {
        const name = item.title || item.conversationId.slice(0, 8);
        const stTxt = item.state === 'waiting_reset'
          ? ('Waiting for ' + item.pool + ' ' + item.window + ' reset' + (item.resetInHuman ? ' (' + item.resetInHuman + ')' : ''))
          : ('Armed · ' + item.pool + ' ' + item.window + (item.remainingPct !== null ? ' (' + Math.round(item.remainingPct) + '% left)' : ''));
        return '<div class="ar-item"><div class="ar-info"><div class="ar-name">' + esc(name) + '</div><div class="ar-sub">' + esc(stTxt) + '</div></div><button type="button" class="link-btn" data-ar-off="' + esc(item.conversationId) + '">Off</button></div>';
      }).join('');
      for (const b of qsa('[data-ar-off]')) {
        b.onclick = async () => {
          await api('/api/auto-resume/toggle', { conversationId: b.dataset.arOff, enabled: false });
          await load();
        };
      }
    }
  };

  const load = async () => {
    try { render(await api('/api/state')); } catch {}
  };

  for (const cb of qsa('input[type="checkbox"][data-key]')) {
    cb.onchange = async () => {
      const res = await api('/api/settings', { [cb.dataset.key]: cb.checked });
      if (res?.settings) curSettings = res.settings;
    };
  }
  const rng = qs('#threshRng');
  rng.oninput = () => { qs('#threshVal').textContent = rng.value + '%'; };
  rng.onchange = async () => {
    await api('/api/settings', { autoCompactThreshold: Number(rng.value), autoCompactEnabled: true });
    await load();
  };

  qs('#openMonBtn').onclick = async () => {
    const r = await api('/api/open-monitor', {});
    qs('#actMsg').textContent = r?.ok ? 'Monitor opened.' : 'Connect debug port first.';
  };
  qs('#compactBtn').onclick = async () => {
    const r = await api('/api/compact', {});
    qs('#actMsg').textContent = r?.ok ? 'Triggered /compact.' : 'Could not trigger /compact.';
  };
  qs('#refreshBtn').onclick = async () => {
    await api('/api/refresh', {});
    await load();
    qs('#actMsg').textContent = 'Refreshed.';
  };
  qs('#copyCmdBtn').onclick = async () => {
    try { await navigator.clipboard.writeText(qs('#launchCmd').textContent); qs('#relaunchMsg').textContent = 'Copied to clipboard.'; }
    catch { qs('#relaunchMsg').textContent = 'Copy from the box above.'; }
  };
  const setNtMsg = (text, kind = '') => {
    const el = qs('#ntMsg');
    el.className = 'msg' + (kind ? ' ' + kind : '');
    el.textContent = text || '';
  };

  let ntBusy = false;
  const saveNoTun = async patch => {
    if (ntBusy) return;
    ntBusy = true;
    const tog = qs('#noTunToggle');
    const saveBtn = qs('#ntSaveProxyBtn');
    tog.disabled = true;
    saveBtn.disabled = true;
    setNtMsg('Updating launcher…');
    try {
      const r = await api('/api/notun', patch);
      if (r?.settings) curSettings = r.settings;
      if (r?.noTun) renderNoTun(r.noTun);
      setNtMsg(r?.ok ? (r.noTun?.enabled ? 'Launcher synced to ~/Applications/Antigravity (No-TUN).app.' : 'No-TUN disabled and launcher removed.') : (r?.error || 'Update failed.'), r?.ok ? '' : 'err');
    } catch {
      setNtMsg('Could not reach sidecar backend.', 'err');
    } finally {
      ntBusy = false;
      tog.disabled = false;
      saveBtn.disabled = false;
    }
  };

  qs('#noTunToggle').onchange = () => {
    dismissedNoTunAlert = false;
    void saveNoTun({ noTunEnabled: qs('#noTunToggle').checked });
  };
  qs('#ntDesktopToggle').onchange = () => void saveNoTun({ noTunDesktopShortcut: qs('#ntDesktopToggle').checked });
  qs('#ntSrcAuto').onclick = () => { if (lastNoTunState?.source !== 'auto') void saveNoTun({ noTunSource: 'auto' }); };
  qs('#ntSrcManual').onclick = () => {
    qs('#ntSrcAuto').classList.remove('on');
    qs('#ntSrcManual').classList.add('on');
    qs('#ntManualRow').classList.remove('hide');
    qs('#ntProxyInput').focus();
  };
  qs('#ntSaveProxyBtn').onclick = () => void saveNoTun({ noTunSource: 'manual', noTunProxyUrl: qs('#ntProxyInput').value.trim() });

  qs('#ntTestBtn').onclick = async () => {
    const btn = qs('#ntTestBtn');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Testing…';
    setNtMsg('Testing Google API TLS & loopback…');
    try {
      const override = qs('#ntSrcManual').classList.contains('on') ? qs('#ntProxyInput').value.trim() : '';
      const r = await api('/api/notun/test', { proxyUrl: override });
      if (r?.ok) {
        const loc = r.exitLoc ? ' · ' + r.exitLoc : '';
        const lb = r.loopbackOk ? ' · Loopback ' + r.loopbackMs + 'ms' : '';
        setNtMsg('Connected (' + r.proxyUrl + loc + ' · ' + r.latencyMs + 'ms' + lb + ')' + (r.warning ? ' — ' + r.warning : ''), r.warning ? 'warn' : '');
      } else {
        setNtMsg(r?.error || 'Proxy test failed.', 'err');
      }
    } catch {
      setNtMsg('Proxy test failed (sidecar unreachable).', 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test proxy';
    }
  };

  const triggerNoTunRelaunch = async (mode, msgEl) => {
    msgEl.className = 'msg';
    msgEl.textContent = mode === 'direct' ? 'Scheduling direct relaunch…' : 'Scheduling No-TUN relaunch…';
    const r = await api('/api/notun/relaunch', { mode });
    msgEl.className = 'msg' + (r?.ok ? '' : ' err');
    msgEl.textContent = r?.message || (r?.ok ? 'Relaunching…' : (r?.error || 'Failed'));
  };
  qs('#ntRelaunchBtn').onclick = () => void triggerNoTunRelaunch('notun', qs('#ntMsg'));
  qs('#ntDirectBtn').onclick = () => void triggerNoTunRelaunch('direct', qs('#ntMsg'));
  qs('#ntRevealBtn').onclick = async () => {
    const r = await api('/api/notun/reveal', {});
    setNtMsg(r?.ok ? 'Revealed Antigravity (No-TUN).app in Finder.' : (r?.error || 'Launcher app not found.'), r?.ok ? '' : 'err');
  };
  qs('#alertRelaunchNoTunBtn').onclick = () => void triggerNoTunRelaunch('notun', qs('#alertNoTunMsg'));
  qs('#alertKeepDirectBtn').onclick = () => {
    dismissedNoTunAlert = true;
    qs('#noTunAlert').classList.add('hide');
  };

  qs('#relaunchBtn').onclick = async () => {
    qs('#relaunchMsg').textContent = 'Scheduling relaunch…';
    const r = await api('/api/relaunch-cdp', {});
    qs('#relaunchMsg').textContent = r?.message || (r?.ok ? 'Relaunching…' : (r?.error || 'Failed'));
  };

  const syncThemeAttr = () => {
    try {
      const root = document.documentElement;
      const bg = getComputedStyle(root).getPropertyValue('--background').trim();
      const hex = /^#([0-9a-f]{6})$/i.exec(bg);
      const rgb = /^rgba?\\(\\s*(\\d+)[\\s,]+(\\d+)[\\s,]+(\\d+)/i.exec(bg);
      let dark = null;
      if (hex) {
        const n = parseInt(hex[1], 16);
        dark = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 130;
      } else if (rgb) {
        dark = (0.299 * +rgb[1] + 0.587 * +rgb[2] + 0.114 * +rgb[3]) < 130;
      } else if (root.style.colorScheme === 'dark' || root.classList.contains('dark')) {
        dark = true;
      } else if (root.style.colorScheme === 'light') {
        dark = false;
      }
      if (dark !== null) root.setAttribute('data-ck-theme', dark ? 'dark' : 'light');
    } catch {}
  };
  syncThemeAttr();
  new MutationObserver(syncThemeAttr).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });

  void load();
  setInterval(load, 4000);
})();`;
}
