#!/usr/bin/env node
"use strict";

/**
 * createBackfillEvidence.js — emit BACKFILL_EVIDENCE JSON for checkMainnetReadiness.
 *
 * Run only after ChronoNode archive/activity backfill reaches the tip and one full
 * 6h ingest cycle is clean. This script refuses to mark coverage complete unless the
 * operator passes --confirm-complete and the checkpoint's indexed_from_height matches
 * --expected-from (use 0 for full-history production coverage; 980044 was the testnet
 * canary start).
 *
 * Usage:
 *   node scripts/createBackfillEvidence.js \
 *     --checkpoint /path/latest_checkpoint.json \
 *     --expected-from 980044 \
 *     --manifest deployments/zk-verifier-v2-1797267213989.json \
 *     --confirm-complete \
 *     --out deployments/backfill-evidence-421614.json
 */

const fs = require("fs");
const path = require("path");
const { buildBackfillEvidence } = require("./lib/mainnetEvidence");

const ROOT = path.resolve(__dirname, "..");

function latestVerifierManifest() {
  const dir = path.join(ROOT, "deployments");
  const files = fs.readdirSync(dir).filter((f) => /^zk-verifier-v2-.*\.json$/.test(f)).sort();
  if (!files.length) throw new Error("no deployments/zk-verifier-v2-*.json manifest");
  return path.join(dir, files[files.length - 1]);
}

function parseArgs(argv) {
  const opts = {
    checkpoint: null,
    manifest: null,
    chain: null,
    expectedFrom: null,
    leaves: null,
    cycleCompletedAt: null,
    confirmComplete: false,
    out: null,
    notes: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === "--checkpoint") opts.checkpoint = next();
    else if (arg === "--manifest") opts.manifest = next();
    else if (arg === "--chain") opts.chain = next();
    else if (arg === "--expected-from") opts.expectedFrom = Number(next());
    else if (arg === "--leaves") opts.leaves = Number(next());
    else if (arg === "--cycle-completed-at") opts.cycleCompletedAt = next();
    else if (arg === "--notes") opts.notes = next();
    else if (arg === "--confirm-complete") opts.confirmComplete = true;
    else if (arg === "--out") opts.out = next();
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  return opts;
}

function usage() {
  console.log([
    "Usage: node scripts/createBackfillEvidence.js --checkpoint <signed-checkpoint.json> \\",
    "        --expected-from <height> --confirm-complete [--out <file>]",
    "Optional: --manifest <path> --chain <name> --leaves <n> --cycle-completed-at <iso> --notes <text>",
  ].join("\n"));
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) return usage();
  if (!opts.checkpoint) throw new Error("--checkpoint is required");
  if (!opts.confirmComplete) {
    throw new Error("--confirm-complete is required after verifying coverage/leaves/root and the 6h ingest cycle");
  }
  if (opts.expectedFrom === null || !Number.isSafeInteger(opts.expectedFrom) || opts.expectedFrom < 0) {
    throw new Error("--expected-from must be a non-negative integer");
  }
  const checkpointResponse = JSON.parse(fs.readFileSync(opts.checkpoint, "utf8"));
  const manifestPath = opts.manifest || latestVerifierManifest();
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const evidence = buildBackfillEvidence({
    checkpointResponse,
    manifest,
    chain: opts.chain,
    expectedFromHeight: opts.expectedFrom,
    confirmComplete: opts.confirmComplete,
    leaves: opts.leaves,
    cycleCompletedAt: opts.cycleCompletedAt,
    notes: opts.notes,
  });
  const json = JSON.stringify(evidence, null, 2) + "\n";
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, json);
    console.log(`wrote ${opts.out}`);
  } else {
    process.stdout.write(json);
  }
  const chain = evidence.chains[0];
  console.log(
    `backfill evidence valid: ${chain.source_chain_id} ${chain.indexed_from_height}..${chain.indexed_height} tip ${chain.tip_hash} root ${chain.activity_root}`
  );
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(`create-backfill-evidence: ${e.message}`);
    process.exit(1);
  }
}

module.exports = { parseArgs };
