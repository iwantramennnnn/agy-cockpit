import { execFile, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect as netConnect } from 'node:net';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { promisify } from 'node:util';
import { ensureLoopbackNoProxy, loopbackFetch } from './loopback_fetch.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,[::1],::1,0.0.0.0,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,.local';
export const NOTUN_APP_NAME = 'Antigravity (No-TUN).app';
export const COMMON_PROXY_PORTS = [
  { port: 7897, label: 'Clash Verge / Mihomo' },
  { port: 7890, label: 'Clash / ClashX' },
  { port: 6152, label: 'Surge' },
  { port: 10809, label: 'v2rayN (HTTP)' },
  { port: 7891, label: 'Clash Mixed' },
  { port: 20171, label: 'v2rayA' },
  { port: 1087, label: 'Shadowsocks / ClashX' },
  { port: 10808, label: 'v2ray / V2Box' },
  { port: 8080, label: 'Local HTTP Proxy' },
];

export function getNoTunDir(configDir = join(homedir(), '.gemini', 'config', 'agy-cockpit')) {
  return join(configDir, 'notun');
}

export function normalizeProxyUrl(raw) {
  let s = String(raw || '').trim();
  if (!s || /[\r\n\0"'`$<>|&;\\]/.test(s)) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  try {
    const u = new URL(s);
    if (!['http:', 'https:', 'socks5:', 'socks5h:', 'socks:'].includes(u.protocol)) return '';
    const portNum = Number(u.port);
    if (!u.hostname || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return '';
    const auth = u.username ? `${u.username}${u.password ? ':' + u.password : ''}@` : '';
    const proto = u.protocol === 'socks:' ? 'socks5:' : u.protocol;
    return `${proto}//${auth}${u.hostname}:${portNum}`;
  } catch {
    return '';
  }
}

export function parseProxyHostPort(proxyUrl) {
  const norm = normalizeProxyUrl(proxyUrl);
  if (!norm) return null;
  try {
    const u = new URL(norm);
    const auth = u.username ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password || '')}` : '';
    return { url: norm, protocol: u.protocol.replace(':', ''), host: u.hostname, port: Number(u.port), auth };
  } catch {
    return null;
  }
}

export function probeLocalPort(host, port, timeoutMs = 70) {
  return new Promise(resolve => {
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    const sock = netConnect({ host, port });
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

export function parseMacScutilProxy(stdout = '') {
  const txt = String(stdout || '');
  const get = key => {
    const m = new RegExp(`\\b${key}\\s*:\\s*([^\\r\\n]+)`).exec(txt);
    return m ? m[1].trim() : '';
  };
  const pacEnabled = get('ProxyAutoConfigEnable') === '1';
  const pacUrl = pacEnabled ? get('ProxyAutoConfigURLString') : '';
  let url = '';
  let protocol = '';
  if (get('HTTPSEnable') === '1' && get('HTTPSProxy') && get('HTTPSPort')) {
    url = normalizeProxyUrl(`http://${get('HTTPSProxy')}:${get('HTTPSPort')}`);
    protocol = 'http';
  } else if (get('HTTPEnable') === '1' && get('HTTPProxy') && get('HTTPPort')) {
    url = normalizeProxyUrl(`http://${get('HTTPProxy')}:${get('HTTPPort')}`);
    protocol = 'http';
  } else if (get('SOCKSEnable') === '1' && get('SOCKSProxy') && get('SOCKSPort')) {
    url = normalizeProxyUrl(`socks5://${get('SOCKSProxy')}:${get('SOCKSPort')}`);
    protocol = 'socks5';
  }
  return { enabled: Boolean(url), url, protocol, pacEnabled, pacUrl };
}

export async function readMacSystemProxy(execFileImpl = execFileAsync) {
  if (process.platform !== 'darwin') {
    const envUrl = normalizeProxyUrl(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '');
    return { enabled: Boolean(envUrl), url: envUrl, protocol: envUrl.startsWith('socks') ? 'socks5' : 'http', pacEnabled: false, pacUrl: '' };
  }
  try {
    const { stdout } = await execFileImpl('/usr/sbin/scutil', ['--proxy'], { timeout: 1500 });
    return parseMacScutilProxy(stdout);
  } catch {
    return { enabled: false, url: '', protocol: '', pacEnabled: false, pacUrl: '' };
  }
}

export async function scanListeningProxies(osProxy = null, probeImpl = probeLocalPort) {
  const seen = new Set();
  const cands = [];
  const add = (host, port, label, source, protocol = 'http') => {
    const key = `${host}:${port}`;
    if (!port || seen.has(key)) return;
    seen.add(key);
    const scheme = protocol.startsWith('socks') ? 'socks5' : 'http';
    cands.push({ host, port, label, source, protocol: scheme, url: `${scheme}://${host}:${port}` });
  };
  if (osProxy?.url) {
    const p = parseProxyHostPort(osProxy.url);
    if (p) add(p.host, p.port, 'macOS System Proxy', 'system', p.protocol);
  }
  for (const item of COMMON_PROXY_PORTS) {
    add('127.0.0.1', item.port, item.label, 'scan', 'http');
  }
  const results = await Promise.all(cands.map(async c => ({ ...c, alive: await probeImpl(c.host, c.port, 70) })));
  return results.filter(r => r.alive);
}

export function detectActiveTunAdapter(ifaces = networkInterfaces()) {
  const adapters = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    const addrs = Array.isArray(list) ? list : [];
    const ipv4 = addrs.find(a => a && !a.internal && a.family === 'IPv4')?.address || '';
    const hasFakeIp = ipv4.startsWith('198.18.') || ipv4.startsWith('198.19.');
    const hasTunName = /^(utun\d+|tun\d+|clash|mihomo|sing-?tun|flclash|nekobox)$/i.test(name);
    // macOS creates idle utun0..utun3 for Apple Back-to-My-Mac / iCloud; only flag utun with an active non-link-local IPv4
    const activeMacUtun = /^utun\d+$/i.test(name) && Boolean(ipv4) && !ipv4.startsWith('169.254.');
    if (hasFakeIp || (hasTunName && (!/^utun/i.test(name) || activeMacUtun))) {
      adapters.push({ name, address: ipv4 });
    }
  }
  return { active: adapters.length > 0, adapters };
}

