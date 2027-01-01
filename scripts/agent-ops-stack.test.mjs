import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyPortOwners,
  createBackendChildEnv,
  createLaunchCommands,
  parseSsPids,
  parseWindowsTcpPids,
  prepareHostAgentEndpoint,
  projectReadinessFacts,
  stopAllProjectProcesses,
} from './lib/agent-ops-stack.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const devBackendScript = join(resolve(__dirname, '..'), 'scripts', 'dev-backend.mjs');
const agentOpsStackModule = join(resolve(__dirname, '..'), 'scripts', 'lib', 'agent-ops-stack.mjs');

const repoRoot = process.platform === 'win32'
  ? 'D:\\Work\\life-index-gui-public'
  : '/home/me/life-index-gui-public';

const safeBackend = {
  pid: 101,
  commandLine: process.platform === 'win32'
    ? 'python -m uvicorn backend.main:app --app-dir D:\\Work\\life-index-gui-public --host 127.0.0.1 --port 8000'
    : 'python -m uvicorn backend.main:app --app-dir /home/me/life-index-gui-public --host 127.0.0.1 --port 8000',
};

const safeFrontend = {
  pid: 202,
  commandLine: process.platform === 'win32'
    ? 'node .\\node_modules\\vite\\bin\\vite.js preview --host 127.0.0.1 --port 5173 --config D:\\Work\\life-index-gui-public\\vite.config.ts'
    : 'node ./node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 5173 --config /home/me/life-index-gui-public/vite.config.ts',
};

const safeOrbit = {
  pid: 252,
  commandLine: process.platform === 'win32'
    ? 'python -m uvicorn orbit.app:app --app-dir D:\\Work\\life-index-gui-public --host 127.0.0.1 --port 8791'
    : 'python -m uvicorn orbit.app:app --app-dir /home/me/life-index-gui-public --host 127.0.0.1 --port 8791',
};

const unknownBackend = {
  pid: 303,
  commandLine: 'python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000',
};

assert.deepEqual(
  classifyPortOwners({ port: 8000, role: 'backend', repoRoot, owners: [safeBackend] }),
  { safeToStop: [safeBackend], blocked: [] },
);
assert.deepEqual(
  classifyPortOwners({ port: 8000, role: 'backend', repoRoot, owners: [unknownBackend] }),
  { safeToStop: [], blocked: [unknownBackend] },
);
assert.deepEqual(
  classifyPortOwners({ port: 5173, role: 'frontend', repoRoot, owners: [safeFrontend] }),
  { safeToStop: [safeFrontend], blocked: [] },
);
assert.deepEqual(
  classifyPortOwners({ port: 8791, role: 'orbit', repoRoot, owners: [safeOrbit] }),
  { safeToStop: [safeOrbit], blocked: [] },
);

assert.deepEqual(parseSsPids('LISTEN 0 511 127.0.0.1:8000 0.0.0.0:* users:(("python",pid=101,fd=3))\n'), [101]);
assert.deepEqual(parseWindowsTcpPids('  TCP    127.0.0.1:8000    0.0.0.0:0    LISTENING    101\n'), [101]);

const launch = createLaunchCommands({ repoRoot });
assert.ok(launch.orbit.args.includes('orbit.app:app'));
assert.ok(launch.orbit.args.includes('127.0.0.1'));
assert.ok(launch.backend.args.includes('127.0.0.1'));
assert.ok(launch.frontend.args.includes('127.0.0.1'));

assert.deepEqual(
  createBackendChildEnv({ LIFE_INDEX_HOST_AGENT_URL: 'http://127.0.0.1:9000' }),
  { LIFE_INDEX_HOST_AGENT_URL: 'http://127.0.0.1:9000' },
);
assert.equal(createBackendChildEnv({}).LIFE_INDEX_HOST_AGENT_URL, undefined);

const unconfigured = await prepareHostAgentEndpoint({ env: {} });
assert.equal(unconfigured.hostEndpointConfigured, false);
assert.equal(unconfigured.configuredUrl, null);

const configured = await prepareHostAgentEndpoint({
  env: { LIFE_INDEX_HOST_AGENT_URL: 'http://127.0.0.1:9999' },
});
assert.equal(configured.hostEndpointConfigured, true);
assert.equal(configured.configuredUrl, 'http://127.0.0.1:9999');

assert.deepEqual(
  projectReadinessFacts({
    guiReady: true,
    hostEndpointConfigured: true,
    hostHealth: { running: true, ready: true, degraded: false },
  }),
  { guiReady: true, externalHostReady: true, aiPlusReady: true },
);
assert.deepEqual(
  projectReadinessFacts({
    guiReady: true,
    hostEndpointConfigured: false,
    hostHealth: { running: true, ready: true, degraded: false },
  }),
  { guiReady: true, externalHostReady: false, aiPlusReady: false },
);

const stopRes = await stopAllProjectProcesses({
  repoRoot,
  getOwners: async (port) => {
    if (port === 8000) return [safeBackend];
    if (port === 8791) return [safeOrbit];
    return [];
  },
  stopProcess: async (pid) => ({ pid, stopped: true }),
});
assert.equal(stopRes.ok, true);
assert.equal(stopRes.stopped.length, 2);

assert.doesNotMatch(readFileSync(agentOpsStackModule, 'utf8'), /host_agent_bridge/);
assert.doesNotMatch(readFileSync(devBackendScript, 'utf8'), /host_agent_bridge/);

console.log('agent ops stack helpers OK');
