import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Guard: openapi.json is the only source of response shapes in the generated
// client. No handwritten interface may return to the generator, and a route
// without a typed 200 schema must fail generation instead of degrading.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(path.join(repoRoot, relative), 'utf8');

const generator = read('scripts/generate-api-client.mjs');
const generated = read('src/api/generated.ts');
const openapi = JSON.parse(read('openapi.json'));

const exportedNames = (source) =>
  new Set(
    [...source.matchAll(/^export (?:async )?(?:interface|type|function|const|class) (\w+)/gm)].map(
      (match) => match[1],
    ),
  );

// ── no handwritten response section ────────────────────────────────────────

assert.ok(!generator.includes('RESPONSE_TYPES_SECTION'), 'handwritten response section is back');

// Every type the generator spells out itself: envelope, runtime and query params.
const literalTypes = [...generator.matchAll(/^export (?:interface|type) (\w+)/gm)].map((m) => m[1]);
assert.deepEqual(literalTypes.sort(), [
  'ApiEnvelope',
  'ApiErrorPayload',
  'ApiRequestOptions',
  'BriefParams',
  'IndexTreeDiscoverParams',
  'ParseApiResponseOptions',
  'ReaderDigestParams',
  'ReaderEntriesParams',
  'ReaderJournalParams',
]);

// ── byte-for-byte synced, public type names intact ─────────────────────────

const runGenerator = (root, ...args) =>
  spawnSync(process.execPath, [path.join(root, 'scripts', 'generate-api-client.mjs'), ...args], {
    encoding: 'utf8',
  });

const check = runGenerator(repoRoot, '--check');
assert.equal(check.status, 0, check.stderr);

const names = exportedNames(generated);
for (const name of [
  'SystemHandshakeErrorDetail',
  'SystemHandshakeStatus',
  'SystemHandshakeData',
  'SystemConfigData',
  'ReaderBacklinkState',
  'ReaderJournalEntry',
  'ReaderEntriesData',
  'ReaderDeletedEntriesData',
  'JournalDeleteAttachmentKept',
  'JournalDeleteReference',
  'JournalDeleteData',
  'JournalRestoreData',
  'ReaderJournalData',
  'ReaderBatchGetData',
  'ReaderDigestData',
  'ReaderDigestLinkData',
  'MediaInspectData',
  'SearchQueryResultEntry',
  'SearchQueryData',
  'IndexTreeInnerData',
  'IndexTreeData',
  'OrbitCompanionConfig',
  'OrbitResetData',
  'BriefData',
  'BriefHeatmapDay',
  'BriefHeatmapData',
  'AskHealthData',
  'RemoteChannelInfo',
  'RemoteSessionSummary',
  'RemoteChannelsData',
  'RemotePairData',
  'RemoteRevokeData',
  'JournalMutationData',
]) {
  assert.ok(names.has(name), `generated.ts no longer exports ${name}`);
}

// src/api/index.ts star-exports both modules: a shared name breaks tsc.
const transportNames = exportedNames(read('src/api/transport.ts'));
assert.deepEqual(
  [...names].filter((name) => transportNames.has(name)),
  [],
);
assert.ok(!/export (?:interface|type) APIResponse/.test(generated), 'envelope wrapper was emitted');

// ── generation fails loudly on an untyped 200 schema ───────────────────────

const sandbox = mkdtempSync(path.join(os.tmpdir(), 'li-api-client-'));
try {
  mkdirSync(path.join(sandbox, 'scripts'));
  copyFileSync(
    path.join(repoRoot, 'scripts', 'generate-api-client.mjs'),
    path.join(sandbox, 'scripts', 'generate-api-client.mjs'),
  );

  const generateFrom = (mutate) => {
    const document = structuredClone(openapi);
    mutate(document);
    writeFileSync(path.join(sandbox, 'openapi.json'), JSON.stringify(document), 'utf8');
    return runGenerator(sandbox);
  };
  const response = (document, route) => document.paths[route].get.responses['200'];

  const unchanged = generateFrom(() => {});
  assert.equal(unchanged.status, 0, unchanged.stderr);

  const failures = [
    [
      /getV1Brief: openapi\.json has no 200 application\/json schema/,
      (doc) => delete response(doc, '/api/v1/brief').content,
    ],
    [
      /getV1Brief: 200 schema is generic/,
      (doc) => {
        response(doc, '/api/v1/brief').content['application/json'].schema = {};
      },
    ],
    [
      /getV1Brief: 200 schema is generic/,
      (doc) => {
        doc.components.schemas.APIResponse_BriefData_.properties.data = { title: 'Data' };
      },
    ],
    [
      /getV1Brief: anonymous 200 payload/,
      (doc) => {
        doc.components.schemas.APIResponse_BriefData_.properties.data = { type: 'string' };
      },
    ],
    [
      /JournalMutationData|duplicate TypeScript type names/,
      (doc) => {
        doc.components.schemas.JournalMutationData = { type: 'string' };
        doc.paths['/api/v1/brief'].get.responses['422'].content['application/json'].schema = {
          $ref: '#/components/schemas/JournalMutationData',
        };
      },
    ],
  ];
  for (const [message, mutate] of failures) {
    const result = generateFrom(mutate);
    assert.equal(result.status, 1, `generation must fail for ${message}`);
    assert.match(result.stderr, message);
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

console.log('api client generator OK');