export function detectRunningProcessProxy(env = process.env) {
  const proxyUrl = normalizeProxyUrl(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || '');
  return {
    injected: Boolean(proxyUrl),
    proxyUrl,
    noProxy: String(env.NO_PROXY || env.no_proxy || ''),
    nodeUseEnvProxy: String(env.NODE_USE_ENV_PROXY || '') === '1',
    launchedByNoTun: String(env.AGY_COCKPIT_NOTUN || '') === '1',
  };
}

export function resolveAntigravityBinary(existsImpl = existsSync, home = homedir()) {
  for (const cand of [
    '/Applications/Antigravity.app/Contents/MacOS/Antigravity',
    join(home, 'Applications', 'Antigravity.app', 'Contents', 'MacOS', 'Antigravity'),
  ]) {
    if (existsImpl(cand)) return cand;
  }
  return '';
}

export function resolveAntigravityIcon(existsImpl = existsSync, home = homedir()) {
  for (const cand of [
    '/Applications/Antigravity.app/Contents/Resources/icon.icns',
    join(home, 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'icon.icns'),
  ]) {
    if (existsImpl(cand)) return cand;
  }
  return '';
}

/**
 * Performs a real HTTP CONNECT + TLS request directly through the local HTTP proxy.
 * Works with TUN completely OFF and verifies actual proxy exit reachability.
 */
