#!/usr/bin/env node

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BACKEND_PORT,
  DEFAULT_FRONTEND_PORT,
  DEFAULT_ORBIT_PORT,
  stopAllProjectProcesses,
} from './lib/agent-ops-stack.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

function parsePortFlag(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index === -1 || index + 1 >= argv.length) return fallback;
  const parsed = Number.parseInt(argv[index + 1], 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const argv = process.argv.slice(2);
const result = await stopAllProjectProcesses({
  repoRoot,
  backendPort: parsePortFlag(argv, '--port-backend', DEFAULT_BACKEND_PORT),
  frontendPort: parsePortFlag(argv, '--port-frontend', DEFAULT_FRONTEND_PORT),
  orbitPort: parsePortFlag(argv, '--port-orbit', DEFAULT_ORBIT_PORT),
});
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
