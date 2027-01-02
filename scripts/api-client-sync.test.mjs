import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePythonCommand } from './lib/python-interpreter.mjs';

// Machine guard: the committed openapi.json and src/api/generated.ts must be
// byte-identical to what the two deterministic generators produce. Drift in
// either one fails here, never silently at runtime.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runCheck(command, args, label) {
  const result = spawnSync(command, args, { cwd: repoRoot, encoding: 'utf8' });
  if (result.error) {
    throw new Error(`${label} could not be spawned: ${result.error.message}`);
  }
  assert.equal(
    result.status,
    0,
    `${label} must exit 0 (got status ${result.status})\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
  );
  return result;
}

const python = resolvePythonCommand({ repoRoot, platform: process.platform });

const openapiCheck = runCheck(
  python,
  ['scripts/export-openapi.py', '--check'],
  `${python} scripts/export-openapi.py --check`,
);
assert.match(openapiCheck.stdout, /up to date/, 'openapi.json must be reported up to date');

const clientCheck = runCheck(
  process.execPath,
  ['scripts/generate-api-client.mjs', '--check'],
  'node scripts/generate-api-client.mjs --check',
);
assert.match(
  clientCheck.stdout,
  /up to date/,
  'src/api/generated.ts must be reported up to date',
);

const generatorTests = runCheck(
  process.execPath,
  ['scripts/generate-api-client.test.mjs'],
  'node scripts/generate-api-client.test.mjs',
);
assert.match(
  generatorTests.stdout,
  /api client generator OK/,
  'generate-api-client.test.mjs must report OK',
);

console.log('api client sync OK');