export function httpConnectTlsRequest({ proxyUrl, targetHost, targetPort = 443, path = '/', method = 'HEAD', timeoutMs = 8000 }) {
  const parsed = parseProxyHostPort(proxyUrl);
  if (!parsed) {
    return Promise.resolve({ ok: false, error: 'Invalid proxy URL (expected e.g. http://127.0.0.1:7897)' });
  }
  if (parsed.protocol.startsWith('socks')) {
    const t0 = Date.now();
    return probeLocalPort(parsed.host, parsed.port, 500).then(alive => (
      alive
        ? { ok: true, latencyMs: Date.now() - t0, proxyUrl: parsed.url, targetHost, warning: 'SOCKS5 port is reachable, but HTTP/Mixed proxy port is recommended for Node subprocesses.' }
        : { ok: false, error: `Cannot reach ${parsed.host}:${parsed.port}. Start your proxy app first.` }
    ));
  }

  return new Promise(resolve => {
    const t0 = Date.now();
    let settled = false;
    let rawSock = null;
    let tlsSock = null;
    const finish = res => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { tlsSock?.destroy(); } catch {}
      try { rawSock?.destroy(); } catch {}
      resolve(res);
    };
    const timer = setTimeout(() => finish({ ok: false, error: `Timed out after ${timeoutMs}ms via ${parsed.host}:${parsed.port}` }), timeoutMs);

    rawSock = netConnect({ host: parsed.host, port: parsed.port });
    rawSock.once('error', err => finish({ ok: false, error: `Local proxy ${parsed.host}:${parsed.port} refused connection (${err.code || err.message})` }));
    rawSock.once('connect', () => {
      const authHdr = parsed.auth ? `Proxy-Authorization: Basic ${Buffer.from(parsed.auth, 'utf8').toString('base64')}\r\n` : '';
      rawSock.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${authHdr}Proxy-Connection: Keep-Alive\r\n\r\n`);
      let hdr = '';
      const onHdr = chunk => {
        hdr += chunk.toString('latin1');
        const end = hdr.indexOf('\r\n\r\n');
        if (end === -1) return;
        rawSock.off('data', onHdr);
        rawSock.pause();
        const statusLine = hdr.slice(0, hdr.indexOf('\r\n'));
        const code = Number((/HTTP\/\d\.\d\s+(\d{3})/.exec(statusLine) || [])[1]) || 0;
        if (code !== 200) {
          return finish({ ok: false, error: `Proxy CONNECT rejected: ${statusLine || 'unknown response'}` });
        }
        tlsSock = tlsConnect({ socket: rawSock, servername: targetHost });
        tlsSock.once('error', err => finish({ ok: false, error: `TLS handshake failed: ${err.message}` }));
        tlsSock.once('secureConnect', () => {
          const tReq = Date.now();
          tlsSock.write(`${method} ${path} HTTP/1.1\r\nHost: ${targetHost}\r\nUser-Agent: agy-cockpit/1.0\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n`);
          let buf = '';
          const finalizeGet = () => {
            const sep = buf.indexOf('\r\n\r\n');
            const nl = buf.indexOf('\r\n');
            const firstLine = nl === -1 ? buf : buf.slice(0, nl);
            const httpStatus = Number((/HTTP\/\d\.\d\s+(\d{3})/.exec(firstLine) || [])[1]) || 0;
            const body = sep === -1 ? '' : buf.slice(sep + 4);
            const now = Date.now();
            finish({ ok: httpStatus > 0, httpStatus, latencyMs: now - t0, rttMs: Math.max(1, now - tReq), proxyUrl: parsed.url, targetHost, body });
          };
          tlsSock.on('data', d => {
            if (buf.length < 32_768) buf += d.toString('utf8');
            if (method === 'HEAD') {
              const nl = buf.indexOf('\r\n');
              if (nl !== -1) {
                const httpStatus = Number((/HTTP\/\d\.\d\s+(\d{3})/.exec(buf.slice(0, nl)) || [])[1]) || 0;
                const now = Date.now();
                finish({ ok: httpStatus > 0, httpStatus, latencyMs: now - t0, rttMs: Math.max(1, now - tReq), proxyUrl: parsed.url, targetHost });
              }
            } else if (buf.length >= 32_768) {
              finalizeGet();
            }
          });
          tlsSock.once('end', finalizeGet);
          tlsSock.once('close', finalizeGet);
        });
      };
      rawSock.on('data', onHdr);
    });
  });
}

export async function testNoTunConnectivity(proxyUrl) {
  const parsed = parseProxyHostPort(proxyUrl);
  if (!parsed) return { ok: false, error: 'No local proxy detected. Turn on System Proxy or enter a proxy URL.' };

  const [googleRes, traceRes, loopbackRes] = await Promise.all([
    httpConnectTlsRequest({ proxyUrl: parsed.url, targetHost: 'daily-cloudcode-pa.googleapis.com', path: '/', method: 'HEAD', timeoutMs: 8000 }),
    parsed.protocol.startsWith('socks')
      ? Promise.resolve({ ok: false })
      : httpConnectTlsRequest({ proxyUrl: parsed.url, targetHost: 'www.cloudflare.com', path: '/cdn-cgi/trace', method: 'GET', timeoutMs: 6000 }),
    verifyLoopbackImmunity(),
  ]);

  let exitIp = '';
  let exitLoc = '';
  if (traceRes?.ok && traceRes.body) {
    exitIp = (/^ip=(.+)$/m.exec(traceRes.body) || [])[1]?.trim() || '';
    exitLoc = (/^loc=(.+)$/m.exec(traceRes.body) || [])[1]?.trim() || '';
  }

  return {
    ok: Boolean(googleRes.ok),
    proxyUrl: parsed.url,
    latencyMs: googleRes.latencyMs || null,
    rttMs: googleRes.rttMs || null,
    httpStatus: googleRes.httpStatus || 0,
    exitIp,
    exitLoc,
    loopbackMs: loopbackRes.ms,
    loopbackOk: loopbackRes.ok,
    warning: googleRes.warning || '',
    error: googleRes.error || '',
  };
}

export async function verifyLoopbackImmunity() {
  const srv = createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
  try {
    await new Promise((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', resolve);
    });
    const { port } = srv.address();
    ensureLoopbackNoProxy();
    const t0 = Date.now();
    const res = await loopbackFetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(1500) });
    const txt = await res.text();
    return { ok: res.ok && txt === 'ok', ms: Math.max(0, Date.now() - t0) };
  } catch {
    return { ok: false, ms: -1 };
  } finally {
    try { srv.close(); } catch {}
  }
}

// ---------------- macOS Shell Scripts & Distinct NO-TUN Icon Builder ----------------

const POSIX_PROXY_FUNCS = `
json_str() {
  local key="$1"
  [ -f "$CFG" ] || return 0
  sed -n "s/^[[:space:]]*\\"$key\\"[[:space:]]*:[[:space:]]*\\"\\([^\\"]*\\)\\".*/\\1/p" "$CFG" | head -n 1
}
normalize_proxy_url() {
  local raw="$1"
  raw="$(printf '%s' "$raw" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  [ -n "$raw" ] || return 0
  case "$raw" in
    *://*) printf '%s\\n' "$raw" ;;
    *) printf 'http://%s\\n' "$raw" ;;
  esac
}
port_alive() {
  local host="$1" port="$2"
  [ -n "$host" ] && [ -n "$port" ] || return 1
  case "$port" in *[!0-9]*|"") return 1 ;; esac
  /usr/bin/nc -z -G 1 "$host" "$port" >/dev/null 2>&1 && return 0
  return 1
}
url_alive() {
  local u="$1"
  [ -n "$u" ] || return 1
  local hp="\${u#*://}"
  hp="\${hp##*@}"
  hp="\${hp%%/*}"
  local h="\${hp%:*}" p="\${hp##*:}"
  h="\${h#[}"; h="\${h%]}"
  port_alive "$h" "$p"
}
read_macos_proxy() {
  local out
  out="$(/usr/sbin/scutil --proxy 2>/dev/null || true)"
  local en host port
  en="$(printf '%s\\n' "$out" | awk '$1=="HTTPSEnable"{print $3;exit}')"
  if [ "$en" = "1" ]; then
    host="$(printf '%s\\n' "$out" | awk '$1=="HTTPSProxy"{print $3;exit}')"
    port="$(printf '%s\\n' "$out" | awk '$1=="HTTPSPort"{print $3;exit}')"
    [ -n "$host" ] && [ -n "$port" ] && { echo "http://$host:$port"; return 0; }
  fi
  en="$(printf '%s\\n' "$out" | awk '$1=="HTTPEnable"{print $3;exit}')"
  if [ "$en" = "1" ]; then
    host="$(printf '%s\\n' "$out" | awk '$1=="HTTPProxy"{print $3;exit}')"
    port="$(printf '%s\\n' "$out" | awk '$1=="HTTPPort"{print $3;exit}')"
    [ -n "$host" ] && [ -n "$port" ] && { echo "http://$host:$port"; return 0; }
  fi
  en="$(printf '%s\\n' "$out" | awk '$1=="SOCKSEnable"{print $3;exit}')"
  if [ "$en" = "1" ]; then
    host="$(printf '%s\\n' "$out" | awk '$1=="SOCKSProxy"{print $3;exit}')"
    port="$(printf '%s\\n' "$out" | awk '$1=="SOCKSPort"{print $3;exit}')"
    [ -n "$host" ] && [ -n "$port" ] && { echo "socks5://$host:$port"; return 0; }
  fi
}
ensure_safe_no_proxy() {
  local np="$1"
  [ -n "$np" ] || np="${DEFAULT_NO_PROXY}"
  for host in "[::1]" "localhost" "127.0.0.1"; do
    case ",$np," in *",$host,"*) ;; *) np="$host,$np" ;; esac
  done
  printf '%s\\n' "$np"
}
read_macos_socks_proxy() {
  local out
  out="$(/usr/sbin/scutil --proxy 2>/dev/null || true)"
  local en host port
  en="$(printf '%s\n' "$out" | awk '$1=="SOCKSEnable"{print $3;exit}')"
  if [ "$en" = "1" ]; then
    host="$(printf '%s\n' "$out" | awk '$1=="SOCKSProxy"{print $3;exit}')"
    port="$(printf '%s\n' "$out" | awk '$1=="SOCKSPort"{print $3;exit}')"
    [ -n "$host" ] && [ -n "$port" ] && { echo "socks5://$host:$port"; return 0; }
  fi
}
resolve_live_proxy() {
  LIVE_PROXY=""
  LIVE_ALL_PROXY=""
  FROM_SYS=0
  CFG_SRC="$(json_str source)"
  CFG_URL="$(normalize_proxy_url "$(json_str proxyUrl)")"
  CFG_NOPROXY="$(ensure_safe_no_proxy "$(json_str noProxy)")"
  SYS_P="$(read_macos_proxy)"
  SYS_SOCKS="$(read_macos_socks_proxy)"
  if [ "$CFG_SRC" = "manual" ] && [ -n "$CFG_URL" ] && url_alive "$CFG_URL"; then
    LIVE_PROXY="$CFG_URL"
    [ -n "$SYS_P" ] && [ "$CFG_URL" = "$SYS_P" ] && FROM_SYS=1
  elif [ -n "$SYS_P" ] && url_alive "$SYS_P"; then
    LIVE_PROXY="$SYS_P"
    FROM_SYS=1
  elif [ -n "$CFG_URL" ] && url_alive "$CFG_URL"; then
    LIVE_PROXY="$CFG_URL"
  else
    for p in 7897 7890 6152 10809 7891 20171 1087 10808 8080; do
      if port_alive 127.0.0.1 "$p"; then LIVE_PROXY="http://127.0.0.1:$p"; break; fi
    done
  fi
  if [ -n "$SYS_SOCKS" ] && url_alive "$SYS_SOCKS"; then
    LIVE_ALL_PROXY="$SYS_SOCKS"
  elif [ -n "$LIVE_PROXY" ]; then
    LIVE_ALL_PROXY="$LIVE_PROXY"
  fi
}`;

export function buildMacNoTunLauncherSh() {
  return `#!/usr/bin/env bash
# AGY Cockpit macOS No-TUN Launcher (zero app.asar modification, zero TUN required)
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
DIR="$(cd "$(dirname "$0")" && pwd)"
CFG="$DIR/config.json"

FORCE_NOTUN=0
DIRECT_MODE=0
PASS_ARGS=()
for a in "$@"; do
  case "$a" in
    --force-notun) FORCE_NOTUN=1 ;;
    --direct) DIRECT_MODE=1 ;;
    *) PASS_ARGS+=("$a") ;;
  esac
