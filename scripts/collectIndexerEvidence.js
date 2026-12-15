#!/usr/bin/env node
"use strict";

/**
 * collectIndexerEvidence.js — build signed evidence for the production two-indexer gate.
 *
 * Reads two (or more) BaaLS signed checkpoint feed JSON files/URLs (the saved response from
 * `POST /api/v1/oracle/checkpoint` or `GET /api/v1/oracle/checkpoint/latest/<chain>`), verifies
 * each EIP-712 signature (EOA offline, EIP-1271 via RPC), requires distinct operators and signers
 * with identical chain/tip/coverage/activity_root, and writes an `INDEXER_EVIDENCE` JSON file.
 *
 * Usage:
 *   node scripts/collectIndexerEvidence.js \
 *     --source dedi=/var/lib/.../checkpoint-a.json \
 *     --source partner=https://partner.example/checkpoint-b.json \
 *     --rpc https://arbitrum-sepolia-rpc.publicnode.com \
 *     --out deployments/indexer-evidence.json
 *
 * `--verifier` and `--chain-id` default to the newest deployments/zk-verifier-v2-*.json manifest.
 * `--expect-signer <operator>=<address>` pins an operator's expected signing key (repeatable).
 */

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const {
  checkpointDomain,
  buildEvidenceEntry,
  compareEntries,
  validateIndexerEvidence,
} = require("./lib/indexerEvidence");

const ROOT = path.resolve(__dirname, "..");

function latestVerifierManifest() {
  const dir = path.join(ROOT, "deployments");
  const files = fs.readdirSync(dir).filter((f) => /^zk-verifier-v2-.*\.json$/.test(f)).sort();
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8"));
}

function parseArgs(argv) {
  const opts = {
    sources: [],
    expectedSigners: {},
    maxSkewSeconds: 900,
    rpc: process.env.RPC_URL || null,
    verifier: process.env.V2_VERIFIER || process.env.BAALS_CHECKPOINT_VERIFIER || null,
    chainId: process.env.BAALS_CHECKPOINT_CHAIN_ID || null,
    out: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--source") {
      const spec = next();
      const eq = spec.indexOf("=");
      if (eq <= 0) throw new Error("--source expects <operator>=<path-or-url>");
      opts.sources.push({
        operator: spec.slice(0, eq),
        location: spec.slice(eq + 1),
      });
    } else if (arg === "--expect-signer") {
      const spec = next();
      const eq = spec.indexOf("=");
      if (eq <= 0) throw new Error("--expect-signer expects <operator>=<address>");
      opts.expectedSigners[spec.slice(0, eq).toLowerCase()] = spec.slice(eq + 1);
    } else if (arg === "--rpc") {
      opts.rpc = next();
    } else if (arg === "--verifier") {
      opts.verifier = next();
    } else if (arg === "--chain-id") {
      opts.chainId = next();
    } else if (arg === "--max-skew-seconds") {
      opts.maxSkewSeconds = Number(next());
      if (!Number.isSafeInteger(opts.maxSkewSeconds) || opts.maxSkewSeconds < 0) {
        throw new Error("--max-skew-seconds must be a non-negative integer");
      }
    } else if (arg === "--out") {
      opts.out = next();
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return opts;
}

function usage() {
  console.log(
    [
      "Usage: node scripts/collectIndexerEvidence.js --source <op>=<path|url> ... --out <file>",
      "Options:",
      "  --expect-signer <op>=<address>   pin an operator's expected signer (repeatable)",
      "  --verifier <address>             SP1DormancyVerifierV2 (default: newest manifest)",
      "  --chain-id <id>                  hub chain id (default: manifest chainId)",
      "  --rpc <url>                      required for contract/EIP-1271 signers",
      "  --max-skew-seconds <n>           allowed checkpoint timestamp skew (default 900)",
      "  --out <file>                     write evidence JSON (default stdout)",
    ].join("\n")
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    return;
  }
  if (opts.sources.length < 2) throw new Error("provide at least two --source entries");
  const manifest = latestVerifierManifest();
  const verifier = opts.verifier || (manifest && manifest.sp1DormancyVerifierV2);
  const chainId = opts.chainId || (manifest && manifest.chainId);
  if (!verifier || !chainId) {
    throw new Error("--verifier/--chain-id not given and no complete manifest found");
  }
  const domain = checkpointDomain(chainId, verifier);
  const provider = opts.rpc ? new ethers.JsonRpcProvider(opts.rpc) : null;

  const entries = [];
  for (const source of opts.sources) {
    const expectedSigner = opts.expectedSigners[source.operator.toLowerCase()] || null;
    const entry = await buildEvidenceEntry({
      operator: source.operator,
      location: source.location,
      expectedSigner,
      domain,
      provider,
    });
    entries.push(entry);
    console.log(
      `verified ${entry.operator}: signer=${entry.signer} (${entry.signature_type}) chain=${entry.source_chain_id} tip=${entry.tip_height} root=${entry.activity_root}`
    );
  }
  const agreement = compareEntries(entries, { maxSkewSeconds: opts.maxSkewSeconds });
  const evidence = {
    schema: "resurgence:indexer-evidence:v1",
    generated_at_utc: new Date().toISOString(),
    domain: {
      name: domain.name,
      version: domain.version,
      chainId: domain.chainId,
      verifyingContract: domain.verifyingContract,
    },
    agreement,
    checkpoints: entries,
  };
  // Self-check the generated object through the same validator the readiness gate uses.
  await validateIndexerEvidence(evidence, {
    domain,
    provider,
    maxSkewSeconds: opts.maxSkewSeconds,
  });

  const json = JSON.stringify(evidence, null, 2) + "\n";
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, json);
    console.log(`wrote ${opts.out}`);
  } else {
    process.stdout.write(json);
  }
  console.log(
    `two-indexer evidence valid: ${entries.length} independent signers agree on ${agreement.source_chain_id} tip ${agreement.tip_height} root ${agreement.activity_root}`
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`collect-indexer-evidence: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs };
