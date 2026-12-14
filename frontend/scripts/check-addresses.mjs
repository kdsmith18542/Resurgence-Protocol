#!/usr/bin/env node
/**
 * Guard against retired hub addresses and malformed placeholder addresses in frontend sources.
 *
 * Run automatically before `next build` via the `prebuild` script, and standalone:
 *   npm run check:addresses
 *
 * Scans frontend/src (not build output) for:
 *  - retired v4-hub / exposed-key addresses (0x2016...a447, old token/registry/distributor, etc.)
 *  - quoted 0x literals that are not valid 40-hex addresses (e.g. the old 0x71C56X... placeholders)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SRC = join(ROOT, 'src');

const RETIRED = [
  // Retired v4 hub / old deploys
  '0xa95d4ad543bcfceee94cdf3f4ccfb3826280afe0', // v4 ResurgeToken
  '0xa7faccda878b7c25e445f239d44411e33ddf2d3f', // v4 LegacyClaimRegistry
  '0xcdfd46512da68e2ed555d1d0ac09ab1acf38f2ed', // v4 RewardDistributor
  '0xf412ad48e83a2537f017b0cbea5a990ccea9ce87', // v4 timelock
  '0x42060a5fc138ee019bc3f777b51c6490a1b881f0', // retired deployer EOA
  '0x201624cba366250d08bcda95e6eef64151687a447', // exposed BaaLS hot key
];

const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);
const QUOTED_0X = /["'`](0x[0-9a-zA-Z]{30,50})["'`]/g;
const VALID_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (SOURCE_EXT.has(extname(entry))) out.push(full);
  }
  return out;
}

const failures = [];
if (!statSync(SRC, { throwIfNoEntry: false })) {
  console.error(`check-addresses: source dir not found: ${SRC}`);
  process.exit(1);
}

for (const file of walk(SRC)) {
  const rel = relative(ROOT, file);
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, idx) => {
    const lower = line.toLowerCase();
    for (const retired of RETIRED) {
      if (lower.includes(retired)) {
        failures.push(`${rel}:${idx + 1}: retired address ${retired}`);
      }
    }
    for (const match of line.matchAll(QUOTED_0X)) {
      const token = match[1];
      if (!VALID_ADDRESS.test(token)) {
        failures.push(`${rel}:${idx + 1}: malformed 0x literal ${token}`);
      }
    }
  });
}

if (failures.length > 0) {
  console.error('check-addresses: FAILED');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`check-addresses: OK (${walk(SRC).length} source files, no retired or malformed addresses)`);