done
${POSIX_PROXY_FUNCS}

CFG_EXE="$(json_str antigravityExe)"
if [ -z "$CFG_EXE" ] || [ ! -x "$CFG_EXE" ]; then
  if [ -x "/Applications/Antigravity.app/Contents/MacOS/Antigravity" ]; then
    CFG_EXE="/Applications/Antigravity.app/Contents/MacOS/Antigravity"
  elif [ -x "$HOME/Applications/Antigravity.app/Contents/MacOS/Antigravity" ]; then
    CFG_EXE="$HOME/Applications/Antigravity.app/Contents/MacOS/Antigravity"
  fi
fi
[ -n "$CFG_EXE" ] && [ -x "$CFG_EXE" ] || exit 2

HAS_CDP_PORT=0
HAS_CDP_ADDR=0
HAS_PROXY_FLAG=0
LAUNCH_ARGS=()
for x in "\${PASS_ARGS[@]}"; do
  LAUNCH_ARGS+=("$x")
  case "$x" in
    --remote-debugging-port*) HAS_CDP_PORT=1 ;;
    --remote-debugging-address*) HAS_CDP_ADDR=1 ;;
    --proxy-server=*) HAS_PROXY_FLAG=1 ;;
  esac
done
[ "$HAS_CDP_PORT" = "0" ] && LAUNCH_ARGS=("--remote-debugging-port=0" "\${LAUNCH_ARGS[@]}")
[ "$HAS_CDP_ADDR" = "0" ] && LAUNCH_ARGS+=("--remote-debugging-address=127.0.0.1")

if [ "$DIRECT_MODE" = "1" ]; then
  unset HTTP_PROXY http_proxy HTTPS_PROXY https_proxy ALL_PROXY all_proxy NODE_USE_ENV_PROXY AGY_COCKPIT_NOTUN
  nohup "$CFG_EXE" "\${LAUNCH_ARGS[@]}" </dev/null >/dev/null 2>&1 &
  exit 0
fi

CFG_ENABLED=1
if [ -f "$CFG" ] && grep -q '"enabled"[[:space:]]*:[[:space:]]*false' "$CFG" 2>/dev/null; then
  CFG_ENABLED=0
fi

if [ "$FORCE_NOTUN" = "1" ] || [ "$CFG_ENABLED" = "1" ]; then
  resolve_live_proxy
  if [ -n "$LIVE_PROXY" ]; then
    export HTTP_PROXY="$LIVE_PROXY"
    export http_proxy="$LIVE_PROXY"
    export HTTPS_PROXY="$LIVE_PROXY"
    export https_proxy="$LIVE_PROXY"
    if [ -n "$LIVE_ALL_PROXY" ]; then
      export ALL_PROXY="$LIVE_ALL_PROXY"
      export all_proxy="$LIVE_ALL_PROXY"
    fi
    export NO_PROXY="$CFG_NOPROXY"
    export no_proxy="$CFG_NOPROXY"
    export NODE_USE_ENV_PROXY="1"
    export AGY_COCKPIT_NOTUN="1"
    # When macOS System Proxy is ON, let Electron use native CFNetwork so Cloud Conversations & WebSockets stay 100% compatible.
    if [ "$FROM_SYS" != "1" ] && [ "$HAS_PROXY_FLAG" = "0" ]; then
      LAUNCH_ARGS+=("--proxy-server=$LIVE_PROXY" "--proxy-bypass-list=localhost;127.0.0.1;[::1];<local>")
    fi
  fi
