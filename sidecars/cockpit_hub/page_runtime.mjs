export function installCockpitRuntime(
  owner,
  hash,
  bindingName,
  initialSettings,
  inspectQueuedItemIsCompactFn,
  evaluateAutoCompactGuardFn,
) {
  if (globalThis.__agyCockpitRuntime?.owner > owner) return 'superseded';
  if (globalThis.__agyCockpitRuntime?.owner === owner && globalThis.__agyCockpitRuntime?.hash === hash) return true;
  if (globalThis.__agyCockpitRuntime?.dispose) {
    try { globalThis.__agyCockpitRuntime.dispose(); } catch {}
  }

  let disposed = false;
  let settings = { ...(initialSettings || {}) };
  let live = { context: null, quotas: [], today: { costUsd: 0, tokens: 0, requests: 0 } };
  let dashboardData = null;
  let localRev = 0;
  let lastSidecarRev = 0;
  let invokeSeq = 1;
  const pendingInvokes = new Map();

  // ---------------- Unified 1.5px Monochrome SVG Icon Set (Zero Emojis) ----------------
  const ICON_PATHS = {
    bolt: '<path d="M9 1.5L3 9h4.5L6.5 14.5 13 7H8.5L9 1.5z" fill="currentColor" stroke="none"/>',
    reset: '<path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.7"/><path d="M2.5 2.5v3.2h3.2"/>',
    chevR: '<path d="M6 3.5L10.5 8 6 12.5"/>',
    chevD: '<path d="M3.5 6L8 10.5 12.5 6"/>',
    chevU: '<path d="M3.5 10L8 5.5 12.5 10"/>',
    chart: '<path d="M2.5 2.5v11h11"/><path d="M5 10l2.5-2.5 2 2 3.5-4"/>',
    compact: '<path d="M2.5 10.5h3v3"/><path d="M13.5 5.5h-3v-3"/><path d="M10.5 5.5L14 2"/><path d="M2 14l3.5-3.5"/>',
    clock: '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2.2 1.3"/>',
    check: '<path d="M3.2 8.2l3.1 3.1 6.5-6.5"/>',
    refresh: '<path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7"/><path d="M13.5 2.5v2.8h-2.8"/>',
    close: '<path d="M4 4l8 8M12 4l-8 8"/>',
    file: '<path d="M4 2h5.5L13 5.5V14H4V2z"/><path d="M9.5 2v3.5H13"/>',
    edit: '<path d="M10.8 2.5l2.7 2.7-7.3 7.3-3.2.5.5-3.2 7.3-7.3z"/>',
    write: '<path d="M3.5 13.5h9"/><path d="M9.8 2.8l2.4 2.4-5.7 5.7-2.6.4.4-2.6 5.5-5.9z"/>',
    terminal: '<path d="M3 4.5L6.5 8 3 11.5"/><path d="M8 11.5h5"/>',
    search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>',
    folder: '<path d="M2 4.5h4.2l1.4 1.5H14v7H2V4.5z"/>',
    layers: '<path d="M8 2.5L14 5.5 8 8.5 2 5.5 8 2.5z"/><path d="M2 8.5L8 11.5 14 8.5"/><path d="M2 11.5L8 14.5 14 11.5"/>',
    plug: '<path d="M6 2v3.5M10 2v3.5M4.5 5.5h7v2.2a3.5 3.5 0 0 1-7 0V5.5zM8 11.2V14"/>',
    tool: '<path d="M10.8 2.6a3.4 3.4 0 0 0-4.2 4.2L2.5 10.9a1.4 1.4 0 0 0 2 2l4.1-4.1a3.4 3.4 0 0 0 4.2-4.2l-1.9 1.9-1.9-1.9 1.8-2z"/>',
    activity: '<path d="M1.5 8h2.8l1.7-4.5 3 9 1.8-4.5h3.7"/>',
    alert: '<path d="M8 2.2L14.5 13.5H1.5L8 2.2z"/><path d="M8 6.2v3.3"/><circle cx="8" cy="11.6" r="0.6" fill="currentColor"/>',
  };

  const svgIcon = (name, size = 13, cls = '') =>
    `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"${cls ? ` class="${cls}"` : ''} aria-hidden="true">${ICON_PATHS[name] || ICON_PATHS.tool}</svg>`;

  // ---------------- Sidecar IPC ----------------
  const invokeSidecar = payload => {
    try {
      const fn = globalThis[bindingName];
      if (typeof fn === 'function') fn(JSON.stringify(payload || {}));
    } catch {}
  };

  const invokeSidecarAsync = (payload, timeoutMs = 8000) => new Promise(resolve => {
    const fn = globalThis[bindingName];
    if (typeof fn !== 'function') return resolve(null);
    const replyId = `r_${owner}_${invokeSeq++}`;
    const timer = setTimeout(() => { pendingInvokes.delete(replyId); resolve(null); }, timeoutMs);
    pendingInvokes.set(replyId, data => { clearTimeout(timer); resolve(data); });
    try { fn(JSON.stringify({ ...(payload || {}), replyId })); }
    catch { clearTimeout(timer); pendingInvokes.delete(replyId); resolve(null); }
  });

  // ---------------- Native Antigravity Token Integration & Formatters ----------------
  const isColorDark = raw => {
    const v = String(raw || '').trim();
    const hex = /^#([0-9a-f]{6})$/i.exec(v);
    if (hex) {
      const n = parseInt(hex[1], 16);
      return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 130;
    }
    const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(v);
    if (rgb) return (0.299 * +rgb[1] + 0.587 * +rgb[2] + 0.114 * +rgb[3]) < 130;
    return null;
  };

  const isDarkTheme = () => {
    const el = document.documentElement;
    if (el.style.colorScheme === 'dark') return true;
    if (el.style.colorScheme === 'light') return false;
    const bgDark = isColorDark(el.style.getPropertyValue('--background') || getComputedStyle(el).getPropertyValue('--background'));
    if (bgDark !== null) return bgDark;
    if (el.classList.contains('dark') || el.classList.contains('theme-dark')) return true;
    if (el.classList.contains('theme-light')) return false;
    return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches);
  };

  // Native Antigravity token bridge (CSS custom properties inherit straight into Shadow DOM)
  const nativeTokensCss = dark => `
    :host {
      --c-bg: var(--background, ${dark ? '#0f1117' : '#ffffff'});
      --c-surface: var(--card, ${dark ? '#161922' : '#ffffff'});
      --c-sidebar: var(--sidebar, ${dark ? '#11141c' : '#f7f8fa'});
      --c-well: var(--onyx-well, var(--muted, ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.045)'}));
      --c-hover: var(--sidebar-muted, ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.055)'});
      --c-border: var(--card-border, var(--border, ${dark ? 'rgba(255,255,255,0.11)' : 'rgba(15,23,42,0.11)'}));
      --c-border-subtle: var(--border, ${dark ? 'rgba(255,255,255,0.075)' : 'rgba(15,23,42,0.075)'});
      --c-fg: var(--foreground, ${dark ? '#eef1f6' : '#0f172a'});
      --c-fg-sec: var(--secondary-foreground, ${dark ? '#c7cedb' : '#334155'});
      --c-fg-muted: var(--muted-foreground, ${dark ? '#8d96a8' : '#5b6577'});
      --c-accent: ${dark ? '#6090ff' : '#2563eb'};
      --c-accent-soft: ${dark ? 'rgba(96,144,255,0.16)' : 'rgba(37,99,235,0.10)'};
      --c-accent-bd: ${dark ? 'rgba(96,144,255,0.45)' : 'rgba(37,99,235,0.36)'};
      --c-orch: ${dark ? '#818cf8' : '#4f46e5'};
      --c-orch-soft: ${dark ? 'rgba(129,140,248,0.18)' : 'rgba(79,70,229,0.11)'};
      --c-orch-bd: ${dark ? 'rgba(129,140,248,0.48)' : 'rgba(79,70,229,0.40)'};
      --c-tick: ${dark ? 'rgba(255,255,255,0.28)' : 'rgba(15,23,42,0.24)'};
      --c-ok: var(--success, ${dark ? '#34d399' : '#059669'});
      --c-warn: var(--warning, ${dark ? '#f59e0b' : '#d97706'});
      --c-err: var(--error, ${dark ? '#f87171' : '#dc2626'});
      --c-font: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "Segoe UI", system-ui, sans-serif;
      --c-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace;
      --c-ease: cubic-bezier(0.23, 1, 0.32, 1);
      --c-shadow: ${dark ? '0 12px 32px rgba(0,0,0,0.48), 0 1px 3px rgba(0,0,0,0.30)' : '0 8px 24px rgba(15,23,42,0.10), 0 1px 3px rgba(15,23,42,0.06)'};
    }
    * { box-sizing: border-box; }
    *:focus-visible { outline: 2px solid var(--c-accent); outline-offset: 1px; }
    ::selection { background: var(--c-accent-soft); color: var(--c-fg); }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }
  `;

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const fmtTok = n => {
    const v = Number(n) || 0;
    if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(v >= 1e5 ? 0 : 1) + 'K';
    return String(v);
  };

  const fmtUsd = v => {
    const n = Number(v) || 0;
    if (n >= 1000) return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    if (n >= 0.01 || n === 0) return '$' + n.toFixed(2);
    return '$' + n.toFixed(4);
  };

  const fmtSec = sec => {
    const s = Math.max(0, Math.floor(sec || 0));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  };

  const fmtRelTime = ms => {
    if (!ms) return '';
    const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  };

  const fmtReset = iso => {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return '';
    const diffMs = ts - Date.now();
    if (diffMs <= 60_000) return 'soon';
    const totalMin = Math.ceil(diffMs / 60_000);
    const days = Math.floor(totalMin / 1440);
    const hrs = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    const d = new Date(ts);
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const mmdd = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
    if (days > 0) return `${days}d ${hrs}h (${mmdd})`;
    if (hrs > 0) return `${hrs}h${mins > 0 ? String(mins).padStart(2, '0') + 'm' : ''} (${hhmm})`;
    return `${mins}m (${hhmm})`;
  };

  const modelColor = name => {
    const n = String(name || '').toLowerCase();
    if (n.includes('neon')) return '#6090ff';
    if (n.includes('hydrogen')) return '#38bdf8';
    if (n.includes('argon')) return '#2dd4bf';
    if (n.includes('carbon')) return '#34d399';
    if (n.includes('claude')) return '#f59e0b';
    if (n.includes('gpt') || n.includes('codex')) return '#ec4899';
    return '#60a5fa';
  };

  const shortPool = name => {
    const n = String(name || '').trim();
    if (/gemini/i.test(n)) return 'Gemini';
    if (/claude|gpt|3p/i.test(n)) return 'Claude';
    return n.split(/\s+/)[0].slice(0, 10) || 'Quota';
  };

  const collectQuotas = quotas => {
    const out = [];
    for (const q of Array.isArray(quotas) ? quotas : []) {
      const ws = Array.isArray(q.windows) && q.windows.length
        ? q.windows
        : (typeof q.remainingFraction === 'number' ? [{ label: 'Quota', remainingFraction: q.remainingFraction, resetTime: q.resetTime || '' }] : []);
      const valid = ws.filter(w => typeof w.remainingFraction === 'number');
      if (!valid.length) continue;
      out.push({
        name: q.name || 'Model Pool',
        windows: valid.map(w => ({
          label: w.label || (w.window === '5h' ? '5-Hour' : w.window === 'weekly' ? 'Weekly' : 'Quota'),
          window: w.window || '',
          pct: Math.max(0, Math.min(100, Math.round(w.remainingFraction * 100))),
          resetTime: w.resetTime || '',
        })),
      });
    }
    return out;
  };

  // ---------------- Crisp Toast Notification (Mount Once) ----------------
  let toastHost = null;
  let toastTimer = null;
  const showToast = (msg, isError = false) => {
    if (disposed || !msg) return;
    if (!toastHost || !toastHost.isConnected) {
      toastHost = document.createElement('div');
      toastHost.id = 'agy-cockpit-toast';
      toastHost.setAttribute('role', 'status');
      toastHost.setAttribute('aria-live', 'polite');
      toastHost.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:2147483647;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"Inter",system-ui,sans-serif;';
      document.documentElement.appendChild(toastHost);
    }
    const dark = isDarkTheme();
    const bg = isError ? (dark ? '#2b1215' : '#fef2f2') : `var(--card, ${dark ? '#161922' : '#ffffff'})`;
    const bd = isError ? 'rgba(248,113,113,0.42)' : `var(--card-border, ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)'})`;
    const fg = isError ? (dark ? '#fca5a5' : '#991b1b') : `var(--foreground, ${dark ? '#eef1f6' : '#0f172a'})`;
    toastHost.innerHTML = `<div style="padding:7px 12px;border-radius:6px;font-size:12px;font-weight:500;color:${fg};background:${bg};border:1px solid ${bd};box-shadow:0 8px 24px rgba(0,0,0,0.24);max-width:340px;">${esc(msg)}</div>`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (toastHost) toastHost.innerHTML = ''; }, 3000);
  };

  const readConversationId = () => {
    const view = document.querySelector('[data-testid="conversation-view"][data-cascade-id]');
    const id = view?.getAttribute('data-cascade-id') || location.pathname.match(/\/c\/([0-9a-f-]{36})/i)?.[1] || '';
    return /^[0-9a-f-]{36}$/i.test(id) ? id : '';
  };

  // =========================================================================
  // FEATURE 1: Model Effort & 2x Orchestrator Bar (Rightward Flowing Particles)
  // =========================================================================
  const TIER_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'extra', 'extra high', 'xhigh', 'max', 'ultra'];
  const TIER_RE = /^(.*?)\s*\((off|minimal|low|medium|high|extra\s+high|extra|xhigh|max|ultra)(?:\s+thinking)?\)$/i;
  const BARE_TIER_RE = /^(.*?)\s+(off|minimal|low|medium|high|extra\s+high|extra|xhigh|max|ultra)\s*$/i;
  const MODEL_ID_TIER_RE = /-(off|minimal|low|medium|high|xhigh|max|ultra)$/i;

  const formatTier = tier => {
    const k = String(tier || '').toLowerCase().trim();
    if (k === 'xhigh' || k === 'extra' || k === 'extra high') return 'XHigh';
    if (k === 'max') return 'Max';
    if (k === 'ultra') return 'Ultra';
    if (k === 'high') return 'High';
    if (k === 'medium') return 'Medium';
    if (k === 'low') return 'Low';
    if (k === 'minimal') return 'Minimal';
    if (k === 'off') return 'Off';
    return tier ? tier.charAt(0).toUpperCase() + tier.slice(1) : 'Standard';
  };
  const tierRank = tier => {
    const idx = TIER_ORDER.indexOf(String(tier || '').toLowerCase().trim());
    return idx === -1 ? 50 : idx;
  };

  const readPickerState = trigger => {
    if (!trigger) return null;
    const key = Object.keys(trigger).find(k => k.startsWith('__reactFiber$'));
    let fiber = key && trigger[key];
    if (!fiber) return null;
    if (fiber.alternate) {
      let root = fiber;
      while (root.return) root = root.return;
      if (root.stateNode?.current && root !== root.stateNode.current) fiber = fiber.alternate;
    }

    let selector = null;
    let legacyProvider = null;
    let convId = '';
    let plannerPref;
    for (let node = fiber; node; node = node.return) {
      const props = node.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      if (!convId && typeof props.conversationId === 'string') convId = props.conversationId;
      const cand = props.value && typeof props.value === 'object' ? props.value : props;
      if (!selector && typeof cand.setSelectedModel === 'function' && cand.selectedModel && Array.isArray(cand.modelOptions)) {
        selector = cand;
      }
      if (selector?.orchestratorPick && plannerPref === undefined && typeof props.value?.getState === 'function') {
        plannerPref = props.value.getState()?.getPrefValue?.('orchestratorModel');
      }
      if (!legacyProvider && typeof props.value?.getModelConfigForConversation === 'function' && typeof props.value?.setModelConfigByLabelForConversation === 'function') {
        legacyProvider = props.value;
      }
    }

    const usable = list => {
      const map = new Map();
      for (const opt of list || []) {
        if (!opt || opt.disabled || opt.isDisabled || opt.isAvailable === false || opt.isHidden) continue;
        if (typeof opt.label !== 'string' || !opt.label.trim()) continue;
        if (!map.has(opt.label)) map.set(opt.label, opt);
      }
      return map;
    };

    const isOrch = opt => /^(gemini-pro-coordinator|gemini-pro-orchestrator(?:-.+)?)$/.test(opt?.modelId || '');

    const buildFamilies = (byLabel, skipOrch) => {
      const famMap = new Map();
      for (const [label, opt] of byLabel) {
        if (skipOrch && isOrch(opt)) continue;
        const mParen = TIER_RE.exec(label);
        const mId = MODEL_ID_TIER_RE.exec(String(opt?.modelId || ''));
        const mBare = !mParen ? BARE_TIER_RE.exec(label) : null;
        const famName = mParen
          ? mParen[1].trim()
          : (mBare && (mId || byLabel.has(`${mBare[1].trim()} (High)`) || byLabel.has(`${mBare[1].trim()} (Medium)`))
            ? mBare[1].trim()
            : label);
        const tier = mParen ? mParen[2].trim() : (mId ? mId[1].trim() : (mBare ? mBare[2].trim() : null));
        if (!famMap.has(famName)) famMap.set(famName, { name: famName, tiers: [] });
        famMap.get(famName).tiers.push({ label, tier, opt });
      }
      for (const fam of famMap.values()) fam.tiers.sort((a, b) => tierRank(a.tier) - tierRank(b.tier));
      return [...famMap.values()];
    };

    if (selector) {
      const byLabel = usable(selector.modelOptions);
      let selected = selector.selectedModel?.label || '';
      if (!byLabel.has(selected)) return null;
      const selectedOpt = byLabel.get(selected);
      const orchRoot = [...byLabel.values()].find(isOrch);
      const pick = selector.orchestratorPick;
      const plannerOpts = Array.isArray(selector.orchestratorPlanners) ? usable(selector.orchestratorPlanners) : new Map();

      let orchestrator = null;
      if (orchRoot && typeof pick?.select === 'function' && plannerOpts.size && !selector.bestOfNConfig?.isBestOfNEnabled) {
        const defaultPlanner = [...plannerOpts.values()].find(o => o.value === plannerPref)
          ?? plannerOpts.get(selector.orchestratorDefaultPlanner?.label);
        const currentPlanner = [...plannerOpts.values()].find(o => o.value === pick.model) ?? defaultPlanner;
        const active = isOrch(selectedOpt);
        const plannerByLabel = new Map();
        for (const o of plannerOpts.values()) plannerByLabel.set(o.label, o);
        if (active && currentPlanner) selected = currentPlanner.label;
        orchestrator = {
          active,
          supported: true,
          canToggleFor(label) { return plannerByLabel.has(label); },
          toggle(currentLabel) {
            if (active) {
              const standalone = byLabel.get(currentLabel);
              if (standalone) return selector.setSelectedModel(standalone);
            } else {
              const target = plannerByLabel.get(currentLabel) || currentPlanner || defaultPlanner;
              if (target) {
                pick.select(target.value === defaultPlanner?.value ? 0 : target.value);
                return selector.setSelectedModel(orchRoot);
              }
            }
          },
          choosePlanner(label) {
            const p = plannerByLabel.get(label);
            if (p) {
              pick.select(p.value === defaultPlanner?.value ? 0 : p.value);
              return selector.setSelectedModel(orchRoot);
            }
          },
        };
      }
      return {
        families: buildFamilies(byLabel, Boolean(orchestrator)),
        selected,
        orchestrator,
        choose(label) {
          if (orchestrator?.active && orchestrator.canToggleFor(label)) return orchestrator.choosePlanner(label);
          const opt = byLabel.get(label);
          if (opt) return selector.setSelectedModel(opt);
        },
      };
    }

    if (legacyProvider && convId) {
      const byLabel = usable(legacyProvider.visibleModelConfigs);
      const selected = legacyProvider.getModelConfigForConversation(convId)?.label || '';
      if (!byLabel.has(selected)) return null;
      return {
        families: buildFamilies(byLabel, false),
        selected,
        orchestrator: null,
        choose(label) { return legacyProvider.setModelConfigByLabelForConversation(label, convId, false); },
      };
    }
    return null;
  };

  let modelPopoverHost = null;
  let modelTriggerRef = null;
  let modelRepositionFn = null;
  let allowNativeMenuUntil = 0;
  let suppressClickUntil = 0;

  const closeModelPopover = (restoreFocus = false) => {
    if (modelPopoverHost) { modelPopoverHost.remove(); modelPopoverHost = null; }
    if (modelRepositionFn) { window.removeEventListener('resize', modelRepositionFn); modelRepositionFn = null; }
    document.removeEventListener('pointerdown', onModelOutsideDown, true);
    document.removeEventListener('keydown', onModelKeyDown, true);
    if (restoreFocus && modelTriggerRef?.isConnected) {
      try { modelTriggerRef.focus(); } catch {}
    }
    modelTriggerRef = null;
  };
  const onModelOutsideDown = ev => {
    if (!modelPopoverHost) return;
    if (ev.target === modelPopoverHost || modelPopoverHost.contains(ev.target)) return;
    if (ev.target instanceof Element && ev.target.closest('button[data-testid="model-selector-trigger"]')) return;
    closeModelPopover(false);
  };
  const onModelKeyDown = ev => { if (ev.key === 'Escape') closeModelPopover(true); };

  const openModelPopover = trigger => {
    if (modelPopoverHost) { closeModelPopover(); return; }
    if (trigger.getAttribute('aria-expanded') === 'true') {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
    let state = readPickerState(trigger);
    if (!state || !state.families.length) return;

    let activeFam = state.families[0];
    let activeIdx = 0;
    for (const fam of state.families) {
      const idx = fam.tiers.findIndex(t => t.label === state.selected);
      if (idx !== -1) { activeFam = fam; activeIdx = idx; break; }
    }
    let previewIdx = activeIdx;
    let listOpen = false;

    const commitChoose = label => {
      state.choose(label);
      if (state.orchestrator?.active && !state.orchestrator.canToggleFor(label)) {
        state.orchestrator.active = false;
      }
      setTimeout(() => {
        if (!modelPopoverHost || disposed) return;
        const fresh = readPickerState(trigger);
        if (fresh && fresh.families.length) {
          state = fresh;
          const m = state.families.find(f => f.name === activeFam.name);
          if (m) {
            activeFam = m;
            activeIdx = Math.min(activeIdx, activeFam.tiers.length - 1);
            previewIdx = Math.min(previewIdx, activeFam.tiers.length - 1);
          }
          render();
        }
      }, 40);
    };

    modelPopoverHost = document.createElement('div');
    modelPopoverHost.id = 'agy-cockpit-model-host';
    modelPopoverHost.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
    const shadow = modelPopoverHost.attachShadow({ mode: 'open' });
    const dark = isDarkTheme();

    const style = document.createElement('style');
    // Two GPU-composited parallax particle layers gliding RIGHTWARDS (-50% -> 0% on a 200% seamless tile)
    style.textContent = `
      ${nativeTokensCss(dark)}
      @keyframes popIn { from { opacity: 0; transform: translateY(4px) scale(0.97); } to { opacity: 1; transform: translateY(0) scale(1); } }
      @keyframes flowRight { from { transform: translate3d(-50%, 0, 0); } to { transform: translate3d(0, 0, 0); } }
      .card {
        position: fixed; width: 280px; pointer-events: auto; border-radius: 6px; padding: 11px 12px 10px;
        font-family: var(--c-font); background: var(--c-surface); border: 1px solid var(--c-border);
        box-shadow: var(--c-shadow); color: var(--c-fg); transform-origin: bottom left;
        animation: popIn 130ms var(--c-ease); user-select: none;
      }
      .top { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 12px; }
      .ic-btn {
        height: 26px; min-width: 26px; padding: 0 7px; border-radius: 4px;
        border: 1px solid var(--c-border); background: var(--c-well); color: var(--c-fg-sec);
        display: inline-flex; align-items: center; justify-content: center; gap: 3px;
        font-family: inherit; font-size: 11px; font-weight: 600; cursor: pointer; flex-shrink: 0;
        transition: background 120ms ease, border-color 120ms ease, color 120ms ease, transform 90ms var(--c-ease);
      }
      .ic-btn:hover:not(.dis) { background: var(--c-hover); color: var(--c-fg); border-color: var(--c-accent-bd); }
      .ic-btn:active:not(.dis) { transform: scale(0.96); }
      .ic-btn.on { background: var(--c-orch-soft); border-color: var(--c-orch-bd); color: var(--c-orch); }
      .ic-btn.dis { opacity: 0.35; cursor: default; }
      .center {
        flex: 1; min-width: 0; border: 0; background: transparent; cursor: pointer;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px;
        padding: 2px 6px; border-radius: 4px; color: inherit;
        transition: background 120ms ease;
      }
      .center:hover { background: var(--c-hover); }
      .tier-row { display: inline-flex; align-items: center; justify-content: center; gap: 2px; font-size: 13px; font-weight: 650; color: var(--c-fg); line-height: 1.2; letter-spacing: -0.01em; }
      .tier-chev { color: var(--c-fg-muted); display: inline-flex; }
      .fam-sub { font-size: 11px; color: var(--c-fg-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: inline-flex; align-items: center; justify-content: center; gap: 4px; max-width: 100%; line-height: 1.2; }
      .fam-bolt { color: var(--c-orch); display: inline-flex; flex-shrink: 0; }

      /* Precision Instrument Fader + GPU-Composited Rightward Particle Flow */
      .slider {
        position: relative; height: 18px; cursor: pointer; touch-action: none;
        display: flex; align-items: center;
      }
      .track-clip {
        position: relative; width: 100%; height: 14px; border-radius: 4px; overflow: hidden;
        background: var(--c-well); border: 1px solid var(--c-border-subtle);
      }
      .fill {
        position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; overflow: hidden;
        background: linear-gradient(90deg, #1d4ed8 0%, #2563eb 54%, #38bdf8 100%);
        transition: width 140ms var(--c-ease), background 180ms ease;
        box-shadow: inset 0 1px 0 rgba(255,255,255,0.22);
      }
      .fill::after {
        content: ""; position: absolute; top: 0; bottom: 0; right: 0; width: 22px; pointer-events: none;
        background: linear-gradient(90deg, transparent, rgba(255,255,255,0.34));
      }
      .fill.fast {
        background: linear-gradient(90deg, #3730a3 0%, #6366f1 52%, #38bdf8 100%);
      }
      .p-layer {
        position: absolute; top: 0; bottom: 0; left: 0; width: 200%; pointer-events: none;
        will-change: transform;
      }
      /* Layer 1: ambient directional flow ribbon + fine micro-particles drifting rightwards */
      .p-layer-1 {
        background-image:
          radial-gradient(ellipse 5.5px 1.0px at 7% 30%, rgba(255,255,255,0.88) 0%, transparent 100%),
          radial-gradient(circle 1.0px at 18% 72%, rgba(186,230,253,0.86) 0%, transparent 100%),
          radial-gradient(ellipse 6.5px 1.1px at 30% 24%, rgba(255,255,255,0.78) 0%, transparent 100%),
          radial-gradient(circle 1.1px at 43% 68%, rgba(224,242,254,0.88) 0%, transparent 100%),
          radial-gradient(ellipse 5.8px 1.0px at 56% 36%, rgba(255,255,255,0.92) 0%, transparent 100%),
          radial-gradient(circle 1.0px at 70% 76%, rgba(186,230,253,0.82) 0%, transparent 100%),
          radial-gradient(ellipse 6.0px 1.0px at 82% 28%, rgba(255,255,255,0.86) 0%, transparent 100%),
          radial-gradient(circle 1.1px at 94% 60%, rgba(224,242,254,0.84) 0%, transparent 100%),
          linear-gradient(90deg, rgba(56,189,248,0) 0%, rgba(56,189,248,0.28) 28%, rgba(129,140,248,0.22) 54%, rgba(56,189,248,0.28) 78%, rgba(56,189,248,0) 100%);
        background-size: 50% 100%;
        background-repeat: repeat-x;
        animation: flowRight 3.1s linear infinite;
      }
      /* Layer 2: faster luminous velocity streaks + crisp sparks flowing rightwards */
      .p-layer-2 {
        background-image:
          radial-gradient(ellipse 7.5px 1.15px at 11% 52%, rgba(255,255,255,0.96) 0%, transparent 100%),
          radial-gradient(circle 1.35px at 26% 34%, rgba(255,255,255,0.94) 0%, transparent 100%),
          radial-gradient(ellipse 8.0px 1.05px at 47% 68%, rgba(224,242,254,0.92) 0%, transparent 100%),
          radial-gradient(circle 1.4px at 63% 40%, rgba(255,255,255,0.96) 0%, transparent 100%),
          radial-gradient(ellipse 7.0px 1.1px at 80% 26%, rgba(186,230,253,0.94) 0%, transparent 100%),
          radial-gradient(circle 1.25px at 93% 64%, rgba(255,255,255,0.90) 0%, transparent 100%);
        background-size: 50% 100%;
        background-repeat: repeat-x;
        animation: flowRight 1.75s linear infinite;
      }
      .fill.fast .p-layer-1 { animation-duration: 1.65s; }
      .fill.fast .p-layer-2 { animation-duration: 0.95s; }
      @media (prefers-reduced-motion: reduce) {
        .p-layer-1, .p-layer-2 { animation: none; }
      }
      .ticks { position: absolute; inset: 0; pointer-events: none; }
      .tick { position: absolute; top: 50%; width: 1.5px; height: 6px; border-radius: 1px; transform: translate(-50%,-50%); background: var(--c-tick); }
      .thumb {
        position: absolute; top: 50%; width: 12px; height: 18px; border-radius: 3px; background: #ffffff;
        border: 1px solid rgba(15,23,42,0.22);
        box-shadow: 0 1px 4px rgba(0,0,0,0.34), 0 0 0 1px rgba(255,255,255,0.18) inset;
        transform: translate(-50%,-50%); pointer-events: none;
        transition: left 140ms var(--c-ease), transform 110ms var(--c-ease);
      }
      .thumb::after {
        content: ""; position: absolute; left: 50%; top: 4px; bottom: 4px; width: 1.5px; border-radius: 1px;
        transform: translateX(-50%); background: rgba(15,23,42,0.30);
      }
      .slider:hover .thumb { transform: translate(-50%,-50%) scale(1.06); }
      .slider.dragging .thumb { transform: translate(-50%,-50%) scale(1.12); transition: transform 90ms var(--c-ease); }
      .slider.dragging .fill { transition: none; }

      /* Mathematically aligned tick labels */
      .labels { position: relative; height: 22px; margin-top: 6px; }
      .tlbl {
        position: absolute; top: 0; border: 0; background: transparent; padding: 2px 5px; border-radius: 4px;
        font-family: inherit; font-size: 11px; color: var(--c-fg-muted); cursor: pointer; white-space: nowrap;
        transition: color 120ms ease, background 120ms ease;
      }
      .tlbl:hover { color: var(--c-fg); background: var(--c-hover); }
      .tlbl.on { color: var(--c-fg); font-weight: 600; background: var(--c-well); }
      .list {
        margin-top: 8px; padding-top: 7px; border-top: 1px solid var(--c-border-subtle);
        max-height: 210px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px;
      }
      .fitem {
        display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%;
        border: 0; background: transparent; color: inherit; border-radius: 4px; padding: 5px 7px;
        font-family: inherit; font-size: 12px; cursor: pointer; text-align: left;
        transition: background 100ms ease;
      }
      .fitem:hover { background: var(--c-hover); }
      .fitem.on { background: var(--c-accent-soft); color: var(--c-fg); font-weight: 600; }
      .fleft { display: flex; align-items: center; gap: 7px; min-width: 0; }
      .dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
      .fname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .fcnt { font-size: 10.5px; color: var(--c-fg-muted); flex-shrink: 0; font-variant-numeric: tabular-nums; }
      .nlink {
        margin-top: 5px; padding: 6px 6px 2px; border: 0; border-top: 1px solid var(--c-border-subtle);
        background: transparent; color: var(--c-fg-muted); font-family: inherit; font-size: 11px;
        cursor: pointer; width: 100%; text-align: center;
      }
      .nlink:hover { color: var(--c-fg); }
    `;

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Model and thinking effort selector');

    const setPos = (fillEl, thumbEl, ratio) => {
      const r = Math.max(0, Math.min(1, ratio));
      fillEl.style.width = `calc(8px + (100% - 16px) * ${r})`;
      thumbEl.style.left = `calc(8px + (100% - 16px) * ${r})`;
    };

    const reposition = () => {
      const tr = trigger.getBoundingClientRect();
      const ib = trigger.closest('[data-testid="agent-input-box"]') || document.querySelector('[data-testid="agent-input-box"]');
      const ir = ib?.getBoundingClientRect();
      const cr = card.getBoundingClientRect();
      const anchorTop = ir && ir.height > 0 ? Math.min(tr.top, ir.top) : tr.top;
      const prefLeft = ir && ir.width > 0 ? Math.max(ir.left + 4, tr.left - 8) : tr.left;
      card.style.left = `${Math.round(Math.max(10, Math.min(window.innerWidth - cr.width - 10, prefLeft)))}px`;
      card.style.top = `${Math.round(Math.max(10, anchorTop - cr.height - 8))}px`;
    };

    // Mount Effort Card skeleton ONCE so rightward particle layers NEVER reset phase on tier change!
    const top = document.createElement('div');
    top.className = 'top';
    const bolt = document.createElement('button');
    bolt.type = 'button';
    bolt.innerHTML = `${svgIcon('bolt', 11)}<span>2x</span>`;
    const center = document.createElement('button');
    center.type = 'button';
    center.className = 'center';
    center.title = 'Switch model family';
    const titleEl = document.createElement('div');
    titleEl.className = 'tier-row';
    const tierTxtEl = document.createElement('span');
    const tierChevEl = document.createElement('span');
    tierChevEl.className = 'tier-chev';
    titleEl.append(tierTxtEl, tierChevEl);
    const subEl = document.createElement('div');
    subEl.className = 'fam-sub';
    center.append(titleEl, subEl);
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'ic-btn';
    reset.setAttribute('aria-label', 'Reset effort to default');
    reset.title = 'Reset effort to default';
    reset.innerHTML = svgIcon('reset', 12);
    top.append(bolt, center, reset);

    const slider = document.createElement('div');
    slider.className = 'slider';
    slider.tabIndex = 0;
    slider.setAttribute('role', 'slider');
    slider.setAttribute('aria-label', 'Thinking effort');
    const trackClip = document.createElement('div');
    trackClip.className = 'track-clip';
    const fill = document.createElement('div');
    fill.className = 'fill';
    const p1 = document.createElement('div');
    p1.className = 'p-layer p-layer-1';
    const p2 = document.createElement('div');
    p2.className = 'p-layer p-layer-2';
    fill.append(p1, p2);
    const ticks = document.createElement('div');
    ticks.className = 'ticks';
    trackClip.append(fill, ticks);
    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    slider.append(trackClip, thumb);

    const labelsRow = document.createElement('div');
    labelsRow.className = 'labels';
    const listWrap = document.createElement('div');
    listWrap.className = 'list';
    listWrap.style.display = 'none';

    card.append(top, slider, labelsRow, listWrap);

    let lastTierSig = '';
    let drag = false;

    const ratioFromX = cx => {
      const r = slider.getBoundingClientRect();
      return Math.max(0, Math.min(1, (cx - r.left - 8) / Math.max(1, r.width - 16)));
    };

    const highlightTierUi = idx => {
      const tiers = activeFam.tiers;
      const curTier = tiers[idx] || tiers[0];
      const lbl = formatTier(curTier.tier);
      tierTxtEl.textContent = lbl;
      slider.setAttribute('aria-valuenow', String(idx));
      slider.setAttribute('aria-valuetext', lbl);
      const btns = labelsRow.children;
      for (let i = 0; i < btns.length; i++) btns[i].classList.toggle('on', i === idx);
    };

    const render = () => {
      const tiers = activeFam.tiers;
      const curTier = tiers[previewIdx] || tiers[0];
      const count = tiers.length;
      const ratio = count <= 1 ? 1 : previewIdx / (count - 1);
      const orch = state.orchestrator;
      const orchSupported = Boolean(orch?.supported && orch.canToggleFor(curTier.label));
      const orchActive = Boolean(orch?.active);

      bolt.className = 'ic-btn' + (orchActive ? ' on' : '') + (!orchSupported && !orchActive ? ' dis' : '');
      bolt.setAttribute('aria-pressed', orchActive ? 'true' : 'false');
      bolt.title = orchActive
        ? '2x Orchestrator active (click for direct model)'
        : orchSupported
          ? 'Enable 2x Orchestrator mode'
          : '2x Orchestrator unavailable for this model';
      bolt.onclick = () => {
        if (!orchSupported && !orchActive) return;
        orch.toggle(curTier.label);
        closeModelPopover(true);
        showToast(orchActive ? '2x Orchestrator disabled' : '2x Orchestrator enabled');
      };

      center.setAttribute('aria-expanded', listOpen ? 'true' : 'false');
      tierChevEl.innerHTML = svgIcon(listOpen ? 'chevD' : 'chevR', 11);
      subEl.innerHTML = `${orchActive ? `<span class="fam-bolt">${svgIcon('bolt', 10)}</span>` : ''}<span>${esc(activeFam.name)}</span>`;
      center.onclick = () => { listOpen = !listOpen; render(); reposition(); };

      reset.onclick = () => {
        const defIdx = Math.max(0, tiers.findIndex(t => /^(high|medium)$/i.test(t.tier || '')));
        previewIdx = defIdx; activeIdx = defIdx;
        commitChoose(tiers[defIdx].label);
        render();
      };

      fill.classList.toggle('fast', orchActive);
      slider.setAttribute('aria-valuemin', '0');
      slider.setAttribute('aria-valuemax', String(Math.max(0, count - 1)));
      if (!drag) setPos(fill, thumb, ratio);

      // Rebuild ticks & tier labels ONLY when the model family's tier set changes
      const tSig = `${activeFam.name}:${tiers.map(t => t.label).join('|')}`;
      if (tSig !== lastTierSig) {
        lastTierSig = tSig;
        ticks.innerHTML = '';
        if (count > 1) {
          for (let i = 0; i < count; i++) {
            const d = document.createElement('span');
            d.className = 'tick';
            d.style.left = `calc(8px + (100% - 16px) * ${i / (count - 1)})`;
            ticks.appendChild(d);
          }
        }
        labelsRow.innerHTML = '';
        labelsRow.style.display = count > 1 ? 'block' : 'none';
        if (count > 1) {
          tiers.forEach((t, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'tlbl';
            b.textContent = formatTier(t.tier);
            if (i === 0) {
              b.style.left = '0';
            } else if (i === count - 1) {
              b.style.right = '0';
            } else {
              b.style.left = `calc(8px + (100% - 16px) * ${i / (count - 1)})`;
              b.style.transform = 'translateX(-50%)';
            }
            b.onclick = () => { previewIdx = i; activeIdx = i; commitChoose(tiers[i].label); render(); };
            labelsRow.appendChild(b);
          });
        }
      }
      highlightTierUi(previewIdx);

      // Smooth 1:1 pointer tracking during drag + snap on release
      slider.onpointerdown = ev => {
        if (count <= 1) return;
        drag = true;
        slider.classList.add('dragging');
        slider.setPointerCapture(ev.pointerId);
        const r = ratioFromX(ev.clientX);
        setPos(fill, thumb, r);
        previewIdx = Math.round(r * (count - 1));
        highlightTierUi(previewIdx);
      };
      slider.onpointermove = ev => {
        if (!drag || count <= 1) return;
        const r = ratioFromX(ev.clientX);
        setPos(fill, thumb, r);
        const ni = Math.round(r * (count - 1));
        if (ni !== previewIdx) { previewIdx = ni; highlightTierUi(previewIdx); }
      };
      const endDrag = (ev, commit) => {
        if (!drag) return;
        drag = false;
        slider.classList.remove('dragging');
        try { slider.releasePointerCapture(ev.pointerId); } catch {}
        if (commit) { activeIdx = previewIdx; commitChoose(tiers[activeIdx].label); }
        else { previewIdx = activeIdx; }
        render();
      };
      slider.onpointerup = ev => endDrag(ev, true);
      slider.onpointercancel = ev => endDrag(ev, false);
      slider.onkeydown = ev => {
        if (count <= 1) return;
        let next = previewIdx;
        if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') next = Math.max(0, previewIdx - 1);
        else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') next = Math.min(count - 1, previewIdx + 1);
        else if (ev.key === 'Home') next = 0;
        else if (ev.key === 'End') next = count - 1;
        else return;
        ev.preventDefault();
        if (next !== previewIdx) { previewIdx = next; activeIdx = next; commitChoose(tiers[next].label); render(); }
      };

      listWrap.style.display = listOpen ? 'flex' : 'none';
      if (listOpen) {
        listWrap.innerHTML = '';
        for (const fam of state.families) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'fitem' + (fam.name === activeFam.name ? ' on' : '');
          item.innerHTML = `<span class="fleft"><span class="dot" style="background:${modelColor(fam.name)}"></span><span class="fname">${esc(fam.name)}</span></span><span class="fcnt">${fam.tiers.length > 1 ? `${fam.tiers.length} tiers` : '1 tier'}</span>`;
          item.onclick = () => {
            const want = String(curTier.tier || '').toLowerCase();
            let ni = fam.tiers.findIndex(t => String(t.tier || '').toLowerCase() === want);
            if (ni === -1) ni = Math.max(0, fam.tiers.findIndex(t => /high|medium/i.test(t.tier || '')));
            activeFam = fam; activeIdx = ni; previewIdx = ni;
            commitChoose(fam.tiers[ni].label);
            listOpen = false; render(); reposition();
          };
          listWrap.appendChild(item);
        }
        const nat = document.createElement('button');
        nat.type = 'button';
        nat.className = 'nlink';
        nat.textContent = 'Open native menu (Shift + click)';
        nat.onclick = () => { closeModelPopover(false); allowNativeMenuUntil = Date.now() + 800; trigger.click(); };
        listWrap.appendChild(nat);
      }
    };

    modelTriggerRef = trigger;
    modelRepositionFn = reposition;
    shadow.append(style, card);
    document.documentElement.appendChild(modelPopoverHost);
    render();
    reposition();
    window.addEventListener('resize', reposition, { passive: true });
    document.addEventListener('pointerdown', onModelOutsideDown, true);
    document.addEventListener('keydown', onModelKeyDown, true);
  };

  const findModelTrigger = ev => {
    if (disposed || settings.modelPickerEnabled === false || ev.shiftKey) return null;
    if (Date.now() < allowNativeMenuUntil) return null;
    const t = ev.target instanceof Element ? ev.target : ev.target?.parentElement;
    const trigger = t?.closest?.('button[data-testid="model-selector-trigger"]');
    if (!trigger) return null;
    const st = readPickerState(trigger);
    return st && st.families.length ? trigger : null;
  };
  const stopEv = ev => { ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation(); };
  const onTrigDown = ev => { if (ev.button !== 0) return; const tr = findModelTrigger(ev); if (!tr) return; stopEv(ev); suppressClickUntil = Date.now() + 600; openModelPopover(tr); };
  const onTrigMouse = ev => { if (ev.button !== 0) return; if (findModelTrigger(ev)) stopEv(ev); };
  const onTrigClick = ev => { const tr = findModelTrigger(ev); if (!tr) return; stopEv(ev); if (Date.now() > suppressClickUntil) openModelPopover(tr); };
  const onTrigKey = ev => { if (!['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(ev.key)) return; const tr = findModelTrigger(ev); if (!tr) return; stopEv(ev); openModelPopover(tr); };

  window.addEventListener('pointerdown', onTrigDown, true);
  window.addEventListener('mousedown', onTrigMouse, true);
  window.addEventListener('mouseup', onTrigMouse, true);
  window.addEventListener('click', onTrigClick, true);
  window.addEventListener('keydown', onTrigKey, true);

  // =========================================================================
  // FEATURE 2: Subagent-Safe Auto-Compact Engine
  // =========================================================================
  let oneShotCompact = false;
  let oneShotConvId = '';
  let autoCompactTimer = null;
  let autoCompactKind = '';
  let compactSubmitting = false;
  const lastCompactByConv = new Map();

  const readComposerControl = () => {
    const ib = document.querySelector('[data-testid="agent-input-box"]');
    if (!ib) return null;
    const fk = Object.keys(ib).find(k => k.startsWith('__reactFiber$'));
    let f = fk && ib[fk];
    if (f?.alternate) {
      let root = f;
      while (root.return) root = root.return;
      if (root.stateNode?.current && root !== root.stateNode.current) f = f.alternate;
    }
    let propsFound = null;
    for (let i = 0; f && i < 16; f = f.return, i++) {
      const p = f.memoizedProps;
      if (p && typeof p === 'object' && typeof p.handleSubmit === 'function') { propsFound = p; break; }
    }
    const isRunning = Boolean(propsFound?.isRunning) || Boolean(document.querySelector('button[data-testid="input-cancel-button"]'));

    let queuedCount = 0;
    let hasQueuedCompact = false;
    const qCard = ib.querySelector('[data-testid="queued-messages-card"]') || document.querySelector('[data-testid="queued-messages-card"]');
    if (qCard) {
      try {
        const qfk = Object.keys(qCard).find(k => k.startsWith('__reactFiber$'));
        let qf = qfk && qCard[qfk];
        if (qf?.alternate) {
          let qr = qf; while (qr.return) qr = qr.return;
          if (qr.stateNode?.current && qr !== qr.stateNode.current) qf = qf.alternate;
        }
        const seen = [];
        for (let i = 0; qf && i < 10; qf = qf.return, i++) {
          const qp = qf.memoizedProps;
          if (Array.isArray(qp?.queuedUserInputs) && qp.queuedUserInputs.length) {
            queuedCount = Math.max(queuedCount, qp.queuedUserInputs.length);
            seen.push(...qp.queuedUserInputs);
          }
          if (Array.isArray(qp?.pendingUserInputs) && qp.pendingUserInputs.length) {
            queuedCount = Math.max(queuedCount, qp.pendingUserInputs.length);
            seen.push(...qp.pendingUserInputs);
          }
        }
        for (const item of seen) {
          if (inspectQueuedItemIsCompactFn(item)) { hasQueuedCompact = true; break; }
        }
        if (qCard.offsetWidth > 0 && qCard.offsetHeight > 0) {
          if (queuedCount === 0 && qCard.querySelector('[data-testid="queued-decorators"], [data-testid="queued-messages-status"]')) queuedCount = 1;
          if (!hasQueuedCompact && /\/compact(?:\s|$)/i.test(qCard.textContent || '')) hasQueuedCompact = true;
        }
      } catch {}
    }

    let hasActiveBackgroundWork = false;
    try {
      const convView = document.querySelector('[data-testid="conversation-view"]');
      const spinners = convView?.querySelectorAll('[data-testid="status-loading-spinner"], [data-testid*="subagent"] .animate-spin, [data-testid*="background-task"] .animate-spin');
      if (spinners && spinners.length) {
        for (const sp of spinners) {
          if (!sp.closest('[id^="agy-cockpit-"]') && sp.offsetWidth > 0 && sp.offsetHeight > 0) {
            hasActiveBackgroundWork = true; break;
          }
        }
      }
      if (!hasActiveBackgroundWork) {
        const activeRow = document.querySelector('[data-testid="conversation-row-sidebar"][data-selected="true"], [data-testid="conversation-row-sidebar"][data-active="true"], [data-testid="conversation-row-sidebar"][aria-current="page"]');
        const rowSp = activeRow?.querySelector('[data-testid="status-loading-spinner"]');
        if (rowSp && rowSp.offsetWidth > 0 && rowSp.offsetHeight > 0) hasActiveBackgroundWork = true;
      }
    } catch {}

    return { ib, props: propsFound, isRunning, queuedCount, hasQueuedCompact, hasActiveBackgroundWork };
  };

  const isBusy = ctrl => Boolean(ctrl && (ctrl.isRunning || ctrl.hasActiveBackgroundWork || ctrl.queuedCount > 0));
  let wasBusy = isBusy(readComposerControl());
  let lastObservedConv = null;

  const triggerCompact = async ({ auto = false } = {}) => {
    if (compactSubmitting) return false;
    const ctrl = readComposerControl();
    if (!ctrl) { if (!auto) showToast('Active conversation input not found', true); return false; }
    if (ctrl.hasQueuedCompact) { if (!auto) showToast('/compact is already queued'); return false; }
    if (auto && isBusy(ctrl)) return false;

    if (ctrl.isRunning) {
      if (!auto) {
        if (oneShotCompact) {
          oneShotCompact = false; oneShotConvId = '';
          showToast('Cancelled queued /compact');
        } else {
          oneShotCompact = true; oneShotConvId = readConversationId() || '';
          showToast('Queued /compact for when this turn finishes');
        }
        syncSidebarDock(true);
        syncComposerPill();
      }
      return false;
    }

    const convId = readConversationId() || live?.context?.conversationId || 'current';
    const prevRec = lastCompactByConv.get(convId);
    const nextRec = {
      at: Date.now(),
      reqCount: live?.context?.requestCount || 0,
      completedCompactCount: Number(live?.context?.completedCompactCount || 0),
    };

    const p = ctrl.props;
    const compactDef = Array.isArray(p?.slashCommandItems)
      ? p.slashCommandItems.find(x => x?.info?.name === 'compact' || x?.title === 'compact')
      : null;

    if (typeof p?.handleSubmit === 'function' && compactDef?.info) {
      compactSubmitting = true;
      lastCompactByConv.set(convId, nextRec);
      oneShotCompact = false; oneShotConvId = '';
      try {
        const chunk = {
          $typeName: 'exa.codeium_common_pb.TextOrScopeItem',
          chunk: {
            case: 'item',
            value: {
              $typeName: 'exa.codeium_common_pb.ContextScopeItem',
              scopeItem: {
                case: 'slashCommand',
                value: {
                  $typeName: 'exa.codeium_common_pb.SlashCommandScopeItem',
                  info: compactDef.info,
                  argumentValues: {},
                },
              },
            },
          },
        };
        await p.handleSubmit([chunk], [], () => {});
        const pct = Math.round(live?.context?.contextPct || 0);
        showToast(auto ? `Context reached ${pct}% — ran /compact` : 'Compacting context');
        syncSidebarDock(true);
        syncComposerPill();
        setTimeout(() => { if (!disposed) invokeSidecar({ action: 'refreshLive' }); }, 1800);
        setTimeout(() => { if (!disposed) invokeSidecar({ action: 'refreshLive' }); }, 4200);
        return true;
      } catch {
        if (prevRec) lastCompactByConv.set(convId, prevRec); else lastCompactByConv.delete(convId);
      } finally { compactSubmitting = false; }
    }

    const editor = ctrl.ib.querySelector('[contenteditable="true"]');
    if (editor && !(editor.textContent || '').trim()) {
      compactSubmitting = true;
      lastCompactByConv.set(convId, nextRec);
      oneShotCompact = false; oneShotConvId = '';
      try {
        editor.focus();
        document.execCommand('insertText', false, '/compact');
        await new Promise(r => setTimeout(r, 120));
        const sendBtn = ctrl.ib.querySelector('button[data-testid="send-button"]');
        if (sendBtn && !sendBtn.disabled) sendBtn.click();
        else editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        showToast(auto ? 'Auto-compacting context' : 'Compacting context');
        syncSidebarDock(true);
        syncComposerPill();
        setTimeout(() => { if (!disposed) invokeSidecar({ action: 'refreshLive' }); }, 1800);
        return true;
      } catch {
        if (prevRec) lastCompactByConv.set(convId, prevRec); else lastCompactByConv.delete(convId);
      } finally { compactSubmitting = false; }
    }

    if (!auto) showToast('Clear the composer draft or run /compact manually', true);
    return false;
  };

  const checkAutoCompact = () => {
    if (disposed) return;
    const ctrl = readComposerControl();
    if (!ctrl) return;
    const cid = readConversationId() || '';
    const busyNow = isBusy(ctrl);
    if (lastObservedConv === null) { lastObservedConv = cid; wasBusy = busyNow; return; }
    if (cid !== lastObservedConv) { lastObservedConv = cid; wasBusy = busyNow; return; }
    const justFinished = wasBusy && !busyNow;
    wasBusy = busyNow;

    if (busyNow) {
      if (autoCompactTimer) { clearTimeout(autoCompactTimer); autoCompactTimer = null; autoCompactKind = ''; }
      return;
    }

    if (oneShotCompact) {
      if (oneShotConvId && cid && oneShotConvId !== cid) {
        oneShotCompact = false; oneShotConvId = ''; syncSidebarDock(true); return;
      }
      if (autoCompactTimer && autoCompactKind === 'oneshot') return;
      if (autoCompactTimer) clearTimeout(autoCompactTimer);
      autoCompactKind = 'oneshot';
      autoCompactTimer = setTimeout(() => {
        autoCompactTimer = null; autoCompactKind = '';
        if (disposed || !oneShotCompact) return;
        const latest = readComposerControl();
        if (!latest || isBusy(latest) || latest.hasQueuedCompact) return;
        void triggerCompact({ auto: false });
      }, 900);
      return;
    }

    if (!justFinished) return;
    invokeSidecar({ action: 'refreshLive' });
    setTimeout(() => { if (!disposed) invokeSidecar({ action: 'refreshLive' }); }, 1400);

    if (settings.autoCompactModuleEnabled === false || !settings.autoCompactEnabled) return;
    if (autoCompactTimer) clearTimeout(autoCompactTimer);
    autoCompactKind = 'auto';
    autoCompactTimer = setTimeout(() => {
      autoCompactTimer = null; autoCompactKind = '';
      if (disposed || settings.autoCompactModuleEnabled === false || !settings.autoCompactEnabled) return;
      const latestCtrl = readComposerControl();
      const activeCid = readConversationId() || '';
      const ctx = live?.context;
      const key = activeCid || ctx?.conversationId || 'current';
      const guard = evaluateAutoCompactGuardFn({
        threshold: Number(settings.autoCompactThreshold ?? 80),
        context: ctx,
        control: latestCtrl,
        prevRecord: lastCompactByConv.get(key) || null,
        activeConversationId: activeCid,
        now: Date.now(),
      });
      if (guard.allow) void triggerCompact({ auto: true });
    }, 1800);
  };

  // =========================================================================
  // FEATURE 2B: Native Sidebar Quota & Context Dock (Mount Once, Patch In-Place)
  // =========================================================================
  let dockHost = null;
  let dockRefs = null;
  let dockThemeKey = '';
  let dockDragging = false;
  let dockPoolIdx = null;
  let lastQuotaHtmlSig = '';

  const pushSetting = patch => {
    const rev = ++localRev;
    settings = { ...settings, ...patch };
    syncSidebarDock(true);
    syncComposerPill();
    syncMonitorNav();
    syncThoughtCard();
    syncSidebarRules();
    invokeSidecar({ action: 'updateSettings', patch, clientRev: rev });
  };

  const mountDockSkeleton = (shadow, dark) => {
    shadow.innerHTML = `
      <style>
        ${nativeTokensCss(dark)}
        .dock {
          border-radius: 6px; padding: 9px 10px; background: var(--c-well); border: 1px solid var(--c-border-subtle);
          color: var(--c-fg); font-family: var(--c-font); font-size: 11px;
        }
        .dock.mini { padding: 6px 9px; display: flex; align-items: center; justify-content: space-between; gap: 6px; cursor: pointer; }
        .dock.mini:hover { background: var(--c-hover); }
        .hd { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
        .hl { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; color: var(--c-fg-sec); min-width: 0; }
        .hr { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
        .pct { font-weight: 650; font-variant-numeric: tabular-nums; color: var(--c-fg); }
        .muted { color: var(--c-fg-muted); font-variant-numeric: tabular-nums; font-size: 10.5px; }
        .fold {
          border: 0; background: transparent; color: var(--c-fg-muted); cursor: pointer; padding: 2px;
          border-radius: 4px; display: inline-flex; align-items: center;
        }
        .fold:hover { color: var(--c-fg); background: var(--c-hover); }
        .meter { position: relative; height: 14px; display: flex; align-items: center; margin: 5px 0 6px; }
        .track { width: 100%; height: 4px; border-radius: 2px; background: var(--c-border); overflow: hidden; }
        .fill { height: 100%; border-radius: 2px; transition: width 160ms var(--c-ease); background: var(--c-accent); }
        .marker { position: absolute; top: 2px; width: 1.5px; height: 10px; border-radius: 1px; background: var(--c-warn); pointer-events: none; transform: translateX(-50%); }
        .rng { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: ew-resize; margin: 0; }
        .acts { display: flex; gap: 5px; margin-bottom: 7px; }
        .btn {
          flex: 1; height: 24px; border-radius: 4px; border: 1px solid var(--c-border); cursor: pointer;
          background: var(--c-surface); color: var(--c-fg-sec); font-family: inherit; font-size: 11px; font-weight: 500;
          padding: 0 7px; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
          transition: background 120ms ease, border-color 120ms ease, color 120ms ease, transform 90ms var(--c-ease);
        }
        .btn:hover { background: var(--c-hover); color: var(--c-fg); border-color: var(--c-accent-bd); }
        .btn:active { transform: scale(0.97); }
        .btn.on { background: var(--c-accent-soft); border-color: var(--c-accent-bd); color: var(--c-accent); font-weight: 600; }
        .spd {
          display: flex; align-items: center; justify-content: space-between; padding: 4px 0 2px;
        }
        .spd-v { font-weight: 650; font-variant-numeric: tabular-nums; font-size: 11px; }
        .div { height: 1px; background: var(--c-border-subtle); margin: 6px 0; }
        .qtabs { display: inline-flex; gap: 2px; }
        .qtab {
          border: 0; background: transparent; color: var(--c-fg-muted); font-family: inherit; font-size: 10px; font-weight: 500;
          padding: 1px 6px; border-radius: 4px; cursor: pointer;
        }
        .qtab:hover { color: var(--c-fg); }
        .qtab.on { background: var(--c-surface); color: var(--c-fg); font-weight: 600; border: 1px solid var(--c-border); }
        .qrow { margin-top: 8px; }
        .qtop { display: flex; justify-content: space-between; align-items: center; font-size: 10.5px; margin-bottom: 3px; color: var(--c-fg-sec); }
        .qpct { font-weight: 600; color: var(--c-fg); font-variant-numeric: tabular-nums; }
        .qbar { height: 3px; border-radius: 1.5px; background: var(--c-border); overflow: hidden; }
        .qfill { height: 100%; border-radius: 1.5px; transition: width 180ms var(--c-ease); }
        .hide { display: none !important; }
      </style>
      <div class="dock mini hide" id="miniBar" role="button" tabindex="0" aria-label="Expand quota and context dock">
        <span class="hl"><span class="pct" id="mPct">0%</span><span class="muted" id="mSpd">—</span></span>
        <span class="hr"><span class="muted" id="mQuota"></span><span class="fold">${svgIcon('chevU', 12)}</span></span>
      </div>
      <div class="dock" id="fullCard">
        <div class="hd">
          <span class="hl"><span>Context</span><span class="pct" id="fPct">0%</span></span>
          <span class="hr"><span class="muted" id="fTok">0</span><button type="button" class="fold" id="fFold" aria-label="Collapse dock" title="Collapse">${svgIcon('chevD', 12)}</button></span>
        </div>
        <div id="cmpSection">
          <div class="meter" title="Drag to adjust Auto-Compact threshold (40%–95%)">
            <div class="track"><div class="fill" id="fFill" style="width:0%"></div></div>
            <div class="marker" id="fMark" style="left:80%"></div>
            <input type="range" class="rng" id="fRng" min="40" max="95" step="1" value="80" aria-label="Auto-Compact threshold percentage" />
          </div>
          <div class="acts">
            <button type="button" class="btn" id="fCompact">${svgIcon('compact', 11)}<span id="fCompactLbl">Compact</span></button>
            <button type="button" class="btn" id="fAuto">Auto: Off</button>
          </div>
        </div>
        <div class="spd">
          <span class="muted">Decode speed</span>
          <span class="spd-v" id="fSpd">—</span>
        </div>
        <div class="div"></div>
        <div class="hd">
          <span class="hl" style="font-size:10.5px;">Quota</span>
          <span class="qtabs" id="fQTabs"></span>
        </div>
        <div id="fQRows"></div>
      </div>
    `;

    const refs = {
      miniBar: shadow.getElementById('miniBar'),
      fullCard: shadow.getElementById('fullCard'),
      mPct: shadow.getElementById('mPct'),
      mSpd: shadow.getElementById('mSpd'),
      mQuota: shadow.getElementById('mQuota'),
      fPct: shadow.getElementById('fPct'),
      fTok: shadow.getElementById('fTok'),
      cmpSection: shadow.getElementById('cmpSection'),
      fFill: shadow.getElementById('fFill'),
      fMark: shadow.getElementById('fMark'),
      fRng: shadow.getElementById('fRng'),
      fCompact: shadow.getElementById('fCompact'),
      fCompactLbl: shadow.getElementById('fCompactLbl'),
      fAuto: shadow.getElementById('fAuto'),
      fSpd: shadow.getElementById('fSpd'),
      fQTabs: shadow.getElementById('fQTabs'),
      fQRows: shadow.getElementById('fQRows'),
    };

    shadow.getElementById('fFold').onclick = () => pushSetting({ sidebarDockCollapsed: true });
    refs.miniBar.onclick = () => pushSetting({ sidebarDockCollapsed: false });
    refs.miniBar.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pushSetting({ sidebarDockCollapsed: false }); } };
    refs.fCompact.onclick = () => void triggerCompact({ auto: false });
    refs.fAuto.onclick = () => pushSetting({ autoCompactEnabled: !settings.autoCompactEnabled });

    refs.fRng.onpointerdown = () => { dockDragging = true; };
    refs.fRng.onpointerup = () => { dockDragging = false; };
    refs.fRng.onpointercancel = () => { dockDragging = false; };
    refs.fRng.oninput = () => {
      const v = Math.max(40, Math.min(95, Math.round(Number(refs.fRng.value))));
      localRev++;
      refs.fMark.style.left = `${v}%`;
      const pct = Math.min(100, Math.round(live?.context?.contextPct || 0));
      refs.fFill.style.background = pct > v ? 'var(--c-warn)' : 'var(--c-accent)';
      if (settings.autoCompactEnabled) refs.fAuto.textContent = `Auto ${v}%`;
      settings = { ...settings, autoCompactThreshold: v };
    };
    refs.fRng.onchange = () => {
      dockDragging = false;
      const v = Math.max(40, Math.min(95, Math.round(Number(refs.fRng.value))));
      pushSetting({ autoCompactThreshold: v, ...(settings.autoCompactEnabled ? {} : { autoCompactEnabled: true }) });
      showToast(`Auto-Compact threshold set to ${v}%`);
    };

    lastQuotaHtmlSig = '';
    return refs;
  };

  const syncSidebarDock = (force = false) => {
    if (disposed || settings.sidebarDockEnabled === false) {
      dockHost?.remove(); dockHost = null; dockRefs = null; dockThemeKey = ''; return;
    }
    if (dockDragging && !force) return;

    const settingsBtn = document.querySelector('button[data-testid="settings-button"]');
    const footerWrap = settingsBtn?.parentElement;
    const sidebarCol = footerWrap?.parentElement;
    if (!sidebarCol || !footerWrap) return;
    const prev = footerWrap.previousElementSibling;
    const anchor = prev && prev !== dockHost && prev.childElementCount === 0 && String(prev.className || '').includes('h-px') ? prev : footerWrap;

    if (!dockHost || !dockHost.isConnected || dockHost.parentElement !== sidebarCol || dockHost.nextElementSibling !== anchor) {
      dockHost?.remove();
      dockHost = document.createElement('div');
      dockHost.id = 'agy-cockpit-dock';
      dockHost.style.cssText = 'flex-shrink:0;width:100%;padding:4px 8px 6px;box-sizing:border-box;min-width:0;';
      dockHost.attachShadow({ mode: 'open' });
      sidebarCol.insertBefore(dockHost, anchor);
      dockThemeKey = '';
      dockRefs = null;
    }

    const dark = isDarkTheme();
    const tk = dark ? 'd' : 'l';
    if (tk !== dockThemeKey || !dockRefs) {
      dockThemeKey = tk;
      dockRefs = mountDockSkeleton(dockHost.shadowRoot, dark);
    }

    const collapsed = Boolean(settings.sidebarDockCollapsed);
    dockRefs.miniBar.classList.toggle('hide', !collapsed);
    dockRefs.fullCard.classList.toggle('hide', collapsed);

    const ctx = live?.context || {};
    const pct = Math.min(100, Math.round(ctx.contextPct || 0));
    const thresh = Math.round(Number(settings.autoCompactThreshold ?? 80));
    const spd = typeof ctx.speedTokPerSec === 'number' && ctx.speedTokPerSec > 0 ? ctx.speedTokPerSec : null;
    const spdTxt = spd !== null ? `${spd} tok/s` : '—';
    const spdColor = spd === null ? 'var(--c-fg-muted)' : spd >= 60 ? 'var(--c-ok)' : spd >= 25 ? 'var(--c-fg)' : 'var(--c-warn)';

    const groups = collectQuotas(live?.quotas);
    let pIdx = 0;
    if (groups.length > 1) {
      if (dockPoolIdx !== null && dockPoolIdx < groups.length) pIdx = dockPoolIdx;
      else if (/claude|gpt/i.test(ctx.modelName || '')) {
        const fi = groups.findIndex(g => /claude|gpt|3p/i.test(g.name));
        if (fi !== -1) pIdx = fi;
      }
    }
    const activeGroup = groups[pIdx] || null;

    if (collapsed) {
      dockRefs.mPct.textContent = `${pct}%`;
      dockRefs.mSpd.textContent = spdTxt;
      dockRefs.mSpd.style.color = spdColor;
      const w0 = activeGroup?.windows?.[0];
      dockRefs.mQuota.textContent = w0 ? `${w0.label} ${w0.pct}%` : '';
      return;
    }

    dockRefs.fPct.textContent = ctx.compacted ? `${pct}% · compacted` : `${pct}%`;
    dockRefs.fTok.textContent = `${fmtTok(ctx.usedContext || 0)} / ${fmtTok(ctx.maxContext || 200000)}`;
    dockRefs.cmpSection.classList.toggle('hide', settings.autoCompactModuleEnabled === false);
    dockRefs.fFill.style.width = `${pct}%`;
    dockRefs.fFill.style.background = pct > thresh ? 'var(--c-warn)' : 'var(--c-accent)';
    dockRefs.fMark.style.left = `${thresh}%`;
    if (Number(dockRefs.fRng.value) !== thresh) dockRefs.fRng.value = String(thresh);
    dockRefs.fCompactLbl.textContent = oneShotCompact ? 'Queued' : 'Compact';
    dockRefs.fCompact.classList.toggle('on', oneShotCompact);
    const autoOn = Boolean(settings.autoCompactEnabled);
    dockRefs.fAuto.textContent = autoOn ? `Auto ${thresh}%` : 'Auto: Off';
    dockRefs.fAuto.classList.toggle('on', autoOn);
    dockRefs.fSpd.textContent = spdTxt;
    dockRefs.fSpd.style.color = spdColor;

    const qSig = `${pIdx}|${groups.length}|${activeGroup ? activeGroup.windows.map(w => `${w.label}:${w.pct}:${fmtReset(w.resetTime)}`).join(';') : 'none'}`;
    if (qSig !== lastQuotaHtmlSig) {
      lastQuotaHtmlSig = qSig;
      if (groups.length > 1) {
        dockRefs.fQTabs.innerHTML = groups.slice(0, 3).map((g, i) => `<button type="button" class="qtab${i === pIdx ? ' on' : ''}" data-p="${i}">${esc(shortPool(g.name))}</button>`).join('');
        for (const b of dockRefs.fQTabs.querySelectorAll('.qtab')) {
          b.onclick = () => { dockPoolIdx = Number(b.dataset.p) || 0; lastQuotaHtmlSig = ''; syncSidebarDock(true); };
        }
      } else {
        dockRefs.fQTabs.innerHTML = '';
      }
      if (activeGroup && activeGroup.windows.length) {
        dockRefs.fQRows.innerHTML = activeGroup.windows.map(w => {
          const col = w.pct <= 15 ? 'var(--c-err)' : w.pct <= 35 ? 'var(--c-warn)' : 'var(--c-ok)';
          const rst = fmtReset(w.resetTime);
          return `<div class="qrow"><div class="qtop"><span>${esc(w.label)} <span class="qpct">${w.pct}%</span></span><span class="muted">${esc(rst)}</span></div><div class="qbar"><div class="qfill" style="width:${w.pct}%;background:${col};"></div></div></div>`;
        }).join('');
      } else {
        dockRefs.fQRows.innerHTML = `<div class="muted" style="margin-top:4px;">Loading quota…</div>`;
      }
    }
  };

  // =========================================================================
  // FEATURE 2C: Sleek Composer Footer Indicator (Mount Once, Patch In-Place)
  // =========================================================================
  let pillHost = null;
  let pillRefs = null;
  let pillThemeKey = '';

  const findMainFooter = () => {
    const skip = '[data-side-panel-composer], [data-testid="side-question-tab-content"], [data-testid="subagent-tab-composer"], [data-testid="voice-dock-composer"]';
    for (const el of document.querySelectorAll('.agy-composer-footer > div:first-child')) {
      if (el.closest(skip)) continue;
      if (el.offsetWidth > 0 && el.offsetHeight > 0) return el;
    }
    return null;
  };

  const syncComposerPill = () => {
    const cid = readConversationId() || live?.context?.conversationId || '';
    const arMap = settings.autoResumeEnabled !== false ? live?.autoResume?.armed : null;
    const arEntry = cid && arMap && arMap[cid] ? arMap[cid] : null;
    const showCtx = settings.composerPillEnabled !== false;
    if (disposed || (!showCtx && !arEntry)) {
      pillHost?.remove(); pillHost = null; pillRefs = null; pillThemeKey = ''; return;
    }
    const footer = findMainFooter();
    if (!footer) return;
    const dark = isDarkTheme();
    const tk = dark ? 'd' : 'l';
    if (!pillHost || !pillHost.isConnected || pillHost.parentElement !== footer) {
      pillHost?.remove();
      pillHost = document.createElement('div');
      pillHost.id = 'agy-cockpit-pill';
      pillHost.style.cssText = 'display:inline-flex;align-items:center;gap:5px;margin-left:6px;';
      pillHost.attachShadow({ mode: 'open' });
      footer.appendChild(pillHost);
      pillThemeKey = '';
      pillRefs = null;
    }
    if (tk !== pillThemeKey || !pillRefs) {
      pillThemeKey = tk;
      const sh = pillHost.shadowRoot;
      const arFg = dark ? '#34d399' : '#047857';
      const arBg = dark ? 'rgba(16,185,129,0.12)' : 'rgba(5,150,105,0.10)';
      const arBd = dark ? 'rgba(16,185,129,0.34)' : 'rgba(5,150,105,0.30)';
      const arBgH = dark ? 'rgba(16,185,129,0.20)' : 'rgba(5,150,105,0.16)';
      sh.innerHTML = `
        <style>
          ${nativeTokensCss(dark)}
          .wrap{display:inline-flex;align-items:center;gap:5px}
          .ind,.ar{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 7px;border-radius:4px;font-family:var(--c-font);font-size:11px;font-weight:500;font-variant-numeric:tabular-nums;cursor:pointer;transition:background 120ms ease,border-color 120ms ease,color 120ms ease,transform 90ms var(--c-ease)}
          .ind{border:1px solid var(--c-border-subtle);background:var(--c-well);color:var(--c-fg-sec)}
          .ind:hover{background:var(--c-hover);border-color:var(--c-border);color:var(--c-fg)}
          .ar{border:1px solid ${arBd};background:${arBg};color:${arFg}}
          .ar:hover{background:${arBgH};border-color:${arFg}}
          .ind:active,.ar:active{transform:scale(0.97)}
          .ardot{width:6px;height:6px;border-radius:50%;background:${arFg};flex-shrink:0}
          .sep{opacity:.35}
          .hide{display:none!important}
        </style>
        <div class="wrap">
          <button type="button" class="ind" id="btn" title="Open Monitor (Alt+click to compact)"><span id="pct">0%</span><span class="sep">/</span><span id="spd">—</span></button>
          <button type="button" class="ar hide" id="ar"><span class="ardot"></span><span id="art">Auto-Resume</span></button>
        </div>
      `;
      pillRefs = {
        btn: sh.getElementById('btn'),
        pct: sh.getElementById('pct'),
        spd: sh.getElementById('spd'),
        ar: sh.getElementById('ar'),
        art: sh.getElementById('art'),
      };
      pillRefs.btn.onclick = ev => {
        ev.preventDefault(); ev.stopPropagation();
        if (ev.altKey) void triggerCompact({ auto: false });
        else toggleMonitor();
      };
      pillRefs.ar.onclick = ev => {
        ev.preventDefault(); ev.stopPropagation();
        const curCid = readConversationId();
        if (curCid) toggleAutoResumeId(curCid, false);
      };
    }
    pillRefs.btn.classList.toggle('hide', !showCtx);
    if (showCtx) {
      const ctx = live?.context || {};
      const pct = Math.min(100, Math.round(ctx.contextPct || 0));
      const thresh = Math.round(Number(settings.autoCompactThreshold ?? 80));
      pillRefs.pct.textContent = `${pct}%`;
      pillRefs.pct.style.color = pct > thresh ? 'var(--c-warn)' : 'var(--c-fg)';
      pillRefs.spd.textContent = typeof ctx.speedTokPerSec === 'number' && ctx.speedTokPerSec > 0 ? `${ctx.speedTokPerSec} t/s` : '—';
    }
    pillRefs.ar.classList.toggle('hide', !arEntry);
    if (arEntry) {
      const waiting = arEntry.state === 'waiting_reset';
      pillRefs.art.textContent = waiting && arEntry.resetInHuman ? `Resume ${arEntry.resetInHuman}` : (waiting ? 'Waiting reset' : 'Auto-Resume');
      pillRefs.ar.title = waiting
        ? `Auto-Resume waiting for ${arEntry.pool || 'quota'} ${arEntry.window || '5h'} reset — click to turn off`
        : `Auto-Resume armed (${arEntry.pool || 'quota'} ${arEntry.window || '5h'}) — click to turn off`;
    }
  };

  // =========================================================================
  // FEATURE 3: Live Thought Process & Tool Heartbeat (Architectural, Zero Emoji)
  // =========================================================================
  let thoughtHost = null;
  let thoughtRefs = null;
  let thoughtThemeKey = '';
  let thoughtExpanded = false;
  let workingSinceMs = 0;
  let lastThoughtTurnEl = null;
  let dismissedTurnEl = null;
  let cancelledTurnEl = null;
  let cancelSuppressUntil = 0;
  let lastStepsSig = '';

  const disposeThought = () => {
    thoughtHost?.remove();
    thoughtHost = null;
    thoughtRefs = null;
    thoughtThemeKey = '';
    workingSinceMs = 0;
    lastThoughtTurnEl = null;
    lastStepsSig = '';
  };

  const onCancelBtnClick = ev => {
    if (disposed) return;
    if (ev.target?.closest?.('button[data-testid="input-cancel-button"]')) {
      cancelledTurnEl = lastThoughtTurnEl || findWorkingTurn().el;
      cancelSuppressUntil = Date.now() + 2500;
      disposeThought();
    }
  };
  window.addEventListener('click', onCancelBtnClick, true);

  const findWorkingTurn = () => {
    const list = document.querySelectorAll('[data-testid="agent-response"]');
    if (!list.length) return { el: null, domWorking: false };
    for (let i = list.length - 1; i >= 0; i--) {
      const sr = (list[i].querySelector('h6.sr-only')?.textContent || '').trim();
      if (/working/i.test(sr)) return { el: list[i], domWorking: true };
    }
    return { el: list[list.length - 1], domWorking: false };
  };

  const mountThoughtSkeleton = (shadow, dark, turnEl) => {
    shadow.innerHTML = `
      <style>
        ${nativeTokensCss(dark)}
        @keyframes pulse { 0%,100% { transform: scale(1); opacity: 0.45; } 50% { transform: scale(1.45); opacity: 0.10; } }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes sweepRight { 0% { transform: translate3d(-100%, 0, 0); } 100% { transform: translate3d(320%, 0, 0); } }
        .card {
          position: relative; overflow: hidden; width: 100%; border-radius: 6px; padding: 10px 12px 9px;
          background: var(--c-surface); border: 1px solid var(--c-border); color: var(--c-fg); font-family: var(--c-font);
        }
        .pbar { position: absolute; top: 0; left: 0; right: 0; height: 2px; background: var(--c-border-subtle); overflow: hidden; }
        .pbar-in { width: 32%; height: 100%; background: linear-gradient(90deg, transparent, var(--c-accent), transparent); animation: sweepRight 1.6s linear infinite; will-change: transform; }
        @media (prefers-reduced-motion: reduce) { .pbar-in, .pr, .spin { animation: none; } }
        .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
        .tl { display: inline-flex; align-items: center; gap: 7px; min-width: 0; flex: 1; }
        .pw { position: relative; width: 8px; height: 8px; flex-shrink: 0; }
        .pr { position: absolute; inset: -1px; border-radius: 50%; animation: pulse 2s ease-in-out infinite; }
        .pc { position: absolute; inset: 1.5px; border-radius: 50%; }
        .ph-ic { color: var(--c-fg-muted); display: inline-flex; flex-shrink: 0; }
        .phase { font-size: 12px; font-weight: 600; color: var(--c-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .tr { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; font-variant-numeric: tabular-nums; }
        .elap { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--c-fg-muted); }
        .hb { font-size: 11px; font-weight: 500; padding: 1px 6px; border-radius: 4px; border: 1px solid var(--c-border-subtle); background: var(--c-well); }
        .tbox { margin-top: 8px; padding: 7px 11px; border-radius: 0 4px 4px 0; background: var(--c-well); border-left: 2px solid var(--c-accent); }
        .tbody { font-size: 12px; line-height: 1.5; color: var(--c-fg-sec); white-space: pre-wrap; word-break: break-word; }
        .slist { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
        .sitem { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--c-fg-muted); }
        .sitem.run { color: var(--c-fg); font-weight: 500; }
        .st-mark { display: inline-flex; flex-shrink: 0; width: 13px; justify-content: center; }
        .chk { color: var(--c-ok); }
        .spin { display: inline-block; width: 10px; height: 10px; border: 1.5px solid var(--c-tick); border-top-color: var(--c-accent); border-radius: 50%; animation: spin 0.85s linear infinite; }
        .st-ic { display: inline-flex; opacity: 0.75; flex-shrink: 0; }
        .stxt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
        .lk {
          border: 0; background: transparent; padding: 2px 5px; border-radius: 4px; font-family: inherit;
          font-size: 11px; font-weight: 500; color: var(--c-fg-muted); cursor: pointer;
          display: inline-flex; align-items: center; gap: 3px;
        }
        .lk:hover { color: var(--c-fg); background: var(--c-hover); }
        .xbtn { border: 0; background: transparent; color: var(--c-fg-muted); cursor: pointer; padding: 2px; border-radius: 4px; display: inline-flex; align-items: center; }
        .xbtn:hover { color: var(--c-fg); background: var(--c-hover); }
        .hide { display: none !important; }
      </style>
      <div class="card">
        <div class="pbar"><div class="pbar-in"></div></div>
        <div class="top">
          <div class="tl">
            <span class="pw"><span class="pr" id="pr"></span><span class="pc" id="pc"></span></span>
            <span class="ph-ic" id="phIc">${svgIcon('activity', 13)}</span>
            <span class="phase" id="phase">Thinking…</span>
          </div>
          <div class="tr">
            <span class="elap">${svgIcon('clock', 11)}<span id="elap">0s</span></span>
            <span class="hb" id="hb">Active</span>
            <button type="button" class="xbtn" id="dismissBtn" aria-label="Hide thinking card for this turn" title="Hide for this turn">${svgIcon('close', 11)}</button>
          </div>
        </div>
        <div class="tbox"><div class="tbody" id="tbody"></div></div>
        <div class="slist hide" id="slist"></div>
        <div class="foot">
          <button type="button" class="lk hide" id="toggleBtn">Expand thought</button>
          <button type="button" class="lk" id="nativeBtn">Native steps ${svgIcon('chevR', 10)}</button>
        </div>
      </div>
    `;
    const refs = {
      pr: shadow.getElementById('pr'),
      pc: shadow.getElementById('pc'),
      phIc: shadow.getElementById('phIc'),
      phase: shadow.getElementById('phase'),
      elap: shadow.getElementById('elap'),
      hb: shadow.getElementById('hb'),
      tbody: shadow.getElementById('tbody'),
      slist: shadow.getElementById('slist'),
      toggleBtn: shadow.getElementById('toggleBtn'),
    };
    refs.toggleBtn.onclick = () => { thoughtExpanded = !thoughtExpanded; syncThoughtCard(); };
    shadow.getElementById('dismissBtn').onclick = () => { dismissedTurnEl = turnEl; disposeThought(); };
    shadow.getElementById('nativeBtn').onclick = () => {
      turnEl.querySelector('[data-testid="tool-group-collapsible"], [data-testid="worked-for-collapsible"]')?.click?.();
    };
    lastStepsSig = '';
    return refs;
  };

  let lastPhaseIconKey = '';

  const syncThoughtCard = () => {
    if (disposed || settings.liveThoughtEnabled === false) { disposeThought(); return; }
    const { el: turnEl, domWorking } = findWorkingTurn();
    const ctrl = readComposerControl();
    // Ground truth from live Antigravity UI: if neither the turn header nor composer is running,
    // never let a stale/terminated SQLite step keep the thinking card rolling.
    const uiRunning = Boolean(domWorking || ctrl?.isRunning);
    if (!uiRunning || !turnEl || !turnEl.isConnected) {
      if (!uiRunning) dismissedTurnEl = null;
      disposeThought();
      return;
    }
    if (turnEl === dismissedTurnEl) { disposeThought(); return; }
    if (cancelSuppressUntil && Date.now() < cancelSuppressUntil && turnEl === cancelledTurnEl) {
      disposeThought();
      return;
    }
    if (turnEl !== cancelledTurnEl) { cancelledTurnEl = null; cancelSuppressUntil = 0; }

    const convId = readConversationId() || '';
    const actRaw = live?.context?.activity || null;
    const actMatchesConv = Boolean(actRaw && (!convId || !live?.context?.conversationId || live.context.conversationId === convId));
    const act = actMatchesConv ? actRaw : null;
    const actRunning = Boolean(act?.running);

    if (turnEl !== lastThoughtTurnEl) {
      lastThoughtTurnEl = turnEl;
      workingSinceMs = (actRunning && act?.startedAtMs > 0) ? act.startedAtMs : Date.now();
      thoughtExpanded = false;
      lastPhaseIconKey = '';
      if (!actRunning) invokeSidecar({ action: 'refreshLive' });
    }

    const dark = isDarkTheme();
    const tk = dark ? 'd' : 'l';
    if (!thoughtHost || !thoughtHost.isConnected || thoughtHost.parentElement !== turnEl) {
      thoughtHost?.remove();
      thoughtHost = document.createElement('div');
      thoughtHost.id = 'agy-cockpit-thought';
      thoughtHost.style.cssText = 'display:block;width:100%;margin:8px 0 4px;box-sizing:border-box;';
      thoughtHost.attachShadow({ mode: 'open' });
      turnEl.appendChild(thoughtHost);
      thoughtThemeKey = '';
      thoughtRefs = null;
      lastPhaseIconKey = '';
    }
    if (tk !== thoughtThemeKey || !thoughtRefs) {
      thoughtThemeKey = tk;
      thoughtRefs = mountThoughtSkeleton(thoughtHost.shadowRoot, dark, turnEl);
      lastPhaseIconKey = '';
    }

    const now = Date.now();
    if (!workingSinceMs) workingSinceMs = (actRunning && act?.startedAtMs > 0) ? act.startedAtMs : now;
    const startedMs = (actRunning && act?.startedAtMs > 0) ? act.startedAtMs : workingSinceMs;
    const elapsedSec = Math.max(0, Math.floor((now - startedMs) / 1000));
    const lastActMs = (actRunning && act?.lastActivityMs > 0) ? act.lastActivityMs : now;
    const idleSec = Math.max(0, Math.floor((now - lastActMs) / 1000));
    const stepSuffix = (actRunning && act?.turnStepCount > 0) ? ` · Step ${act.turnStepCount}` : '';

    const phase = actRunning && act?.phase && act.phase !== 'idle' ? act.phase : 'thinking';
    const domFocus = (turnEl.querySelector('[data-testid="tool-group-collapsible"]')?.textContent || '')
      .replace(/\d+\s*[ms](?:\s*\d+\s*s)?\s*$/i, '').trim();

    let title = 'Reasoning through task';
    let iconKey = 'activity';
    if (actRunning && phase === 'tool' && act?.activeTool?.label) {
      title = act.activeTool.label;
      iconKey = act.activeTool.kind || 'tool';
    } else if (actRunning && phase === 'responding') {
      title = 'Streaming response';
      iconKey = 'write';
    } else if (actRunning && phase === 'connecting') {
      title = 'Connecting to model';
      iconKey = 'clock';
    } else if (domFocus && domFocus.length > 2 && domFocus.length < 100) {
      title = domFocus;
    }

    if (iconKey !== lastPhaseIconKey) {
      lastPhaseIconKey = iconKey;
      thoughtRefs.phIc.innerHTML = svgIcon(iconKey, 13);
    }

    const ok = idleSec < 45;
    const dotCol = ok ? 'var(--c-ok)' : 'var(--c-warn)';
    thoughtRefs.pr.style.background = dotCol;
    thoughtRefs.pc.style.background = dotCol;
    thoughtRefs.phase.textContent = title;
    thoughtRefs.elap.textContent = `${fmtSec(elapsedSec)}${stepSuffix}`;
    thoughtRefs.hb.textContent = idleSec <= 4 ? 'Active' : ok ? `${idleSec}s ago` : `Thinking ${idleSec}s`;
    thoughtRefs.hb.style.color = dotCol;

    const rawThought = actRunning ? String(act?.thoughtText || '').trim() : '';
    const displayThought = rawThought || (domFocus ? domFocus : 'Analyzing context and planning next step.');
    const isLong = displayThought.length > 210;
    thoughtRefs.tbody.textContent = (!thoughtExpanded && isLong) ? `${displayThought.slice(0, 210)}…` : displayThought;
    thoughtRefs.toggleBtn.classList.toggle('hide', !isLong);
    thoughtRefs.toggleBtn.textContent = thoughtExpanded ? 'Collapse thought' : 'Expand thought';

    const steps = actRunning && Array.isArray(act?.recentSteps) ? act.recentSteps.slice(-4) : [];
    const sSig = steps.map(s => `${s.idx}:${s.status}:${s.kind || 'tool'}:${s.label}`).join('|');
    if (sSig !== lastStepsSig) {
      lastStepsSig = sSig;
      thoughtRefs.slist.classList.toggle('hide', steps.length === 0);
      if (steps.length) {
        thoughtRefs.slist.innerHTML = steps.map(st => {
          const run = st.status === 'running';
          return `<div class="sitem${run ? ' run' : ''}"><span class="st-mark">${run ? '<span class="spin"></span>' : `<span class="chk">${svgIcon('check', 11)}</span>`}</span><span class="st-ic">${svgIcon(st.kind || 'tool', 12)}</span><span class="stxt">${esc(st.label || '')}</span></div>`;
        }).join('');
      } else {
        thoughtRefs.slist.innerHTML = '';
      }
    }
  };

  // =========================================================================
  // FEATURE 4: On-Demand Native Monitor Dashboard (Mount Shell Once!)
  // =========================================================================
  let monitorNavBtn = null;
  let monitorBadgeEl = null;
  let monitorHost = null;
  let monitorRefs = null;
  let monitorThemeKey = '';
  let monitorOpen = false;
  let monTab = 'overview';
  let monPeriod = 'all';
  let monChartMode = 'usd';
  let monLogSearch = '';
  let monLogModel = 'all';
  let monLogSort = 'time';
  let monLogLimit = 50;
  let monSessSearch = '';
  let monSessWs = 'all';
  let monSessSort = 'cost';

  const openConvById = convId => {
    if (!convId) return;
    closeMonitor();
    if (location.pathname.includes(convId)) return;
    const link = document.querySelector(`a[href*="${convId}"]`);
    if (link) { link.click(); return; }
    window.location.assign(`/c/${convId}`);
  };

  const closeMonitor = (restoreFocus = false) => {
    monitorOpen = false;
    monitorHost?.remove();
    monitorHost = null;
    monitorRefs = null;
    monitorThemeKey = '';
    document.removeEventListener('keydown', onMonKey, true);
    updateMonitorNavBadge();
    if (restoreFocus && monitorNavBtn?.isConnected) {
      try { monitorNavBtn.focus(); } catch {}
    }
  };
  const onMonKey = ev => { if (ev.key === 'Escape') closeMonitor(true); };

  const openMonitor = async () => {
    closeModelPopover(false);
    monitorOpen = true;
    updateMonitorNavBadge();
    document.addEventListener('keydown', onMonKey, true);
    renderMonitor(true);
    monitorRefs?.wrap?.focus?.();
    const fresh = await invokeSidecarAsync({ action: 'getDashboard', force: false }, 10_000);
    if (fresh && !disposed && monitorOpen) {
      dashboardData = fresh;
      renderMonitor(false);
    }
  };
  const toggleMonitor = () => { if (monitorOpen) closeMonitor(); else void openMonitor(); };

  const updateMonitorNavBadge = () => {
    if (!monitorNavBtn || !monitorBadgeEl) return;
    const todayCost = live?.today?.costUsd || 0;
    if (todayCost > 0) {
      monitorBadgeEl.style.display = 'inline-block';
      monitorBadgeEl.textContent = fmtUsd(todayCost);
    } else {
      monitorBadgeEl.style.display = 'none';
    }
    monitorNavBtn.style.background = monitorOpen ? 'var(--sidebar-muted, rgba(128,128,128,0.12))' : 'transparent';
    monitorNavBtn.style.color = monitorOpen ? 'var(--foreground, inherit)' : 'var(--secondary-foreground, inherit)';
  };

  const syncMonitorNav = () => {
    if (disposed || settings.monitorEnabled === false) {
      monitorNavBtn?.remove(); monitorNavBtn = null; monitorBadgeEl = null;
      if (monitorOpen) closeMonitor();
      return;
    }
    const autoBtn = document.querySelector('button[data-testid="automations-button"]');
    const navParent = autoBtn?.parentElement;
    if (!navParent) return;
    if (!monitorNavBtn || !monitorNavBtn.isConnected || monitorNavBtn.parentElement !== navParent) {
      monitorNavBtn?.remove();
      monitorNavBtn = document.createElement('button');
      monitorNavBtn.id = 'agy-cockpit-monitor-nav';
      monitorNavBtn.type = 'button';
      monitorNavBtn.className = 'agy-button agy-button-custom inline-flex items-center font-medium transition-colors select-none outline-none cursor-pointer flex-grow w-full justify-between font-normal min-w-0 gap-1.5 px-2 rounded-lg py-1.5 bg-transparent text-secondary-foreground hover:bg-sidebar-muted hover:text-foreground';
      monitorNavBtn.style.cssText = 'appearance:none;-webkit-appearance:none;border:0;background:transparent;color:var(--secondary-foreground,inherit);font:inherit;font-size:13px;display:inline-flex;align-items:center;justify-content:space-between;width:100%;padding:6px 8px;border-radius:6px;text-align:left;cursor:pointer;gap:6px;min-width:0;box-sizing:border-box;transition:background 120ms ease,color 120ms ease;';
      monitorNavBtn.onmouseenter = () => { if (!monitorOpen) { monitorNavBtn.style.background = 'var(--sidebar-muted, rgba(128,128,128,0.10))'; monitorNavBtn.style.color = 'var(--foreground, inherit)'; } };
      monitorNavBtn.onmouseleave = () => { updateMonitorNavBadge(); };
      monitorNavBtn.innerHTML = `
        <span style="display:inline-flex;align-items:center;gap:8px;min-width:0;overflow:hidden;">
          ${svgIcon('chart', 14)}
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Monitor</span>
        </span>
        <span class="cockpit-mon-badge" style="display:none;font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums;padding:1px 5px;border-radius:4px;background:var(--onyx-well,rgba(128,128,128,0.14));color:var(--muted-foreground,inherit);flex-shrink:0;"></span>
      `;
      monitorBadgeEl = monitorNavBtn.querySelector('.cockpit-mon-badge');
      monitorNavBtn.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); toggleMonitor(); };
      navParent.appendChild(monitorNavBtn);
    }
    updateMonitorNavBadge();
  };

  const mountMonitorShell = (shadow, dark) => {
    shadow.innerHTML = `
      <style>
        ${nativeTokensCss(dark)}
        .wrap { position: fixed; inset: 0; background: var(--c-bg); color: var(--c-fg); display: flex; flex-direction: column; font-family: var(--c-font); }
        .wrap:focus { outline: none; }
        .topbar {
          display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
          padding: 10px 20px; border-bottom: 1px solid var(--c-border-subtle); background: var(--c-sidebar);
        }
        .brand { display: flex; align-items: center; gap: 14px; font-size: 13.5px; font-weight: 650; }
        .brand-lbl { display: inline-flex; align-items: center; gap: 7px; color: var(--c-fg); letter-spacing: -0.01em; }
        .seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 5px; background: var(--c-well); border: 1px solid var(--c-border-subtle); }
        .tbtn, .pbtn {
          border: 0; background: transparent; color: var(--c-fg-muted); border-radius: 4px;
          padding: 4px 9px; font-family: inherit; font-size: 12px; font-weight: 500; cursor: pointer;
          display: inline-flex; align-items: center; gap: 5px;
          transition: color 120ms ease, background 120ms ease;
        }
        .pbtn { padding: 3px 8px; font-size: 11px; }
        .tbtn.on, .pbtn.on { background: var(--c-surface); color: var(--c-fg); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,0.16); }
        .tbtn:hover:not(.on), .pbtn:hover:not(.on) { color: var(--c-fg); }
        .act {
          border: 1px solid var(--c-border); background: var(--c-surface); color: var(--c-fg-sec); border-radius: 4px;
          padding: 4px 9px; font-family: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer;
          display: inline-flex; align-items: center; gap: 5px;
          transition: background 120ms ease, color 120ms ease, transform 90ms var(--c-ease);
        }
        .act:hover { background: var(--c-hover); color: var(--c-fg); }
        .act:active { transform: scale(0.97); }
        .main { flex: 1; overflow-y: auto; padding: 18px 20px 32px; max-width: 1220px; width: 100%; margin: 0 auto; }

        /* Flat architectural strip & disciplined hairline surfaces (no nested SaaS cards) */
        .kpi-strip {
          display: grid; grid-template-columns: repeat(4, 1fr); border: 1px solid var(--c-border);
          border-radius: 6px; background: var(--c-surface); overflow: hidden; margin-bottom: 14px;
        }
        @media (max-width: 780px) { .kpi-strip { grid-template-columns: repeat(2, 1fr); } }
        .kpi { padding: 13px 16px; border-right: 1px solid var(--c-border-subtle); }
        .kpi:last-child { border-right: 0; }
        .klbl { font-size: 11.5px; color: var(--c-fg-muted); font-weight: 500; }
        .kval { font-size: 20px; font-weight: 700; margin: 4px 0 2px; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; color: var(--c-fg); }
        .ksub { font-size: 11px; color: var(--c-fg-muted); font-variant-numeric: tabular-nums; }

        .panel { background: var(--c-surface); border: 1px solid var(--c-border); border-radius: 6px; padding: 14px 16px; }
        .grid2 { display: grid; grid-template-columns: 1fr 1.3fr; gap: 14px; }
        .grid4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
        @media (max-width: 860px) { .grid2 { grid-template-columns: 1fr; } }
        .chd { display: flex; align-items: center; justify-content: space-between; font-size: 12.5px; font-weight: 600; margin-bottom: 12px; color: var(--c-fg); gap: 8px; }
        .chart-meta { display: flex; align-items: center; gap: 8px; }
        .bars { display: flex; align-items: flex-end; gap: 5px; height: 152px; padding-top: 8px; }
        .bcol { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 6px; }
        .bbar-wrap { width: 100%; flex: 1; display: flex; align-items: flex-end; border-bottom: 1px solid var(--c-border-subtle); }
        .bbar { width: 100%; border-radius: 2px 2px 0 0; background: var(--c-accent); opacity: 0.85; min-height: 2px; transition: opacity 100ms ease; }
        .bcol:hover .bbar { opacity: 1; }
        .blbl { font-size: 9px; color: var(--c-fg-muted); font-variant-numeric: tabular-nums; white-space: nowrap; letter-spacing: -0.02em; }
        .grid-bot { display: grid; grid-template-columns: auto 1fr; gap: 14px; margin-top: 14px; }
        @media (max-width: 860px) { .grid-bot { grid-template-columns: 1fr; } }
        .heat-wrap { display: flex; align-items: flex-start; gap: 7px; overflow-x: auto; padding-bottom: 2px; }
        .hdays { display: grid; grid-template-rows: repeat(7, 13px); gap: 3px; font-size: 9.5px; color: var(--c-fg-muted); line-height: 13px; padding-right: 2px; user-select: none; }
        .heat { display: grid; grid-template-rows: repeat(7, 13px); grid-auto-flow: column; grid-auto-columns: 13px; gap: 3px; }
        .hcell { width: 13px; height: 13px; border-radius: 2px; }
        .hleg { display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; font-weight: 400; color: var(--c-fg-muted); }
        .hsw { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
        .ws-row { display: grid; grid-template-columns: minmax(90px, 1fr) 90px 58px; align-items: center; gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--c-border-subtle); font-size: 12px; }
        .ws-row:last-child { border-bottom: 0; }
        .ws-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--c-fg-sec); }
        .ws-bar { height: 5px; border-radius: 2px; background: var(--c-well); overflow: hidden; }
        .ws-fill { height: 100%; border-radius: 2px; background: var(--c-accent); opacity: 0.85; }
        .tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
        .tbl th, .tbl td { padding: 7px 8px; border-bottom: 1px solid var(--c-border-subtle); text-align: left; }
        .tbl th { font-size: 11px; color: var(--c-fg-muted); font-weight: 500; }
        .tbl tbody tr:last-child td { border-bottom: 0; }
        .tbl tbody tr[data-cid] { cursor: pointer; }
        .tbl tbody tr[data-cid]:hover { background: var(--c-hover); }
        .num { text-align: right !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
        .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 6px; vertical-align: middle; }
        .toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
        .inp {
          flex: 1; min-width: 200px; height: 28px; padding: 0 9px; border-radius: 4px; border: 1px solid var(--c-border);
          background: var(--c-bg); color: var(--c-fg); font-family: inherit; font-size: 12px;
        }
        .tscroll { overflow-x: auto; }
        .lfoot { display: flex; align-items: center; justify-content: space-between; margin-top: 10px; font-size: 11.5px; color: var(--c-fg-muted); }
        .trow { display: grid; grid-template-columns: 116px 1fr 110px; align-items: center; gap: 10px; margin: 8px 0; font-size: 12px; }
        .tbar { height: 6px; border-radius: 2px; background: var(--c-well); overflow: hidden; }
        .rrow { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid var(--c-border-subtle); font-size: 12px; color: var(--c-fg-sec); }
        .rrow:last-child { border-bottom: 0; }
        .sgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
        .scard {
          border: 1px solid var(--c-border-subtle); border-radius: 5px; padding: 11px 12px; cursor: pointer; background: var(--c-bg);
          transition: border-color 120ms ease, background 120ms ease;
        }
        .scard:hover { border-color: var(--c-accent-bd); background: var(--c-hover); }
        .shd { display: flex; justify-content: space-between; gap: 6px; font-weight: 600; font-size: 12.5px; margin-bottom: 6px; color: var(--c-fg); }
        .stitle { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .stags { display: flex; gap: 5px; flex-wrap: wrap; margin-bottom: 8px; }
        .tag { font-size: 10.5px; padding: 1px 6px; border-radius: 3px; background: var(--c-well); border: 1px solid var(--c-border-subtle); color: var(--c-fg-muted); }
        .smeta { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--c-fg-muted); font-variant-numeric: tabular-nums; }
        .empty { padding: 32px; text-align: center; color: var(--c-fg-muted); font-size: 12px; }
      </style>
      <div class="wrap" id="monWrap" tabindex="-1" role="dialog" aria-modal="true" aria-label="AGY Cockpit Monitor">
        <div class="topbar">
          <div class="brand">
            <span class="brand-lbl">${svgIcon('chart', 15)}<span>Monitor</span></span>
            <div class="seg" id="monTabs" role="tablist">
              <button type="button" class="tbtn" role="tab" data-t="overview">Overview</button>
              <button type="button" class="tbtn" role="tab" data-t="logs">Call Logs</button>
              <button type="button" class="tbtn" role="tab" data-t="insights">Insights</button>
              <button type="button" class="tbtn" role="tab" data-t="sessions">Sessions</button>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <div class="seg" id="monPeriods">
              <button type="button" class="pbtn" data-p="today">Today</button>
              <button type="button" class="pbtn" data-p="week">7D</button>
              <button type="button" class="pbtn" data-p="month">30D</button>
              <button type="button" class="pbtn" data-p="all">All</button>
            </div>
            <button type="button" class="act" id="monRefresh">${svgIcon('refresh', 12)}<span>Refresh</span></button>
            <button type="button" class="act" id="monClose">${svgIcon('close', 12)}<span>Close</span></button>
          </div>
        </div>
        <div class="main" id="monMain"></div>
      </div>
    `;

    shadow.getElementById('monClose').onclick = () => closeMonitor(true);
    shadow.getElementById('monRefresh').onclick = async () => {
      const fresh = await invokeSidecarAsync({ action: 'getDashboard', force: true }, 10_000);
      if (fresh && !disposed && monitorOpen) { dashboardData = fresh; renderMonitor(false); showToast('Monitor refreshed'); }
    };
    for (const b of shadow.querySelectorAll('#monTabs .tbtn')) {
      b.onclick = () => { if (monTab !== b.dataset.t) { monTab = b.dataset.t; renderMonitor(false); } };
    }
    for (const b of shadow.querySelectorAll('#monPeriods .pbtn')) {
      b.onclick = () => { if (monPeriod !== b.dataset.p) { monPeriod = b.dataset.p; renderMonitor(false); } };
    }
    return {
      shadow,
      wrap: shadow.getElementById('monWrap'),
      main: shadow.getElementById('monMain'),
      tabBtns: [...shadow.querySelectorAll('#monTabs .tbtn')],
      periodBtns: [...shadow.querySelectorAll('#monPeriods .pbtn')],
    };
  };

  const renderMonitor = (loading = false) => {
    if (!monitorOpen || disposed) return;
    if (!monitorHost || !monitorHost.isConnected) {
      monitorHost = document.createElement('div');
      monitorHost.id = 'agy-cockpit-monitor-overlay';
      monitorHost.style.cssText = 'position:fixed;inset:0;z-index:2147483645;';
      monitorHost.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(monitorHost);
      monitorThemeKey = '';
      monitorRefs = null;
    }
    const dark = isDarkTheme();
    const tk = dark ? 'd' : 'l';
    if (tk !== monitorThemeKey || !monitorRefs) {
      monitorThemeKey = tk;
      monitorRefs = mountMonitorShell(monitorHost.shadowRoot, dark);
    }

    for (const b of monitorRefs.tabBtns) {
      const on = b.dataset.t === monTab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (const b of monitorRefs.periodBtns) b.classList.toggle('on', b.dataset.p === monPeriod);

    const main = monitorRefs.main;
    const d = dashboardData;
    const bucket = d?.totals?.[monPeriod] || { tokens: 0, requests: 0, cached: 0, uncached: 0, output: 0, costUsd: 0, savedUsd: 0, avgSpeed: null, avgTtft: null, p95Ttft: null, sessions: 0, toolCalls: 0, turns: 0, timings: {}, byModel: [], topTools: [], topCommands: [], topSkills: [] };
    const promptIn = (bucket.uncached || 0) + (bucket.cached || 0);
    const cachePct = promptIn > 0 ? Math.round((bucket.cached / promptIn) * 100) : 0;

    if (loading && !d) {
      main.innerHTML = '<div class="panel empty">Loading telemetry…</div>';
      return;
    }

    if (monTab === 'overview') {
      const daily = d?.daily14 || [];
      const maxVal = Math.max(0.0001, ...daily.map(x => monChartMode === 'usd' ? x.costUsd : x.tokens));
      const peakLbl = monChartMode === 'usd' ? fmtUsd(maxVal) : fmtTok(maxVal);
      const barsHtml = daily.map(x => {
        const val = monChartMode === 'usd' ? x.costUsd : x.tokens;
        const h = Math.max(2, Math.round((val / maxVal) * 100));
        return `<div class="bcol" title="${x.date}: ${fmtUsd(x.costUsd)} · ${fmtTok(x.tokens)} tok (${x.requests} reqs)"><div class="bbar-wrap"><div class="bbar" style="height:${h}%"></div></div><span class="blbl">${x.date.slice(5)}</span></div>`;
      }).join('');

      const heat = d?.heatmap || [];
      const maxH = Math.max(0.0001, ...heat.map(x => x.costUsd));
      const cols = dark ? ['#1a1f2c', '#1e3a5f', '#2563eb', '#4f7cff', '#38bdf8'] : ['#ebedf2', '#cfe0ff', '#7aa7ff', '#3b74f6', '#1d4ed8'];
      const heatHtml = heat.map(x => {
        const lvl = x.costUsd <= 0 ? 0 : x.costUsd < maxH * 0.2 ? 1 : x.costUsd < maxH * 0.45 ? 2 : x.costUsd < maxH * 0.75 ? 3 : 4;
        return `<span class="hcell" style="background:${cols[lvl]}" title="${x.date}: ${fmtUsd(x.costUsd)} · ${fmtTok(x.tokens)} tok · ${x.sessions} sessions"></span>`;
      }).join('');
      const legendHtml = `<span class="hleg"><span>Less</span>${cols.map(c => `<span class="hsw" style="background:${c}"></span>`).join('')}<span>More</span></span>`;

      const workspaces = (d?.byWorkspace || []).slice(0, 6);
      const maxWs = Math.max(0.0001, ...workspaces.map(w => w.costUsd || 0));
      const wsRows = workspaces.map(w => {
        const pct = Math.max(3, Math.round(((w.costUsd || 0) / maxWs) * 100));
        return `<div class="ws-row"><span class="ws-name" title="${esc(w.name)} (${w.sessions} sessions)">${esc(w.name)} <span class="ksub">· ${w.sessions}</span></span><div class="ws-bar"><div class="ws-fill" style="width:${pct}%"></div></div><span class="num" style="color:var(--c-ok);font-weight:600;">${fmtUsd(w.costUsd)}</span></div>`;
      }).join('') || '<div class="ksub">No workspaces indexed yet</div>';

      const modelRows = (bucket.byModel || []).map(m => `
        <tr>
          <td><span class="dot" style="background:${modelColor(m.model)}"></span>${esc(m.model)}</td>
          <td class="num">${m.requests}</td>
          <td class="num">${fmtTok(m.tokens)}</td>
          <td class="num">${m.avgSpeed !== null ? `${m.avgSpeed} t/s` : '—'}</td>
          <td class="num">${m.avgTtft !== null ? `${m.avgTtft}s` : '—'}</td>
          <td class="num" style="color:var(--c-ok);font-weight:600;">${fmtUsd(m.costUsd)}</td>
        </tr>
      `).join('') || '<tr><td colspan="6" class="empty">No model activity in this period</td></tr>';

      main.innerHTML = `
        <div class="kpi-strip">
          <div class="kpi"><div class="klbl">Estimated cost</div><div class="kval" style="color:var(--c-ok);">${fmtUsd(bucket.costUsd)}</div><div class="ksub">Cache saved ${fmtUsd(bucket.savedUsd)}</div></div>
          <div class="kpi"><div class="klbl">Total tokens</div><div class="kval">${fmtTok(bucket.tokens)}</div><div class="ksub">Cache hit ${cachePct}% · Out ${fmtTok(bucket.output)}</div></div>
          <div class="kpi"><div class="klbl">Decode speed</div><div class="kval">${bucket.avgSpeed !== null ? `${bucket.avgSpeed} t/s` : '—'}</div><div class="ksub">Avg TTFT ${bucket.avgTtft !== null ? bucket.avgTtft + 's' : '—'} · P95 ${bucket.p95Ttft !== null ? bucket.p95Ttft + 's' : '—'}</div></div>
          <div class="kpi"><div class="klbl">Activity</div><div class="kval">${bucket.requests} reqs</div><div class="ksub">${bucket.sessions} sessions · ${bucket.toolCalls} tool calls</div></div>
        </div>
        <div class="grid2">
          <div class="panel">
            <div class="chd"><span>Last 14 days</span><div class="chart-meta"><span class="ksub">Peak ${peakLbl}</span><div class="seg"><button type="button" class="pbtn${monChartMode === 'usd' ? ' on' : ''}" data-cm="usd">USD</button><button type="button" class="pbtn${monChartMode === 'tokens' ? ' on' : ''}" data-cm="tokens">Tokens</button></div></div></div>
            <div class="bars">${barsHtml}</div>
          </div>
          <div class="panel">
            <div class="chd"><span>Model breakdown</span><span class="ksub">${bucket.byModel?.length || 0} models</span></div>
            <table class="tbl"><thead><tr><th>Model</th><th class="num">Reqs</th><th class="num">Tokens</th><th class="num">Speed</th><th class="num">TTFT</th><th class="num">Cost</th></tr></thead><tbody>${modelRows}</tbody></table>
          </div>
        </div>
        <div class="grid-bot">
          <div class="panel">
            <div class="chd"><span>20-week activity</span>${legendHtml}</div>
            <div class="heat-wrap">
              <div class="hdays"><span></span><span>M</span><span></span><span>W</span><span></span><span>F</span><span></span></div>
              <div class="heat">${heatHtml}</div>
            </div>
          </div>
          <div class="panel">
            <div class="chd"><span>By workspace</span><span class="ksub">${d?.scannedConversations || 0} indexed</span></div>
            ${wsRows}
          </div>
        </div>
      `;
      for (const b of main.querySelectorAll('[data-cm]')) {
        b.onclick = () => { if (monChartMode !== b.dataset.cm) { monChartMode = b.dataset.cm; renderMonitor(false); } };
      }
      return;
    }

    if (monTab === 'logs') {
      const allLogs = d?.recentRequests || [];
      const models = ['all', ...new Set(allLogs.map(r => r.modelFamily).filter(Boolean))];
      main.innerHTML = `
        <div class="panel">
          <div class="toolbar">
            <input type="text" id="logSearch" class="inp" placeholder="Filter by model, session, or workspace…" value="${esc(monLogSearch)}" />
            <div class="seg" id="logModels">${models.slice(0, 6).map(m => `<button type="button" class="pbtn${monLogModel === m ? ' on' : ''}" data-m="${esc(m)}">${esc(m === 'all' ? 'All models' : m)}</button>`).join('')}</div>
            <div class="seg" id="logSorts">${[['time', 'Recent'], ['cost', 'Cost'], ['speed', 'Speed'], ['ttft', 'TTFT']].map(([k, lbl]) => `<button type="button" class="pbtn${monLogSort === k ? ' on' : ''}" data-s="${k}">${lbl}</button>`).join('')}</div>
          </div>
          <div class="tscroll">
            <table class="tbl">
              <thead><tr><th>Time</th><th>Model</th><th>Session</th><th class="num">New in</th><th class="num">Cache</th><th class="num">Output</th><th class="num">Speed</th><th class="num">TTFT</th><th class="num">Cost</th></tr></thead>
              <tbody id="logTbody"></tbody>
            </table>
          </div>
          <div class="lfoot" id="logFoot"></div>
        </div>
      `;
      const tbody = main.querySelector('#logTbody');
      const foot = main.querySelector('#logFoot');
      const renderRows = () => {
        const q = monLogSearch.trim().toLowerCase();
        const filtered = allLogs.filter(r => {
          if (monLogModel !== 'all' && r.modelFamily !== monLogModel) return false;
          if (!q) return true;
          return `${r.model} ${r.convTitle} ${r.workspace}`.toLowerCase().includes(q);
        });
        filtered.sort((a, b) => {
          if (monLogSort === 'cost') return b.costUsd - a.costUsd;
          if (monLogSort === 'speed') return (b.speed || -1) - (a.speed || -1);
          if (monLogSort === 'ttft') return (b.ttft || -1) - (a.ttft || -1);
          return (b.atMs - a.atMs) || ((b.idx || 0) - (a.idx || 0));
        });
        const shown = filtered.slice(0, monLogLimit);
        tbody.innerHTML = shown.map(r => {
          const dt = new Date(r.atMs);
          const ts = `${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
          const pIn = r.uncachedIn + r.cachedIn;
          const hit = pIn > 0 ? `${Math.round((r.cachedIn / pIn) * 100)}%` : '—';
          return `<tr data-cid="${esc(r.convId)}"><td class="num" style="text-align:left!important;">${ts}</td><td><span class="dot" style="background:${modelColor(r.model)}"></span>${esc(r.model)}</td><td>${esc(r.convTitle)}</td><td class="num">${fmtTok(r.uncachedIn)}</td><td class="num">${hit}</td><td class="num">${fmtTok(r.totalOut)}</td><td class="num">${r.speed !== null ? r.speed + ' t/s' : '—'}</td><td class="num">${r.ttft !== null ? r.ttft + 's' : '—'}</td><td class="num" style="color:var(--c-ok);font-weight:600;">${fmtUsd(r.costUsd)}</td></tr>`;
        }).join('') || '<tr><td colspan="9" class="empty">No matching requests</td></tr>';
        for (const tr of tbody.querySelectorAll('tr[data-cid]')) tr.onclick = () => openConvById(tr.dataset.cid);
        const rem = Math.max(0, filtered.length - shown.length);
        foot.innerHTML = `<span>Showing ${shown.length} of ${filtered.length} calls · Click a row to open its conversation</span>${rem > 0 ? `<button type="button" class="act" id="moreLogs">Load more (${rem} left)</button>` : ''}`;
        foot.querySelector('#moreLogs')?.addEventListener('click', () => { monLogLimit += 50; renderRows(); });
      };
      renderRows();
      main.querySelector('#logSearch').oninput = ev => { monLogSearch = ev.target.value; monLogLimit = 50; renderRows(); };
      for (const b of main.querySelectorAll('#logModels .pbtn')) {
        b.onclick = () => { monLogModel = b.dataset.m; monLogLimit = 50; for (const x of main.querySelectorAll('#logModels .pbtn')) x.classList.toggle('on', x === b); renderRows(); };
      }
      for (const b of main.querySelectorAll('#logSorts .pbtn')) {
        b.onclick = () => { monLogSort = b.dataset.s; for (const x of main.querySelectorAll('#logSorts .pbtn')) x.classList.toggle('on', x === b); renderRows(); };
      }
      return;
    }

    if (monTab === 'insights') {
      const tm = bucket.timings || {};
      const tot = Math.max(0.1, tm.totalSec || 0);
      const seg = (v, lbl, col) => {
        const pct = Math.round(((v || 0) / tot) * 100);
        return `<div class="trow"><span>${lbl}</span><div class="tbar"><div style="width:${pct}%;background:${col};height:100%;"></div></div><span class="num">${fmtSec(v)} (${pct}%)</span></div>`;
      };
      const rankList = items => (items || []).map(x => `<div class="rrow"><span>${esc(x.name)}</span><span class="num">${x.count}</span></div>`).join('') || '<div class="ksub">No data yet</div>';
      const wsList = (d?.byWorkspace || []).map(w => `<div class="rrow"><span>${esc(w.name)} (${w.sessions})</span><span class="num" style="color:var(--c-ok);">${fmtUsd(w.costUsd)}</span></div>`).join('') || '<div class="ksub">No workspaces</div>';
      main.innerHTML = `
        <div class="panel" style="margin-bottom:14px;">
          <div class="chd"><span>Time distribution</span><span class="ksub">Total ${fmtSec(tm.totalSec)}</span></div>
          ${seg(tm.waitSec, 'TTFT / wait', '#f59e0b')}
          ${seg(tm.thinkSec, 'Thinking', '#6090ff')}
          ${seg(tm.replySec, 'Reply decode', '#38bdf8')}
          ${seg(tm.toolSec, 'Tool execution', '#34d399')}
        </div>
        <div class="grid4">
          <div class="panel"><div class="chd"><span>Top tools</span></div>${rankList(bucket.topTools)}</div>
          <div class="panel"><div class="chd"><span>Top commands</span></div>${rankList(bucket.topCommands)}</div>
          <div class="panel"><div class="chd"><span>Top skills</span></div>${rankList(bucket.topSkills)}</div>
          <div class="panel"><div class="chd"><span>Workspaces</span></div>${wsList}</div>
        </div>
      `;
      return;
    }

    if (monTab === 'sessions') {
      const wsNames = ['all', ...(d?.byWorkspace || []).map(w => w.name)];
      main.innerHTML = `
        <div class="panel">
          <div class="toolbar">
            <input type="text" id="sessSearch" class="inp" placeholder="Search conversations…" value="${esc(monSessSearch)}" />
            <div class="seg" id="sessWs">${wsNames.slice(0, 6).map(w => `<button type="button" class="pbtn${monSessWs === w ? ' on' : ''}" data-w="${esc(w)}">${esc(w === 'all' ? 'All workspaces' : w)}</button>`).join('')}</div>
            <div class="seg" id="sessSort">${[['cost', 'Cost'], ['tokens', 'Tokens'], ['recent', 'Recent'], ['context', 'Context %']].map(([k, lbl]) => `<button type="button" class="pbtn${monSessSort === k ? ' on' : ''}" data-s="${k}">${lbl}</button>`).join('')}</div>
          </div>
          <div class="sgrid" id="sessGrid"></div>
        </div>
      `;
      const grid = main.querySelector('#sessGrid');
      const renderSessions = () => {
        const q = monSessSearch.trim().toLowerCase();
        const filtered = (d?.conversations || []).filter(c => {
          if (monSessWs !== 'all' && c.workspace !== monSessWs) return false;
          if (!q) return true;
          return `${c.title} ${c.workspace} ${c.model} ${c.id}`.toLowerCase().includes(q);
        });
        filtered.sort((a, b) => {
          if (monSessSort === 'tokens') return b.tokens - a.tokens;
          if (monSessSort === 'recent') return (b.lastUpdatedMs || 0) - (a.lastUpdatedMs || 0);
          if (monSessSort === 'context') return (b.contextPct || 0) - (a.contextPct || 0);
          return b.costUsd - a.costUsd;
        });
        grid.innerHTML = filtered.map(c => `
          <div class="scard" data-cid="${esc(c.id)}">
            <div class="shd"><span class="stitle">${esc(c.title)}</span><span class="ksub">${fmtRelTime(c.lastUpdatedMs)}</span></div>
            <div class="stags"><span class="tag">${esc(c.workspace || 'Global')}</span><span class="tag"><span class="dot" style="background:${modelColor(c.model)}"></span>${esc(c.model)}</span><span class="tag">Ctx ${Math.round(c.contextPct || 0)}%</span></div>
            <div class="smeta"><span style="color:var(--c-ok);font-weight:600;">${fmtUsd(c.costUsd)}</span><span>${fmtTok(c.tokens)} tok</span><span>${c.turns} turns · ${c.toolCalls} tools</span></div>
          </div>
        `).join('') || '<div class="empty">No matching sessions</div>';
        for (const el of grid.querySelectorAll('.scard[data-cid]')) el.onclick = () => openConvById(el.dataset.cid);
      };
      renderSessions();
      main.querySelector('#sessSearch').oninput = ev => { monSessSearch = ev.target.value; renderSessions(); };
      for (const b of main.querySelectorAll('#sessWs .pbtn')) {
        b.onclick = () => { monSessWs = b.dataset.w; for (const x of main.querySelectorAll('#sessWs .pbtn')) x.classList.toggle('on', x === b); renderSessions(); };
      }
      for (const b of main.querySelectorAll('#sessSort .pbtn')) {
        b.onclick = () => { monSessSort = b.dataset.s; for (const x of main.querySelectorAll('#sessSort .pbtn')) x.classList.toggle('on', x === b); renderSessions(); };
      }
    }
  };

  // =========================================================================
  // FEATURE 5: Prominent In-Window No-TUN Safety Net (Zero Overhead When Clean)
  // =========================================================================
  let noTunAlertHost = null;
  let noTunAlertThemeKey = '';
  let noTunAlertDismissed = false;

  const disposeNoTunAlert = () => {
    noTunAlertHost?.remove();
    noTunAlertHost = null;
    noTunAlertThemeKey = '';
  };

  const syncNoTunAlert = () => {
    const nt = live?.noTun;
    const shouldShow = Boolean(!disposed && nt?.needsRelaunch && !noTunAlertDismissed);
    if (!shouldShow) { disposeNoTunAlert(); return; }

    const dark = isDarkTheme();
    const proxyMissing = nt?.proxyAlive === false;
    const tk = `${dark ? 'd' : 'l'}:${proxyMissing ? 0 : 1}`;
    if (noTunAlertHost && noTunAlertHost.isConnected && tk === noTunAlertThemeKey) return;

    disposeNoTunAlert();
    noTunAlertThemeKey = tk;
    noTunAlertHost = document.createElement('div');
    noTunAlertHost.id = 'agy-cockpit-notun-alert';
    noTunAlertHost.style.cssText = 'position:fixed;top:48px;left:50%;transform:translateX(-50%);z-index:2147483644;width:344px;max-width:calc(100vw - 32px);pointer-events:auto;';
    const sh = noTunAlertHost.attachShadow({ mode: 'open' });
    sh.innerHTML = `
      <style>
        ${nativeTokensCss(dark)}
        @keyframes slideIn { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: translateY(0); } }
        .box {
          border-radius: 6px; padding: 10px 12px; font-family: var(--c-font);
          background: var(--c-surface); color: var(--c-fg);
          border: 1px solid ${dark ? 'rgba(245,158,11,0.44)' : 'rgba(217,119,6,0.42)'};
          border-left: 3px solid var(--c-warn);
          box-shadow: var(--c-shadow); animation: slideIn 160ms var(--c-ease);
        }
        .hd { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
        .hl { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 650; color: var(--c-warn); letter-spacing: -0.01em; }
        .xbtn {
          border: 0; background: transparent; color: var(--c-fg-muted); cursor: pointer;
          padding: 2px; border-radius: 4px; display: inline-flex; align-items: center;
        }
        .xbtn:hover { color: var(--c-fg); background: var(--c-hover); }
        .desc { font-size: 11.5px; line-height: 1.45; color: var(--c-fg-sec); margin: 0 0 9px; }
        .acts { display: flex; gap: 6px; }
        .btn {
          height: 26px; padding: 0 10px; border-radius: 4px; border: 1px solid var(--c-border);
          background: var(--c-well); color: var(--c-fg-sec); font-family: inherit; font-size: 11.5px; font-weight: 500;
          cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
          transition: background 120ms ease, color 120ms ease, border-color 120ms ease, transform 90ms var(--c-ease);
        }
        .btn:hover { background: var(--c-hover); color: var(--c-fg); }
        .btn:active { transform: scale(0.97); }
        .btn.pri { background: #f59e0b; border-color: #d97706; color: #0f172a; font-weight: 650; }
        .btn.pri:hover { background: #fbbf24; border-color: #d97706; color: #0f172a; }
      </style>
      <div class="box" role="alert">
        <div class="hd">
          <span class="hl">${svgIcon('alert', 14)}<span>${proxyMissing ? 'No System Proxy detected' : 'No-TUN proxy inactive'}</span></span>
          <button type="button" class="xbtn" id="ntClose" aria-label="Keep direct" title="Keep direct">${svgIcon('close', 12)}</button>
        </div>
        <p class="desc">${proxyMissing ? 'Enable System Proxy in your proxy app first, then relaunch in No-TUN.' : 'Opened directly without your local proxy. Relaunch in No-TUN while TUN is off.'}</p>
        <div class="acts">
          <button type="button" class="btn pri" id="ntRelaunch">Relaunch in No-TUN</button>
          <button type="button" class="btn" id="ntKeep">Keep direct</button>
        </div>
      </div>
    `;
    const dismiss = () => { noTunAlertDismissed = true; disposeNoTunAlert(); showToast('Keeping direct connection'); };
    sh.getElementById('ntClose').onclick = dismiss;
    sh.getElementById('ntKeep').onclick = dismiss;
    sh.getElementById('ntRelaunch').onclick = async () => {
      const btn = sh.getElementById('ntRelaunch');
      btn.textContent = 'Relaunching…';
      btn.disabled = true;
      const res = await invokeSidecarAsync({ action: 'relaunchNoTun' }, 5000);
      showToast(res?.message || (res?.ok ? 'Relaunching…' : 'Could not relaunch'), !res?.ok);
      if (!res?.ok) { btn.textContent = 'Relaunch in No-TUN'; btn.disabled = false; }
    };
    document.documentElement.appendChild(noTunAlertHost);
  };

  // Subtle No-TUN status indicator aligned cleanly next to "Settings" in the sidebar footer
  let noTunChipHost = null;
  let noTunChipRefs = null;
  let noTunChipThemeKey = '';

  const disposeNoTunChip = () => {
    noTunChipHost?.remove();
    noTunChipHost = null;
    noTunChipRefs = null;
    noTunChipThemeKey = '';
  };

  const syncNoTunFooterChip = () => {
    const nt = live?.noTun;
    const active = Boolean(nt?.proxyInjected);
    const tunOn = Boolean(!active && nt?.enabled && nt?.tunActive);
    const warn = Boolean(!active && !tunOn && nt?.needsRelaunch);
    if (disposed || (!active && !tunOn && !warn)) { disposeNoTunChip(); return; }

    const settingsBtn = document.querySelector('button[data-testid="settings-button"]');
    const footerWrap = settingsBtn?.parentElement;
    if (!settingsBtn || !footerWrap) return;

    if (getComputedStyle(footerWrap).position === 'static') {
      footerWrap.style.position = 'relative';
    }
    const dark = isDarkTheme();
    const tk = dark ? 'd' : 'l';
    if (!noTunChipHost || !noTunChipHost.isConnected || noTunChipHost.parentElement !== footerWrap) {
      disposeNoTunChip();
      noTunChipHost = document.createElement('div');
      noTunChipHost.id = 'agy-cockpit-notun-chip';
      noTunChipHost.style.cssText = 'position:absolute;right:8px;transform:translateY(-50%);z-index:3;pointer-events:auto;';
      noTunChipHost.attachShadow({ mode: 'open' });
      footerWrap.appendChild(noTunChipHost);
      noTunChipThemeKey = '';
      noTunChipRefs = null;
    }
    noTunChipHost.style.top = `${Math.round(settingsBtn.offsetTop + settingsBtn.offsetHeight / 2)}px`;

    if (tk !== noTunChipThemeKey || !noTunChipRefs) {
      noTunChipThemeKey = tk;
      const sh = noTunChipHost.shadowRoot;
      sh.innerHTML = `
        <style>
          ${nativeTokensCss(dark)}
          .chip {
            display: inline-flex; align-items: center; gap: 4px; height: 19px; padding: 0 6px;
            border-radius: 4px; border: 1px solid var(--c-border-subtle); background: var(--c-well);
            color: var(--c-fg-muted); font-family: var(--c-font); font-size: 10px; font-weight: 600;
            letter-spacing: 0.01em; cursor: pointer;
            transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
          }
          .chip:hover { background: var(--c-hover); border-color: var(--c-border); color: var(--c-fg); }
          .chip.warn { color: var(--c-warn); border-color: ${dark ? 'rgba(245,158,11,0.38)' : 'rgba(217,119,6,0.38)'}; }
          .dot { width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0; background: var(--c-ok); }
          .chip.warn .dot { background: var(--c-warn); }
        </style>
        <button type="button" class="chip" id="btn"><span class="dot"></span><span id="lbl">No-TUN</span></button>
      `;
      noTunChipRefs = { btn: sh.getElementById('btn'), lbl: sh.getElementById('lbl') };
      noTunChipRefs.btn.onclick = ev => {
        ev.preventDefault(); ev.stopPropagation();
        const cur = live?.noTun;
        if (cur?.proxyInjected) {
          showToast(`No-TUN active via ${cur.proxyUrl || 'local proxy'}`);
        } else if (cur?.tunActive) {
          showToast('TUN mode active (enable System Proxy to switch to No-TUN)');
        } else if (cur?.needsRelaunch) {
          noTunAlertDismissed = false;
          syncNoTunAlert();
        }
      };
    }
    noTunChipRefs.btn.classList.toggle('warn', warn);
    noTunChipRefs.lbl.textContent = active ? 'No-TUN' : tunOn ? 'TUN' : 'Direct';
    noTunChipRefs.btn.title = active
      ? `No-TUN proxy active (${nt.proxyUrl || 'local proxy'})`
      : tunOn
        ? 'TUN mode active — turn on System Proxy and relaunch to use No-TUN'
        : 'Opened directly without No-TUN proxy — click to relaunch';
  };

  // ---------------- Sidebar Enhancements: Action Needed & Hide Archive ----------------
  let hostRulesEl = null;
  let lastHostRulesKey = '';
  let menuInjectTimers = [];

  const clearMenuInjectTimers = () => {
    for (const t of menuInjectTimers) clearTimeout(t);
    menuInjectTimers = [];
  };

  const toggleActionNeededId = cid => {
    if (!cid) return;
    const list = Array.isArray(settings.actionNeededIds) ? settings.actionNeededIds : [];
    const has = list.includes(cid);
    const next = has ? list.filter(x => x !== cid) : [cid, ...list].slice(0, 200);
    pushSetting({ actionNeededIds: next });
    showToast(has ? 'Cleared Action Needed' : 'Marked as Action Needed');
  };

  const toggleAutoResumeId = (cid, explicitEnabled) => {
    if (!cid) return;
    const armed = { ...(live?.autoResume?.armed || {}) };
    const wasOn = Boolean(armed[cid]);
    const nextOn = typeof explicitEnabled === 'boolean' ? explicitEnabled : !wasOn;
    if (nextOn) armed[cid] = armed[cid] || { state: 'armed', pool: 'auto', window: '5h', resetInHuman: '' };
    else delete armed[cid];
    live = { ...live, autoResume: { ...(live?.autoResume || {}), armed } };
    syncSidebarRules();
    syncComposerPill();
    showToast(nextOn ? 'Auto-Resume enabled for this chat' : 'Auto-Resume turned off');
    invokeSidecar({ action: 'toggleAutoResume', conversationId: cid, enabled: nextOn });
  };

  const injectActionMenuItem = cid => {
    const actOn = settings.actionNeededEnabled !== false;
    const arOn = settings.autoResumeEnabled !== false;
    if (disposed || (!actOn && !arOn) || !cid) return false;
    const anchor = document.querySelector('[data-testid="conversation-mark-read-menu-item"]');
    const parent = anchor?.parentElement;
    if (!anchor || !parent) return false;
    parent.querySelector('#agy-cockpit-action-item')?.remove();
    parent.querySelector('#agy-cockpit-resume-item')?.remove();
    const dark = isDarkTheme();
    const mkItem = (id, col, svg, label, fn) => {
      const it = document.createElement('div');
      it.id = id;
      it.setAttribute('role', 'menuitem');
      it.setAttribute('tabindex', '-1');
      it.className = anchor.className || '';
      it.style.cssText = 'cursor:pointer;display:flex;align-items:center;gap:8px;';
      it.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="${col}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0">${svg}</svg><span style="color:${col};font-weight:500">${label}</span>`;
      it.onpointerenter = () => it.setAttribute('data-highlighted', '');
      it.onpointerleave = () => it.removeAttribute('data-highlighted');
      it.addEventListener('click', ev => {
        ev.preventDefault(); ev.stopPropagation();
        fn();
        it.remove();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      }, true);
      return it;
    };
    let tail = anchor;
    if (actOn) {
      const flagged = Array.isArray(settings.actionNeededIds) && settings.actionNeededIds.includes(cid);
      const it = mkItem('agy-cockpit-action-item', dark ? '#f87171' : '#dc2626', '<path d="M3.5 14V2.5M3.5 3h8l-1.6 2.75L11.5 8.5h-8"/>', flagged ? 'Clear Action Needed' : 'Action Needed', () => toggleActionNeededId(cid));
      tail.insertAdjacentElement('afterend', it);
      tail = it;
    }
    if (arOn) {
      const armed = Boolean(live?.autoResume?.armed?.[cid]);
      const it = mkItem('agy-cockpit-resume-item', dark ? '#34d399' : '#059669', '<path d="M13 8a5 5 0 1 1-1.46-3.54"/><path d="M13 3v2.5h-2.5"/>', armed ? 'Turn off Auto-Resume' : 'Auto-Resume on Reset', () => toggleAutoResumeId(cid));
      tail.insertAdjacentElement('afterend', it);
    }
    return true;
  };

  const scheduleMenuInject = cid => {
    clearMenuInjectTimers();
    for (const ms of [20, 70, 160, 300]) {
      menuInjectTimers.push(setTimeout(() => {
        if (injectActionMenuItem(cid)) clearMenuInjectTimers();
      }, ms));
    }
  };

  const ROW_SEL = '[data-testid="conversation-row-sidebar"]';
  const onSidebarMenuTrigger = ev => {
    if (disposed || (settings.actionNeededEnabled === false && settings.autoResumeEnabled === false)) return;
    const t = ev.target;
    const row = t?.closest?.(ROW_SEL);
    if (!row || (ev.type === 'pointerdown' && !t.closest('[data-testid="conversation-kebab"]'))) return;
    const cid = row.getAttribute('data-cascade-id');
    if (cid) scheduleMenuInject(cid);
  };
  window.addEventListener('pointerdown', onSidebarMenuTrigger, true);
  window.addEventListener('contextmenu', onSidebarMenuTrigger, true);

  const syncSidebarRules = () => {
    if (disposed) return;
    const dark = isDarkTheme();
    const hideArch = Boolean(settings.hideArchiveButton);
    const actOn = settings.actionNeededEnabled !== false;
    const arOn = settings.autoResumeEnabled !== false;
    const key = `${dark ? 'd' : 'l'}|${hideArch ? 1 : 0}|${actOn ? 1 : 0}|${arOn ? 1 : 0}`;

    if (key !== lastHostRulesKey || (hostRulesEl && !hostRulesEl.isConnected)) {
      lastHostRulesKey = key;
      if (!hideArch && !actOn && !arOn) {
        hostRulesEl?.remove();
        hostRulesEl = null;
      } else {
        if (!hostRulesEl || !hostRulesEl.isConnected) {
          hostRulesEl = document.getElementById('agy-cockpit-host-rules') || document.createElement('style');
          hostRulesEl.id = 'agy-cockpit-host-rules';
          (document.head || document.documentElement).appendChild(hostRulesEl);
        }
        const m = `${ROW_SEL}:is([data-cockpit-action="1"],:has([data-testid="attention-dot"]))`;
        const bar = dark ? '#ef4444' : '#dc2626';
        const bg = dark ? 'rgba(239,68,68,.14)' : 'rgba(220,38,38,.09)';
        const bgH = dark ? 'rgba(239,68,68,.22)' : 'rgba(220,38,38,.15)';
        const rBg = dark ? '#2a171b' : '#fae9ea';
        const rBgH = dark ? '#361b21' : '#f5d8da';
        const fg = dark ? '#fca5a5' : '#b91c1c';
        const ring = dark ? 'rgba(239,68,68,.42)' : 'rgba(220,38,38,.36)';
        let css = hideArch ? '[data-testid="conversation-archive-button"]{display:none!important}' : '';
        if (actOn) {
          css += `${m}{background:${bg}!important;--row-bg:${rBg}!important;box-shadow:inset 2px 0 0 ${bar}!important}`
            + `${m}:hover{background:${bgH}!important;--row-bg:${rBgH}!important}`
            + `${m}[data-selected="true"]{background:${bgH}!important;--row-bg:${rBgH}!important;box-shadow:inset 2px 0 0 ${bar},inset 0 0 0 1px ${ring}!important}`
            + `${m} span.truncate{color:${fg}!important;font-weight:500}`
            + `${ROW_SEL}[data-cockpit-action="1"]>div:first-of-type::before{content:"";width:6px;height:6px;border-radius:50%;background:${bar};box-shadow:0 0 0 2px ${dark ? 'rgba(239,68,68,.24)' : 'rgba(220,38,38,.2)'};flex-shrink:0}`
            + `${ROW_SEL} [data-testid="attention-dot"],${ROW_SEL} [data-testid="attention-dot"]>span{background:${bar}!important}`;
        }
        if (arOn) {
          const ar = `${ROW_SEL}[data-cockpit-resume]`;
          const g1 = dark ? 'rgba(16,185,129,.24)' : 'rgba(5,150,105,.18)';
          const g2 = dark ? 'rgba(16,185,129,.09)' : 'rgba(5,150,105,.07)';
          const g1h = dark ? 'rgba(16,185,129,.32)' : 'rgba(5,150,105,.25)';
          const g2h = dark ? 'rgba(16,185,129,.12)' : 'rgba(5,150,105,.10)';
          const gEdge = dark ? '#10b981' : '#059669';
          const gWait = dark ? '#34d399' : '#059669';
          css += `${ar}{position:relative!important}`
            + `${ar}::after{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:2;background:linear-gradient(270deg,${g1} 0%,${g2} 36%,transparent 76%);box-shadow:inset -2px 0 0 ${gEdge}}`
            + `${ar}:is(:hover,[data-selected="true"])::after{background:linear-gradient(270deg,${g1h} 0%,${g2h} 40%,transparent 80%)}`
            + `${ROW_SEL}[data-cockpit-resume="wait"]::after{background:linear-gradient(270deg,${g1h} 0%,${g2h} 42%,transparent 82%);box-shadow:inset -2.5px 0 0 ${gWait}}`;
        }
        hostRulesEl.textContent = css;
      }
    }

    const flagged = actOn && settings.actionNeededIds?.length ? new Set(settings.actionNeededIds) : null;
    const armedMap = arOn && live?.autoResume?.armed ? live.autoResume.armed : null;
    for (const row of document.querySelectorAll(ROW_SEL)) {
      const cid = row.getAttribute('data-cascade-id');
      const on = Boolean(flagged?.has(cid));
      if (on !== (row.getAttribute('data-cockpit-action') === '1')) {
        if (on) row.setAttribute('data-cockpit-action', '1');
        else row.removeAttribute('data-cockpit-action');
      }
      const arInfo = cid && armedMap ? armedMap[cid] : null;
      const arVal = arInfo ? (arInfo.state === 'waiting_reset' ? 'wait' : '1') : '';
      if ((row.getAttribute('data-cockpit-resume') || '') !== arVal) {
        if (arVal) row.setAttribute('data-cockpit-resume', arVal);
        else row.removeAttribute('data-cockpit-resume');
      }
    }
  };

  const submitPrompt = async (targetCid, text) => {
    if (disposed || !targetCid || !text || readConversationId() !== targetCid) return false;
    const ctrl = readComposerControl();
    if (!ctrl || isBusy(ctrl)) return false;
    const editor = ctrl.ib.querySelector('[contenteditable="true"]');
    if (!editor || (editor.textContent || '').trim()) return false;
    try {
      editor.focus();
      document.execCommand('insertText', false, String(text));
      await new Promise(r => setTimeout(r, 120));
      const sendBtn = ctrl.ib.querySelector('button[data-testid="send-button"]');
      if (sendBtn && !sendBtn.disabled) sendBtn.click();
      else editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      return true;
    } catch { return false; }
  };

  // ---------------- Lightweight Periodic Sync (Zero Global DOM Observer) ----------------
  const safe = fn => { try { fn(); } catch {} };
  const syncAll = () => {
    if (disposed) return;
    safe(syncMonitorNav);
    safe(syncSidebarDock);
    safe(syncComposerPill);
    safe(syncThoughtCard);
    safe(syncNoTunAlert);
    safe(syncNoTunFooterChip);
    safe(syncSidebarRules);
  };

  const syncTimer = setInterval(syncAll, 1200);
  const compactTimer = setInterval(() => safe(checkAutoCompact), 600);
  syncAll();

  const api = {
    owner,
    hash,
    readConversationId,
    openMonitor() { void openMonitor(); return true; },
    triggerCompact: opts => triggerCompact(opts),
    submitPrompt: (cid, text) => submitPrompt(cid, text),
    updateSettings(next, meta) {
      if (!next || typeof next !== 'object') return false;
      const fromSidecar = meta && typeof meta.sidecarRev === 'number' && meta.sidecarRev > lastSidecarRev;
      if (fromSidecar) lastSidecarRev = meta.sidecarRev;
      else if (meta && typeof meta.ackClientRev === 'number' && meta.ackClientRev < localRev) return false;
      if (dockDragging && !fromSidecar) return false;
      const prevAuto = settings.autoCompactEnabled;
      const prevNoTun = settings.noTunEnabled;
      settings = { ...settings, ...next };
      if (settings.autoCompactEnabled && !prevAuto) lastCompactByConv.clear();
      if (settings.noTunEnabled && !prevNoTun) noTunAlertDismissed = false;
      if (settings.modelPickerEnabled === false && modelPopoverHost) closeModelPopover();
      syncAll();
      return true;
    },
    updateQuotas(nextQuotas) {
      if (!Array.isArray(nextQuotas)) return false;
      live = { ...live, quotas: nextQuotas };
      safe(syncSidebarDock);
      return true;
    },
    updateLive(next) {
      if (!next || typeof next !== 'object') return false;
      live = { ...live, ...next, quotas: Array.isArray(next.quotas) ? next.quotas : live.quotas };
      safe(syncSidebarDock);
      safe(syncComposerPill);
      safe(updateMonitorNavBadge);
      safe(syncThoughtCard);
      safe(syncNoTunAlert);
      safe(syncNoTunFooterChip);
      safe(syncSidebarRules);
      return true;
    },
    resolveInvoke(replyId, data) {
      const fn = pendingInvokes.get(replyId);
      if (!fn) return false;
      pendingInvokes.delete(replyId);
      fn(data);
      return true;
    },
    notify(msg, isError) { showToast(msg, Boolean(isError)); },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(syncTimer);
      clearInterval(compactTimer);
      clearTimeout(autoCompactTimer);
      clearTimeout(toastTimer);
      clearMenuInjectTimers();
      closeModelPopover();
      closeMonitor();
      disposeThought();
      disposeNoTunAlert();
      disposeNoTunChip();
      hostRulesEl?.remove();
      hostRulesEl = null;
      for (const r of document.querySelectorAll('[data-cockpit-action]')) r.removeAttribute('data-cockpit-action');
      for (const r of document.querySelectorAll('[data-cockpit-resume]')) r.removeAttribute('data-cockpit-resume');
      document.getElementById('agy-cockpit-action-item')?.remove();
      document.getElementById('agy-cockpit-resume-item')?.remove();
      dockHost?.remove();
      pillHost?.remove();
      monitorNavBtn?.remove();
      toastHost?.remove();
      window.removeEventListener('click', onCancelBtnClick, true);
      window.removeEventListener('pointerdown', onSidebarMenuTrigger, true);
      window.removeEventListener('contextmenu', onSidebarMenuTrigger, true);
      window.removeEventListener('pointerdown', onTrigDown, true);
      window.removeEventListener('mousedown', onTrigMouse, true);
      window.removeEventListener('mouseup', onTrigMouse, true);
      window.removeEventListener('click', onTrigClick, true);
      window.removeEventListener('keydown', onTrigKey, true);
      if (globalThis.__agyCockpitRuntime === api) delete globalThis.__agyCockpitRuntime;
    },
  };

  globalThis.__agyCockpitRuntime = api;
  return true;
}
