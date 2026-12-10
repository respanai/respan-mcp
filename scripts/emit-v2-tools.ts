// scripts/emit-v2-tools.ts
//
// Writes lib/generated/v2-tools.json, the /mcp/v2 tool catalog, from the API
// v2 spec and lib/v2/overlay.ts.
//
//   npm run v2:emit -- --spec <path to api_v2/openapi.json | URL>
//   npm run v2:check -- --spec <...>   exits 1 when the committed catalog differs
//
// A URL is fetched with RESPAN_API_KEY as a Bearer token when it is set.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileV2Tools, type V2Catalog } from '../lib/v2/compile.js';
import { V2_TOOL_OVERLAY } from '../lib/v2/overlay.js';

const CATALOG_PATH = fileURLToPath(new URL('../lib/generated/v2-tools.json', import.meta.url));

async function readSpec(source: string): Promise<string> {
  if (!/^https?:\/\//.test(source)) return readFileSync(source, 'utf8');
  const key = process.env.RESPAN_API_KEY;
  const response = await fetch(source, key ? { headers: { Authorization: `Bearer ${key}` } } : {});
  if (!response.ok) throw new Error(`GET ${source}: ${response.status}`);
  return response.text();
}

export function buildCatalog(specText: string): V2Catalog {
  return {
    specSha256: createHash('sha256').update(specText).digest('hex'),
    tools: compileV2Tools(JSON.parse(specText), V2_TOOL_OVERLAY),
  };
}

export function serializeCatalog(catalog: V2Catalog): string {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

async function main(argv: string[]): Promise<number> {
  const specIndex = argv.indexOf('--spec');
  const source = specIndex === -1 ? undefined : argv[specIndex + 1];
  if (!source) {
    console.error('Usage: emit-v2-tools --spec <path|url> [--check]');
    return 2;
  }
  const next = serializeCatalog(buildCatalog(await readSpec(source)));
  if (!argv.includes('--check')) {
    writeFileSync(CATALOG_PATH, next);
    console.log(`Wrote ${CATALOG_PATH}`);
    return 0;
  }
  const current = readFileSync(CATALOG_PATH, 'utf8');
  if (current === next) {
    console.log('lib/generated/v2-tools.json matches the spec.');
    return 0;
  }
  const before = new Map((JSON.parse(current) as V2Catalog).tools.map((tool) => [tool.name, JSON.stringify(tool)]));
  for (const tool of (JSON.parse(next) as V2Catalog).tools) {
    if (before.get(tool.name) !== JSON.stringify(tool)) console.error(`changed: ${tool.name}`);
    before.delete(tool.name);
  }
  for (const name of before.keys()) console.error(`removed: ${name}`);
  console.error('lib/generated/v2-tools.json is stale: run npm run v2:emit with the same --spec.');
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