fi

nohup "$CFG_EXE" "\${LAUNCH_ARGS[@]}" </dev/null >/dev/null 2>&1 &
`;
}

export function buildMacCliProxySh() {
  return `#!/usr/bin/env bash
# AGY Cockpit standalone CLI proxy wrapper (zero global env pollution)
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
DIR="$(cd "$(dirname "$0")" && pwd)"
CFG="$DIR/config.json"
${POSIX_PROXY_FUNCS}

resolve_live_proxy
if [ -z "$LIVE_PROXY" ]; then
  echo "[AGY Cockpit] No live local proxy found. Turn on System Proxy first." >&2
  exit 1
fi

export HTTP_PROXY="$LIVE_PROXY"
export http_proxy="$LIVE_PROXY"
export HTTPS_PROXY="$LIVE_PROXY"
export https_proxy="$LIVE_PROXY"
[ -n "$LIVE_ALL_PROXY" ] && { export ALL_PROXY="$LIVE_ALL_PROXY"; export all_proxy="$LIVE_ALL_PROXY"; }
export NO_PROXY="$CFG_NOPROXY"
export no_proxy="$CFG_NOPROXY"
export NODE_USE_ENV_PROXY="1"

if [ "$#" -eq 0 ]; then
  echo "[AGY Cockpit] Active local proxy: $LIVE_PROXY"
  echo "Usage: $0 <command> [args...]"
  exit 0
