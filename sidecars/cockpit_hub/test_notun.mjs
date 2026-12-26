#!/usr/bin/env node
/**
 * Standalone, zero-side-effect macOS No-TUN verification script.
 * Safe to run completely outside Antigravity while TUN mode is OFF.
 *
 * Usage:
 *   node ~/.gemini/config/plugins/agy-cockpit/sidecars/cockpit_hub/test_notun.mjs [optional-proxy-url]
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  DEFAULT_NO_PROXY,
  detectActiveTunAdapter,
  httpConnectTlsRequest,
  normalizeProxyUrl,
  readMacSystemProxy,
  scanListeningProxies,
  testNoTunConnectivity,
} from './no_tun.mjs';

const execFileAsync = promisify(execFile);

async function probeSubprocessWithEnv(proxyUrl) {
  const code = `
    const r = await fetch('https://www.cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(7000) });
    const txt = await r.text();
    const ip = (/^ip=(.+)$/m.exec(txt) || [])[1] || '';
    const loc = (/^loc=(.+)$/m.exec(txt) || [])[1] || '';
    console.log(JSON.stringify({ ok: r.ok, status: r.status, ip: ip.trim(), loc: loc.trim() }));
  `;
  const t0 = Date.now();
  try {
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', code], {
      timeout: 9000,
      env: {
        ...process.env,
        HTTP_PROXY: proxyUrl,
        http_proxy: proxyUrl,
        HTTPS_PROXY: proxyUrl,
        https_proxy: proxyUrl,
        NO_PROXY: DEFAULT_NO_PROXY,
        no_proxy: DEFAULT_NO_PROXY,
        NODE_USE_ENV_PROXY: '1',
      },
    });
    return { ...JSON.parse(stdout.trim()), ms: Date.now() - t0 };
  } catch (err) {
    return { ok: false, error: err.message, ms: Date.now() - t0 };
  }
}

async function main() {
  const manualArg = normalizeProxyUrl(process.argv[2] || '');
  console.log('\nAGY Cockpit — Standalone macOS No-TUN Verification\n' + '-'.repeat(52));

  const tun = detectActiveTunAdapter();
  console.log(`1. TUN adapter status : ${tun.active ? `ACTIVE (${tun.adapters.map(a => `${a.name}:${a.address}`).join(', ')})` : 'OFF (clean)'}`);
  if (tun.active) {
    console.log('   Note: Turn TUN OFF in your proxy app for a true No-TUN test.');
  }

  const osProxy = await readMacSystemProxy();
  const listening = await scanListeningProxies(osProxy);
  const proxyUrl = manualArg || (osProxy.enabled ? osProxy.url : '') || listening[0]?.url || '';

  console.log(`2. macOS System Proxy : ${osProxy.enabled ? osProxy.url : osProxy.pacEnabled ? `PAC-only (${osProxy.pacUrl})` : 'Not set'}`);
  console.log(`3. Local ports found  : ${listening.length ? listening.map(p => `${p.url} (${p.label})`).join(', ') : 'None'}`);

  if (!proxyUrl) {
    console.error('\nFAIL: No local HTTP/Mixed proxy detected. Enable System Proxy in your proxy app or pass a URL:');
    console.error('  node test_notun.mjs http://127.0.0.1:7897\n');
    process.exit(1);
  }

  console.log(`\nTesting proxy         : ${proxyUrl}`);
  const conn = await testNoTunConnectivity(proxyUrl);
  const gapi = await httpConnectTlsRequest({ proxyUrl, targetHost: 'www.googleapis.com', path: '/', method: 'HEAD', timeoutMs: 7000 });
  console.log(`4. CloudCode API TLS  : ${conn.ok ? `PASS (HTTP ${conn.httpStatus}, ${conn.latencyMs}ms total / ${conn.rttMs}ms RTT)` : `FAIL (${conn.error})`}`);
  console.log(`5. Google APIs TLS    : ${gapi.ok ? `PASS (HTTP ${gapi.httpStatus}, ${gapi.rttMs}ms RTT via www.googleapis.com)` : `FAIL (${gapi.error})`}`);
  if (conn.exitIp || conn.exitLoc) {
    console.log(`   CONNECT exit       : ${conn.exitIp || '?'} (${conn.exitLoc || '?'})`);
  }
  console.log(`6. Loopback 127.0.0.1 : ${conn.loopbackOk ? `PASS (${conn.loopbackMs}ms direct, not hijacked)` : 'FAIL'}`);

  const sub = await probeSubprocessWithEnv(proxyUrl);
  console.log(`7. Child Node process : ${sub.ok ? `PASS — exits via ${sub.ip} (${sub.loc}) in ${sub.ms}ms` : `FAIL (${sub.error})`}`);

  const allOk = conn.ok && gapi.ok && conn.loopbackOk && sub.ok;
  console.log('\n' + (allOk ? 'RESULT: ALL CHECKS PASSED — Ready for No-TUN mode!' : 'RESULT: ONE OR MORE CHECKS FAILED — see details above.') + '\n');
  process.exit(allOk ? 0 : 1);
}

void main();
