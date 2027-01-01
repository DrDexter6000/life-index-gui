#!/usr/bin/env node
/**
 * One-command turnkey launcher for Life Index GUI + Backend + Built-in Orbit AI+.
 *
 * Designed for BOTH human users (via `npm run start` or double-clicking
 * `Start-LifeIndex.bat`) AND CLI/GUI Host Agents (`npm run start -- --json --no-open`).
 *
 * Behavior:
 *   1. Idempotently reuses already-healthy local services without spawning duplicates.
 *   2. Auto-builds `dist/` when missing (or when `--rebuild` is passed).
 *   3. Launches detached background processes with file logs in `.tmp/start-all-logs/`:
 *        - Built-in Orbit companion (`orbit.app:app`, default 127.0.0.1:8791)
 *        - Life Index GUI backend (`backend.main:app`, default 127.0.0.1:8000)
 *        - Production frontend preview (`vite preview`, default 127.0.0.1:5173)
 *   4. Auto-wires `LIFE_INDEX_HOST_AGENT_URL=http://<host>:<orbitPort>` unless the user
 *      already configured a custom Host Agent URL via env var or `~/.life-index-gui/runtime.json`.
 *   5. Waits for health, reports status (text or `--json`), and opens the browser unless `--no-open`.
 */

import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BACKEND_PORT,
  DEFAULT_FRONTEND_PORT,
  DEFAULT_ORBIT_PORT,
  createLaunchCommands,
  ensurePortAvailable,
  preflightBackendPythonVersion,
  waitForUrl,
} from './lib/agent-ops-stack.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

function parseArgs(argv) {
  const hasFlag = (flag) => argv.includes(flag);
  const valueOf = (flag, fallback) => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
  };
  const portOf = (flag, fallback) => {
    const raw = valueOf(flag, '');
    const parsed = Number.parseInt(raw, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  };

  const json = hasFlag('--json');
  const explicitOpen = hasFlag('--open');
  const noOpen = hasFlag('--no-open') || (json && !explicitOpen);

  return {
    json,
    noOpen,
    noOrbit: hasFlag('--no-orbit'),
    rebuild: hasFlag('--rebuild'),
    host: valueOf('--host', '127.0.0.1'),
    orbitPort: portOf('--port-orbit', DEFAULT_ORBIT_PORT),
    backendPort: portOf('--port-backend', DEFAULT_BACKEND_PORT),
    frontendPort: portOf('--port-frontend', DEFAULT_FRONTEND_PORT),
  };
}

function readPersistedHostAgentUrl() {
  const overridePath = String(process.env.LIFE_INDEX_GUI_RUNTIME_CONFIG_PATH ?? '').trim();
  const runtimePath = overridePath || join(homedir(), '.life-index-gui', 'runtime.json');
  if (!existsSync(runtimePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(runtimePath, 'utf8'));
    const raw = String(parsed?.host_agent_url ?? '').trim();
    return raw || null;
  } catch {
    return null;
  }
}

async function probeUrl(url, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { method: 'GET', signal: controller.signal });
    if (!resp.ok) return { ok: false, status: resp.status, body: null };
    let body = null;
    const contentType = resp.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try {
        body = await resp.json();
      } catch {
        body = null;
      }
    }
    return { ok: true, status: resp.status, body };
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error), body: null };
  } finally {
    clearTimeout(timer);
  }
}