fi
exec "$@"
`;
}

const ICON_COMPOSITOR_JXA = `ObjC.import('AppKit');
ObjC.import('Foundation');
function makeRep(px) {
  return $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, px, px, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
  );
}
function run(argv) {
  const srcIcon = argv[0], outDir = argv[1];
  const baseImg = $.NSImage.alloc.initWithContentsOfFile(srcIcon);
  if (!baseImg || !baseImg.isValid) throw new Error('Cannot load source icon');
  const S = 1024, mid = 512;
  const probe = makeRep(S);
  const pCtx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(probe);
  $.NSGraphicsContext.setCurrentContext(pCtx);
  baseImg.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, S, S), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0);
  pCtx.flushGraphics;

  let minX = 94, maxX = S - 94, minY = 94, maxY = S - 94;
  for (let x = 0; x < mid; x += 2) { const c = probe.colorAtXY(x, mid); if (c && c.alphaComponent > 0.5) { minX = x; break; } }
  for (let x = S - 1; x > mid; x -= 2) { const c = probe.colorAtXY(x, mid); if (c && c.alphaComponent > 0.5) { maxX = x; break; } }
  for (let y = 0; y < mid; y += 2) { const c = probe.colorAtXY(mid, y); if (c && c.alphaComponent > 0.5) { minY = y; break; } }
  for (let y = S - 1; y > mid; y -= 2) { const c = probe.colorAtXY(mid, y); if (c && c.alphaComponent > 0.5) { maxY = y; break; } }

  const sqX = minX, sqW = maxX - minX, sqBottom = S - maxY, sqH = maxY - minY;
  const sqRadius = Math.round(sqW * 0.2237);
  const master = makeRep(S);
  const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(master);
  ctx.imageInterpolation = $.NSImageInterpolationHigh;
  $.NSGraphicsContext.setCurrentContext(ctx);

  baseImg.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, S, S), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0);
  const squircle = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(sqX, sqBottom, sqW, sqH), sqRadius, sqRadius);
  ctx.saveGraphicsState;
  squircle.addClip;

  $.NSColor.colorWithCalibratedRedGreenBlueAlpha(1, 1, 1, 1).setFill;
  squircle.fill;

  const bandH = Math.round(sqH * 0.305), railH = 9, upperH = sqH - bandH;
  const drawSize = Math.round(S * 0.80);
  const drawX = Math.round((S - drawSize) / 2);
  const drawY = Math.round(sqBottom + bandH + (upperH - drawSize) / 2 - 14);
  baseImg.drawInRectFromRectOperationFraction($.NSMakeRect(drawX, drawY, drawSize, drawSize), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0);

  const grad = $.NSGradient.alloc.initWithStartingColorEndingColor(
    $.NSColor.colorWithCalibratedRedGreenBlueAlpha(0.067, 0.094, 0.169, 1.0),
    $.NSColor.colorWithCalibratedRedGreenBlueAlpha(0.114, 0.247, 0.616, 1.0)
  );
  grad.drawInRectAngle($.NSMakeRect(sqX, sqBottom, sqW, bandH), 14.0);

  const railGrad = $.NSGradient.alloc.initWithStartingColorEndingColor(
    $.NSColor.colorWithCalibratedRedGreenBlueAlpha(0.231, 0.510, 0.965, 1.0),
    $.NSColor.colorWithCalibratedRedGreenBlueAlpha(0.220, 0.741, 0.973, 1.0)
  );
  railGrad.drawInRectAngle($.NSMakeRect(sqX, sqBottom + bandH - railH, sqW, railH), 0.0);

  const font = $.NSFont.systemFontOfSizeWeight(140, $.NSFontWeightHeavy);
  const attrs = $.NSDictionary.dictionaryWithObjectsForKeys(
    $([font, $.NSColor.whiteColor, $(5.0)]),
    $([$.NSFontAttributeName, $.NSForegroundColorAttributeName, $.NSKernAttributeName])
  );
  const label = $.NSString.stringWithString('NO-TUN');
  const txtSize = label.sizeWithAttributes(attrs);
  const tx = sqX + (sqW - txtSize.width) / 2;
  const ty = sqBottom + (bandH - railH - txtSize.height) / 2 + 12;
  label.drawAtPointWithAttributes($.NSMakePoint(tx, ty), attrs);

  ctx.restoreGraphicsState;
  $.NSColor.colorWithCalibratedRedGreenBlueAlpha(0.145, 0.388, 0.922, 0.26).setStroke;
  squircle.lineWidth = 4.5;
  squircle.stroke;
  ctx.flushGraphics;

  const sizes = [
    ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
  ];
  const masterImg = $.NSImage.alloc.initWithSize($.NSMakeSize(S, S));
  masterImg.addRepresentation(master);
  for (const [name, px] of sizes) {
    const rep = makeRep(px);
    const g = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
    g.imageInterpolation = $.NSImageInterpolationHigh;
    $.NSGraphicsContext.setCurrentContext(g);
    masterImg.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, px, px), $.NSZeroRect, $.NSCompositingOperationCopy, 1.0);
    g.flushGraphics;
    rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary).writeToFileAtomically(outDir + '/' + name, true);
  }
  return 'ok';
}`;

/**
 * Generates and caches a bespoke macOS AppIcon.icns with a crisp obsidian-cobalt "NO-TUN"
 * bottom band composited onto Antigravity's native icon (~0.5s first run, <1ms cached).
 */
export async function ensureNoTunIconIcns({
  configDir,
  srcIconPath = resolveAntigravityIcon(),
  execFileImpl = execFileAsync,
} = {}) {
  const dir = getNoTunDir(configDir);
  mkdirSync(dir, { recursive: true });
  const outIcns = join(dir, 'AppIcon.icns');
  const metaPath = join(dir, 'icon_meta.json');
  const ICON_SCHEMA = 2;

  if (!srcIconPath || !existsSync(srcIconPath)) return '';
  const srcMtime = Math.round(statSync(srcIconPath, { throwIfNoEntry: false })?.mtimeMs || 0);
  try {
    if (existsSync(outIcns) && existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
      if (meta?.schema === ICON_SCHEMA && meta?.srcMtime === srcMtime) return outIcns;
    }
  } catch {}

  if (process.platform !== 'darwin') return '';
  const jxaPath = join(dir, 'build_icon.js');
  const iconsetDir = join(dir, 'notun.iconset');
  try {
    rmSync(iconsetDir, { recursive: true, force: true });
    mkdirSync(iconsetDir, { recursive: true });
    writeFileSync(jxaPath, ICON_COMPOSITOR_JXA, 'utf8');
    await execFileImpl('/usr/bin/osascript', ['-l', 'JavaScript', jxaPath, srcIconPath, iconsetDir], { timeout: 10_000 });
    await execFileImpl('/usr/bin/iconutil', ['-c', 'icns', iconsetDir, '-o', outIcns], { timeout: 6000 });
    writeFileSync(metaPath, JSON.stringify({ schema: ICON_SCHEMA, srcMtime }) + '\n', 'utf8');
    return existsSync(outIcns) ? outIcns : '';
  } catch {
    // Graceful fallback to original icon if iconutil/osascript unavailable
    try { copyFileSync(srcIconPath, outIcns); return outIcns; } catch { return ''; }
  } finally {
    try { rmSync(iconsetDir, { recursive: true, force: true }); } catch {}
    try { rmSync(jxaPath, { force: true }); } catch {}
  }
}

function writeMacAppBundle({ appPath, shPath, icnsPath }) {
  const contentsDir = join(appPath, 'Contents');
  const macOsDir = join(contentsDir, 'MacOS');
  const resDir = join(contentsDir, 'Resources');
  mkdirSync(macOsDir, { recursive: true });
  mkdirSync(resDir, { recursive: true });

  let hasIcon = false;
  if (icnsPath && existsSync(icnsPath)) {
    try { copyFileSync(icnsPath, join(resDir, 'AppIcon.icns')); hasIcon = true; } catch {}
  }

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Antigravity (No-TUN)</string>
  <key>CFBundleName</key><string>Antigravity (No-TUN)</string>
  <key>CFBundleExecutable</key><string>launcher</string>
  <key>CFBundleIdentifier</key><string>com.agycockpit.antigravity-notun</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1.0.0</string>
  ${hasIcon ? '<key>CFBundleIconFile</key><string>AppIcon</string>' : ''}
  <key>LSUIElement</key><true/>
</dict>
</plist>
`;
  const escSh = String(shPath).replace(/'/g, "'\\''");
  const launcherBin = join(macOsDir, 'launcher');
  writeFileSync(join(contentsDir, 'Info.plist'), plist, 'utf8');
  writeFileSync(launcherBin, `#!/usr/bin/env bash\nexec /bin/bash '${escSh}' --force-notun "$@"\n`, { encoding: 'utf8', mode: 0o755 });
  try { chmodSync(launcherBin, 0o755); } catch {}
  return { appPath, hasIcon };
}

export function buildMacNoTunRelaunchScript({ mode = 'notun', appPath = '', launcherShPath = '', label = 'com.agycockpit.relaunch' } = {}) {
  const escApp = String(appPath).replace(/'/g, "'\\''");
  const escSh = String(launcherShPath).replace(/'/g, "'\\''");
  // Launch via LaunchServices (`open -n <Antigravity (No-TUN).app>`) so the new process runs outside this
  // launchd job and is never terminated when `launchctl remove` cleans up the job!
  const launchLine = mode === 'notun'
    ? (appPath
      ? `/usr/bin/open -n '${escApp}'`
      : `/bin/bash '${escSh}' --force-notun`)
    : 'env -u HTTP_PROXY -u http_proxy -u HTTPS_PROXY -u https_proxy -u ALL_PROXY -u all_proxy -u NODE_USE_ENV_PROXY -u AGY_COCKPIT_NOTUN /usr/bin/open -a Antigravity --args --remote-debugging-port=0 --remote-debugging-address=127.0.0.1';
  return [
    '#!/usr/bin/env bash',
    'trap "" HUP TERM',
    'sleep 0.9',
    'osascript -e \'tell application "Antigravity" to quit\' >/dev/null 2>&1 || true',
    'for i in $(seq 1 32); do',
    '  sleep 0.25',
    '  pgrep -x "Antigravity" >/dev/null 2>&1 || break',
    'done',
    'if pgrep -x "Antigravity" >/dev/null 2>&1; then',
    '  pkill -TERM -x "Antigravity" >/dev/null 2>&1 || true',
    '  sleep 1.0',
    'fi',
    'pkill -TERM -f "language_server.*antigravity|antigravity.*language_server" >/dev/null 2>&1 || true',
    'sleep 0.4',
    launchLine,
    'sleep 0.5',
    `/bin/launchctl remove ${label} >/dev/null 2>&1 || true`,
    '',
  ].join('\n');
}

// ---------------- High-Speed Cached macOS No-TUN Bridge ----------------

export function createNoTunBridge({
  configDir = join(homedir(), '.gemini', 'config', 'agy-cockpit'),
  getSettings,
  appsDir = join(homedir(), 'Applications'),
  desktopDir = join(homedir(), 'Desktop'),
  execFileImpl = execFileAsync,
  spawnImpl = spawn,
  detectTunImpl = detectActiveTunAdapter,
} = {}) {
  const runningProxy = detectRunningProcessProxy();
  let cachedStatus = null;
  let cachedAt = 0;

  const writeLauncherFiles = settings => {
    const dir = getNoTunDir(configDir);
    mkdirSync(dir, { recursive: true });
    const cfgPath = join(dir, 'config.json');
    const shPath = join(dir, 'launch_notun.sh');
    const cliPath = join(dir, 'agy-proxy.sh');
    const antigravityExe = resolveAntigravityBinary();
    const cfg = {
      enabled: Boolean(settings?.noTunEnabled),
      source: settings?.noTunSource === 'manual' ? 'manual' : 'auto',
      proxyUrl: normalizeProxyUrl(settings?.noTunProxyUrl || ''),
      noProxy: DEFAULT_NO_PROXY,
      antigravityExe,
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    writeFileSync(shPath, buildMacNoTunLauncherSh(), { encoding: 'utf8', mode: 0o755 });
    writeFileSync(cliPath, buildMacCliProxySh(), { encoding: 'utf8', mode: 0o755 });
    try { chmodSync(shPath, 0o755); chmodSync(cliPath, 0o755); } catch {}
    return { dir, cfgPath, shPath, cliPath, antigravityExe };
  };

  async function resolveEffective(settings, osProxy, listening) {
    if (settings?.noTunSource === 'manual') {
      const m = normalizeProxyUrl(settings?.noTunProxyUrl || '');
      if (m) {
        const p = parseProxyHostPort(m);
        const alive = p ? await probeLocalPort(p.host, p.port, 80) : false;
        return { url: m, source: 'manual', alive, protocol: p?.protocol || 'http' };
      }
    }
    if (osProxy?.url) {
      const hit = listening.find(x => x.url === osProxy.url);
      return { url: osProxy.url, source: 'system', alive: Boolean(hit), protocol: osProxy.protocol || 'http' };
    }
    const saved = normalizeProxyUrl(settings?.noTunProxyUrl || '');
    if (saved) {
      const p = parseProxyHostPort(saved);
      if (p && await probeLocalPort(p.host, p.port, 80)) {
        return { url: saved, source: 'saved', alive: true, protocol: p.protocol };
      }
    }
    if (listening.length) {
      return { url: listening[0].url, source: 'scan', alive: true, protocol: listening[0].protocol || 'http' };
    }
    return { url: saved || '', source: 'none', alive: false, protocol: '' };
  }

  async function getStatus({ force = false } = {}) {
    const now = Date.now();
    if (!force && cachedStatus && now - cachedAt < 5000) return cachedStatus;

    const settings = getSettings?.() || {};
    const osProxy = await readMacSystemProxy(execFileImpl);
    const listening = await scanListeningProxies(osProxy);
    const effective = await resolveEffective(settings, osProxy, listening);
    const tun = detectTunImpl();
    const appPath = join(appsDir, NOTUN_APP_NAME);
    const desktopAppPath = join(desktopDir, NOTUN_APP_NAME);
    const cliPath = join(getNoTunDir(configDir), 'agy-proxy.sh');
    const enabled = Boolean(settings.noTunEnabled);
    const needsRelaunch = enabled && !runningProxy.injected && !tun.active;

    cachedStatus = {
      platform: process.platform,
      supported: process.platform === 'darwin',
      enabled,
      source: settings.noTunSource === 'manual' ? 'manual' : 'auto',
      configuredProxyUrl: settings.noTunProxyUrl || '',
      desktopShortcutEnabled: Boolean(settings.noTunDesktopShortcut),
      osProxy,
      listening,
      effectiveProxy: effective,
      tun,
      tunActive: Boolean(tun.active),
      canRelaunchNoTun: Boolean(effective.alive),
      running: runningProxy,
      needsRelaunch,
      appInstalled: existsSync(appPath),
      appPath: existsSync(appPath) ? appPath : '',
      desktopAppInstalled: existsSync(desktopAppPath),
      desktopAppPath: existsSync(desktopAppPath) ? desktopAppPath : '',
      cliWrapperPath: existsSync(cliPath) ? cliPath : '',
      checkedAt: now,
    };
    cachedAt = now;
    return cachedStatus;
  }

  // O(1) zero-syscall check used by the 1.4s live telemetry loop for the prominent in-window safety net!
  function getSafetyNetSignal() {
    const settings = getSettings?.() || {};
    const enabled = Boolean(settings.noTunEnabled);
    const tunActive = Boolean(detectTunImpl().active);
    const proxyAlive = cachedStatus ? Boolean(cachedStatus.effectiveProxy?.alive) : null;
    return {
      enabled,
      proxyInjected: runningProxy.injected,
      proxyUrl: runningProxy.proxyUrl,
      tunActive,
      proxyAlive,
      needsRelaunch: enabled && !runningProxy.injected && !tunActive,
    };
  }

  async function applySettings(settings) {
    const files = writeLauncherFiles(settings);
    const appPath = join(appsDir, NOTUN_APP_NAME);
    const desktopAppPath = join(desktopDir, NOTUN_APP_NAME);

    if (process.platform === 'darwin') {
      if (settings?.noTunEnabled) {
        const icnsPath = await ensureNoTunIconIcns({ configDir, execFileImpl });
        mkdirSync(appsDir, { recursive: true });
        writeMacAppBundle({ appPath, shPath: files.shPath, icnsPath });
        if (settings.noTunDesktopShortcut) {
          mkdirSync(desktopDir, { recursive: true });
          writeMacAppBundle({ appPath: desktopAppPath, shPath: files.shPath, icnsPath });
        } else if (existsSync(desktopAppPath)) {
          try { rmSync(desktopAppPath, { recursive: true, force: true }); } catch {}
        }
        // Best-effort refresh of macOS LaunchServices icon cache so the NO-TUN badge shows up immediately
        const lsreg = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
        if (existsSync(lsreg)) {
          void execFileImpl(lsreg, ['-f', appPath], { timeout: 2500 }).catch(() => {});
          if (settings.noTunDesktopShortcut) void execFileImpl(lsreg, ['-f', desktopAppPath], { timeout: 2500 }).catch(() => {});
        }
      } else {
        for (const p of [appPath, desktopAppPath]) {
          if (existsSync(p)) { try { rmSync(p, { recursive: true, force: true }); } catch {} }
        }
      }
    }

    cachedAt = 0;
    const status = await getStatus({ force: true });
    return { ok: true, status };
  }

  async function scheduleRelaunch(mode = 'notun') {
    if (process.platform !== 'darwin') {
      return { ok: false, error: 'macOS relaunch helper is only supported on darwin.' };
    }
    const settings = getSettings?.() || {};
    if (mode === 'notun') {
      const st = await getStatus({ force: true });
      if (!st.effectiveProxy?.alive) {
        const message = st.tun?.active
          ? 'TUN mode is active and System Proxy is off. Turn System Proxy ON (and TUN OFF) in your proxy app, then click Relaunch No-TUN.'
          : 'No local HTTP proxy detected. Turn System Proxy ON in your proxy app (or set a Manual port), then click Relaunch No-TUN.';
        return { ok: false, noProxy: true, message, error: message };
      }
    }
    const nextSettings = mode === 'notun' ? { ...settings, noTunEnabled: true } : settings;
    const files = writeLauncherFiles(nextSettings);
    let appPath = '';
    if (mode === 'notun') {
      appPath = join(appsDir, NOTUN_APP_NAME);
      if (!existsSync(join(appPath, 'Contents', 'MacOS', 'launcher'))) {
        const icnsPath = await ensureNoTunIconIcns({ configDir, execFileImpl });
        mkdirSync(appsDir, { recursive: true });
        writeMacAppBundle({ appPath, shPath: files.shPath, icnsPath });
      }
    }
    const label = mode === 'notun' ? 'com.agycockpit.relaunch.notun' : 'com.agycockpit.relaunch.direct';
    const scriptPath = join(files.dir, mode === 'notun' ? 'relaunch_notun.sh' : 'relaunch_direct.sh');
    writeFileSync(
      scriptPath,
      buildMacNoTunRelaunchScript({ mode, appPath, launcherShPath: files.shPath, label }),
      { encoding: 'utf8', mode: 0o755 },
    );
    try { chmodSync(scriptPath, 0o755); } catch {}
    try {
      await execFileImpl('/bin/launchctl', ['remove', label], { timeout: 2000 }).catch(() => {});
      await execFileImpl('/bin/launchctl', ['submit', '-l', label, '--', '/bin/bash', scriptPath], { timeout: 3000 });
      return {
        ok: true,
        method: 'launchctl',
        mode,
        message: mode === 'notun'
          ? 'Relaunching Antigravity in No-TUN mode via launchd (~2s)…'
          : 'Relaunching Antigravity in Direct mode (no proxy) via launchd (~2s)…',
      };
    } catch {
      const child = spawnImpl('/bin/bash', [scriptPath], { detached: true, stdio: 'ignore' });
      child.unref();
      return {
        ok: true,
        method: 'detached',
        mode,
        message: mode === 'notun'
          ? 'Relaunching Antigravity in No-TUN mode (~2s)…'
          : 'Relaunching Antigravity in Direct mode (~2s)…',
      };
    }
  }

  async function testConnectivity(overrideUrl = '') {
    const st = await getStatus({ force: true });
    const target = normalizeProxyUrl(overrideUrl) || st.effectiveProxy?.url || '';
    return testNoTunConnectivity(target);
  }

  async function revealInFinder() {
    const target = existsSync(join(appsDir, NOTUN_APP_NAME))
      ? join(appsDir, NOTUN_APP_NAME)
      : (existsSync(join(desktopDir, NOTUN_APP_NAME)) ? join(desktopDir, NOTUN_APP_NAME) : '');
    if (!target) return { ok: false, error: 'Enable No-TUN first to generate the launcher app.' };
    if (process.platform !== 'darwin') return { ok: false, error: 'Finder reveal is macOS-only.' };
    try {
      await execFileImpl('/usr/bin/open', ['-R', target], { timeout: 3000 });
      return { ok: true, path: target };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  return {
    getStatus,
    getSafetyNetSignal,
    applySettings,
    scheduleRelaunch,
    testConnectivity,
    revealInFinder,
  };
}