function spawnDetachedLogged(command, args, { cwd, env, logFile, pythonCommand }) {
  mkdirSync(dirname(logFile), { recursive: true });
  const mergedEnv = { ...process.env, ...env };

  if (process.platform === 'win32') {
    // On Windows 11, Node's `spawn(..., { detached: true })` passes CREATE_NEW_CONSOLE,
    // which Windows Terminal displays as a visible blank window even with windowsHide=true.
    // Launching via Python with CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP creates a true
    // headless background process with zero console windows.
    const helper = [
      'import json, os, subprocess, sys',
      'spec = json.loads(sys.argv[1])',
      'flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP',
      'with open(spec["logFile"], "wb") as log_fh:',
      '    proc = subprocess.Popen(',
      '        spec["argv"],',
      '        cwd=spec["cwd"],',
      '        stdin=subprocess.DEVNULL,',
      '        stdout=log_fh,',
      '        stderr=subprocess.STDOUT,',
      '        creationflags=flags,',
      '        close_fds=True,',
      '    )',
      'print(proc.pid)',
    ].join('\n');
    const payload = JSON.stringify({
      argv: [command, ...args],
      cwd,
      logFile,
    });
    const out = execFileSync(pythonCommand, ['-c', helper, payload], {
      cwd,
      env: mergedEnv,
      encoding: 'utf8',
      windowsHide: true,
    });
    const pid = Number.parseInt(String(out ?? '').trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  }

  const fd = openSync(logFile, 'w');
  try {
    const child = spawn(command, args, {
      cwd,
      env: mergedEnv,
      detached: true,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
    });
    child.unref();
    return child.pid ?? null;
  } finally {
    closeSync(fd);
  }
}

async function runBuildIfNeeded({ rebuild, json }) {
  const distIndex = join(repoRoot, 'dist', 'index.html');
  if (!rebuild && existsSync(distIndex)) {
    return { ran: false, ok: true };
  }
  if (!json) {
    console.log('[Life Index] Building production frontend bundle (dist/)...');
  }
  const npmCmd = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'npm';
  const npmArgs = process.platform === 'win32'
    ? ['/d', '/s', '/c', 'npm.cmd', 'run', 'build']
    : ['run', 'build'];

  const childEnv = { ...process.env };
  if (String(childEnv.NODE_ENV ?? '').trim().toLowerCase() === 'production') {
    delete childEnv.NODE_ENV;
  }

  return new Promise((resolvePromise) => {
    const child = spawn(npmCmd, npmArgs, {
      cwd: repoRoot,
      env: childEnv,
      stdio: json ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.once('exit', (code) => {
      resolvePromise({
        ran: true,
        ok: code === 0 && existsSync(distIndex),
        code,
        stderr,
      });
    });
    child.once('error', (error) => {
      resolvePromise({ ran: true, ok: false, stderr: error?.message ?? String(error) });
    });
  });
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      // explorer.exe is a GUI binary and opens the default browser with zero cmd.exe flash.
      const child = spawn('explorer.exe', [url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return true;
    }
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(opener, [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function ensureService({
  role,
  port,
  healthUrl,
  command,
  args,
  env,
  logFile,
  pythonCommand,
  optional = false,
  timeoutMs = 30000,
}) {
  const existing = await probeUrl(healthUrl);
  if (existing.ok) {
    return {
      role,
      port,
      status: 'reused',
      url: healthUrl,
      pid: null,
      logFile,
      health: existing.body,
    };
  }

  const portCheck = await ensurePortAvailable({ port, role, repoRoot });
  if (portCheck.status === 'blocked') {
    if (optional) {
      return {
        role,
        port,
        status: 'skipped-port-occupied',
        url: healthUrl,
        pid: null,
        logFile,
        warning: portCheck.error?.message ?? `Port ${port} is occupied by another process.`,
      };
    }
    throw new Error(portCheck.error?.message ?? `Port ${port} is occupied by another process.`);
  }

  const pid = spawnDetachedLogged(command, args, { cwd: repoRoot, env, logFile, pythonCommand });
  const waited = await waitForUrl(healthUrl, timeoutMs, { retryDelayMs: 300 });
  if (!waited.ok) {
    const msg = `${role} failed to become ready at ${healthUrl} (${waited.error}). Check log: ${logFile}`;
    if (optional) {
      return { role, port, status: 'failed', url: healthUrl, pid, logFile, warning: msg };
    }
    throw new Error(msg);
  }
  const probe = await probeUrl(healthUrl);
  return {
    role,
    port,
    status: 'started',
    url: healthUrl,
    pid,
    logFile,
    health: probe.body,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const logDir = join(repoRoot, '.tmp', 'start-all-logs');
  const launch = createLaunchCommands({
    repoRoot,
    host: opts.host,
    orbitPort: opts.orbitPort,
    backendPort: opts.backendPort,
    frontendPort: opts.frontendPort,
  });

  const summary = {
    ok: false,
    repoRoot,
    guiUrl: `http://${opts.host}:${opts.frontendPort}`,
    setupUrl: `http://${opts.host}:${opts.frontendPort}/maintenance/host-agent`,
    backendUrl: `http://${opts.host}:${opts.backendPort}`,
    orbitUrl: `http://${opts.host}:${opts.orbitPort}`,
    services: {},
    aiPlus: {
      configured: false,
      ready: false,
      state: 'unknown',
      reason: null,
    },
    browserOpened: false,
    warnings: [],
    error: null,
  };

  try {
    const pyCheck = await preflightBackendPythonVersion({ pythonCommand: launch.backend.command });
    if (!pyCheck.ok) {
      throw new Error(pyCheck.error?.message ?? 'Supported Python (3.11-3.13) was not found.');
    }

    const buildRes = await runBuildIfNeeded({ rebuild: opts.rebuild, json: opts.json });
    if (!buildRes.ok) {
      throw new Error(buildRes.stderr || 'Frontend build failed. Run `npm ci --include=dev && npm run build`.');
    }

    const explicitEnvHostUrl = String(process.env.LIFE_INDEX_HOST_AGENT_URL ?? '').trim();
    const persistedHostUrl = readPersistedHostAgentUrl();
    const externalHostAlreadyChosen = Boolean(
      (explicitEnvHostUrl && explicitEnvHostUrl !== summary.orbitUrl)
      || (persistedHostUrl && persistedHostUrl !== summary.orbitUrl),
    );

    if (!opts.noOrbit && !externalHostAlreadyChosen) {
      const orbitRes = await ensureService({
        role: 'orbit',
        port: opts.orbitPort,
        healthUrl: `${summary.orbitUrl}/health`,
        command: launch.orbit.command,
        args: launch.orbit.args,
        env: {},
        logFile: join(logDir, 'orbit.log'),
        pythonCommand: launch.backend.command,
        optional: true,
        timeoutMs: 60000, // Longer than Orbit's own wait for the CLI, so a slow machine still gets AI+.
      });
      summary.services.orbit = orbitRes;
      if (orbitRes.warning) summary.warnings.push(orbitRes.warning);
    } else {
      summary.services.orbit = {
        role: 'orbit',
        port: opts.orbitPort,
        status: opts.noOrbit ? 'disabled-by-flag' : 'external-host-configured',
        url: explicitEnvHostUrl || persistedHostUrl || summary.orbitUrl,
      };
    }

    const backendEnv = {};
    const orbitRunning = summary.services.orbit?.status === 'started'
      || summary.services.orbit?.status === 'reused';
    if (!explicitEnvHostUrl && !persistedHostUrl && orbitRunning) {
      backendEnv.LIFE_INDEX_HOST_AGENT_URL = summary.orbitUrl;
    }

    summary.services.backend = await ensureService({
      role: 'backend',
      port: opts.backendPort,
      healthUrl: `${summary.backendUrl}/api/health`,
      command: launch.backend.command,
      args: launch.backend.args,
      env: backendEnv,
      logFile: join(logDir, 'backend.log'),
      pythonCommand: launch.backend.command,
      optional: false,
      timeoutMs: 30000,
    });

    summary.services.frontend = await ensureService({
      role: 'frontend',
      port: opts.frontendPort,
      healthUrl: `${summary.guiUrl}/`,
      command: launch.frontend.command,
      args: launch.frontend.args,
      env: { BACKEND_URL: summary.backendUrl },
      logFile: join(logDir, 'frontend.log'),
      pythonCommand: launch.backend.command,
      optional: false,
      timeoutMs: 30000,
    });

    const askProbe = await probeUrl(`${summary.backendUrl}/api/ask/health`, 3000);
    if (askProbe.ok && askProbe.body && typeof askProbe.body === 'object') {
      summary.aiPlus = {
        configured: Boolean(askProbe.body.configured),
        ready: Boolean(askProbe.body.ready),
        state: String(askProbe.body.state ?? 'unknown'),
        reason: askProbe.body.reason ?? null,
      };
    }

    summary.ok = true;
    if (!opts.noOpen) {
      summary.browserOpened = openBrowser(summary.guiUrl);
    }

    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log('');
      console.log('============================================================');
      console.log('  Life Index GUI is running');
      console.log('============================================================');
      console.log(`  GUI URL     : ${summary.guiUrl}`);
      console.log(`  Backend API : ${summary.backendUrl} (${summary.services.backend.status})`);
      console.log(`  Orbit AI+   : ${summary.orbitUrl} (${summary.services.orbit.status})`);
      if (summary.aiPlus.ready) {
        console.log('  AI+ Status  : READY');
      } else {
        console.log(`  AI+ Status  : Needs one-time API Key setup -> ${summary.setupUrl}`);
      }
      console.log('  Stop All    : npm run stop  (or double-click Stop-LifeIndex.bat)');
      console.log(`  Logs        : ${logDir}`);
      console.log('============================================================');
      for (const warning of summary.warnings) {
        console.warn(`  [Warning] ${warning}`);
      }
    }
    process.exit(0);
  } catch (error) {
    summary.error = error?.message ?? String(error);
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.error(`[Life Index] Startup failed: ${summary.error}`);
    }
    process.exit(1);
  }
}

await main();
