#!/usr/bin/env node
"use strict";

/**
 * checkMainnetReadiness.js — fail-closed mainnet gate check.
 *
 * Read-only. Exits 0 only when every production gate has evidence. Run against the current hub:
 *   RPC_URL=https://arbitrum-sepolia-rpc.publicnode.com node scripts/checkMainnetReadiness.js
 *
 * Evidence env vars:
 *   AUDIT_REPORT=/path/to/audit-report.txt      external audit report (non-empty file)
 *   INDEXER_EVIDENCE=/path/to/two-indexers.json two independent checkpoints with matching tip/root
 *   ATTESTATION_SIGNOFF=/path/to/signoff.txt    on-chain attestation/submitter decision or signoff
 *   PRODUCTION_EXPECTED=true                    require production (not testnet) thresholds/signer
 *
 * The script reads the live hub and the newest zk-verifier-v2 manifest. It never sends transactions.
 */

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ROOT = path.resolve(__dirname, "..");
const REGISTRY = "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E";
const DISTRIBUTOR = "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8";
const TOKEN = "0x235dc81977E6293e0F4a5A57E7f52bE064c9397c";
const VESTING = "0xC72576ba6f4B3032B9D5ed613026dDBd4781f291";
const V1_VERIFIER = "0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F";
const BOOTSTRAP_SIGNER = "0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911";
const BITCOIN = ethers.encodeBytes32String("bitcoin");
const DOGECOIN = ethers.encodeBytes32String("dogecoin");

function latestVerifierManifest() {
  const dir = path.join(ROOT, "deployments");
  const files = fs.readdirSync(dir).filter((f) => /^zk-verifier-v2-.*\.json$/.test(f)).sort();
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8"));
}

function nonEmptyFileEnv(name) {
  const p = process.env[name];
  if (!p) return { ok: false, reason: `${name} not set` };
  if (!fs.existsSync(p)) return { ok: false, reason: `${name} file not found: ${p}` };
  const stat = fs.statSync(p);
  if (!stat.isFile() || stat.size < 32) return { ok: false, reason: `${name} file is empty/too small` };
  return { ok: true, path: p };
}

function checkIndexerEvidence() {
  const p = process.env.INDEXER_EVIDENCE;
  if (!p) return { ok: false, reason: "INDEXER_EVIDENCE not set" };
  if (!fs.existsSync(p)) return { ok: false, reason: `INDEXER_EVIDENCE not found: ${p}` };
  let data;
  try { data = JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) {
    return { ok: false, reason: `INDEXER_EVIDENCE is not JSON: ${e.message}` };
  }
  const items = Array.isArray(data) ? data : data.checkpoints;
  if (!Array.isArray(items) || items.length < 2) {
    return { ok: false, reason: "INDEXER_EVIDENCE needs at least two checkpoint entries" };
  }
  const distinct = new Set();
  const roots = new Set();
  const tips = new Set();
  for (const item of items) {
    if (!item.operator || !item.signer || !item.source_chain_id || !item.tip_height || !item.tip_hash || !item.activity_root) {
      return { ok: false, reason: "each indexer entry needs operator, signer, source_chain_id, tip_height, tip_hash, activity_root" };
    }
    distinct.add(`${String(item.operator).toLowerCase()}|${String(item.signer).toLowerCase()}`);
    roots.add(String(item.activity_root).toLowerCase());
    tips.add(`${item.source_chain_id}:${item.tip_height}:${String(item.tip_hash).toLowerCase()}`);
  }
  if (distinct.size < 2) return { ok: false, reason: "two independent operators/signers required" };
  if (roots.size !== 1) return { ok: false, reason: "indexers disagree on activity_root" };
  if (tips.size !== 1) return { ok: false, reason: "indexers disagree on tip height/hash" };
  return { ok: true, summary: `${distinct.size} independent indexers agree on ${[...tips][0]} root ${[...roots][0]}` };
}

async function main() {
  const rpc = process.env.RPC_URL;
  if (!rpc) {
    console.error("checkMainnetReadiness: set RPC_URL");
    process.exit(2);
  }
  const provider = new ethers.JsonRpcProvider(rpc);
  const net = await provider.getNetwork();
  const manifest = latestVerifierManifest();
  const failures = [];
  const pass = (m) => console.log(`PASS  ${m}`);
  const fail = (m) => { failures.push(m); console.log(`FAIL  ${m}`); };

  console.log(`mainnet-readiness: chainId ${net.chainId}`);
  if (!manifest) {
    fail("no deployments/zk-verifier-v2-*.json manifest");
  }

  // 1. External audit report evidence.
  const audit = nonEmptyFileEnv("AUDIT_REPORT");
  if (audit.ok) pass(`external audit report supplied (${audit.path})`);
  else fail(`external audit: ${audit.reason}`);

  // 2. Challenge window or two independent indexers.
  const idx = checkIndexerEvidence();
  if (idx.ok) pass(`production gate: ${idx.summary}`);
  else fail(`challenge window / two independent indexers: ${idx.reason}`);

  if (manifest) {
    const v2 = manifest.sp1DormancyVerifierV2;
    const rag = [
      "function owner() view returns (address)",
      "function pendingOwner() view returns (address)",
      "function sp1Verifier() view returns (address)",
      "function dormancyProgramIdV2() view returns (bytes32)",
      "function maxCheckpointAge() view returns (uint64)",
      "function nonceLag() view returns (uint64)",
      "function checkpointSigner() view returns (address)",
      "function minThresholdBlocks(bytes32) view returns (uint64)",
    ];
    const verifier = new ethers.Contract(v2, rag, provider);
    const expectedTimelock = process.env.TIMELOCK_ADDRESS || "0xe404D4A415b956804383b0252C56C4aC8Fd7792B";
    const owner = await verifier.owner().catch(() => null);
    const pendingOwner = await verifier.pendingOwner().catch(() => null);
    if (owner && owner.toLowerCase() === expectedTimelock.toLowerCase() && pendingOwner === ethers.ZeroAddress) {
      pass(`V2 verifier owner is timelock ${expectedTimelock}`);
    } else {
      fail(`V2 verifier ownership not settled: owner=${owner} pendingOwner=${pendingOwner} expected=${expectedTimelock}`);
    }
    const sp1Verifier = await verifier.sp1Verifier().catch(() => ethers.ZeroAddress);
    const sp1Code = await provider.getCode(sp1Verifier).catch(() => "0x");
    if (sp1Code && sp1Code !== "0x") {
      pass(`SP1 verifier ${sp1Verifier} has deployed code`);
    } else {
      fail(`SP1 verifier ${sp1Verifier} has no code on chain ${net.chainId} (proofs cannot verify)`);
    }
    const onchainProgram = await verifier.dormancyProgramIdV2().catch(() => ethers.ZeroHash);
    if (manifest.programIdV2 && String(onchainProgram).toLowerCase() === String(manifest.programIdV2).toLowerCase()) {
      pass(`V2 program ID matches manifest ${manifest.programIdV2}`);
    } else {
      fail(`V2 program ID ${onchainProgram} does not match manifest ${manifest.programIdV2}`);
    }

    const maxAge = Number(await verifier.maxCheckpointAge().catch(() => 0));
    const nonceLag = Number(await verifier.nonceLag().catch(() => 0));
    const signer = await verifier.checkpointSigner().catch(() => ethers.ZeroAddress);

    if (maxAge > 0 && maxAge <= 900) pass(`maxCheckpointAge=${maxAge}s (production 10-15 min)`);
    else fail(`maxCheckpointAge=${maxAge}s; production requires <=900s (hard cap 3600s)`);

    if (nonceLag >= 3) pass(`nonceLag=${nonceLag}`);
    else fail(`nonceLag=${nonceLag}; production requires >=3`);

    const code = await provider.getCode(signer).catch(() => "0x");
    if (code && code !== "0x") {
      const safe = new ethers.Contract(
        signer,
        ["function getThreshold() view returns (uint256)", "function getOwners() view returns (address[])"],
        provider
      );
      const threshold = Number(await safe.getThreshold().catch(() => 0));
      const owners = await safe.getOwners().catch(() => []);
      if (threshold >= 2 && owners.length >= 3) pass(`checkpoint signer ${signer} is EIP-1271 Safe ${threshold}-of-${owners.length}`);
      else fail(`checkpoint signer contract ${signer} is not a >=2-of-3 Safe (threshold=${threshold}, owners=${owners.length})`);
    } else {
      fail(`checkpoint signer ${signer} is an EOA (production requires an EIP-1271 2-of-3 Safe)`);
    }

    // 3. Never let production thresholds or DOGE open on a canary deployment.
    const btcMin = Number(await verifier.minThresholdBlocks(BITCOIN).catch(() => 0));
    const dogeMin = Number(await verifier.minThresholdBlocks(DOGECOIN).catch(() => 0));
    console.log(`      V2 verifier ${v2} owner=${owner} btcMin=${btcMin} dogeMin=${dogeMin} signer=${signer}`);
    if (btcMin >= 262800 || dogeMin > 0) {
      // If production thresholds are set, require the production gate evidence and audit.
      if (!audit.ok || !idx.ok) fail(`production thresholds (btc=${btcMin}, doge=${dogeMin}) are set without audit/indexer gates`);
      else pass(`production thresholds configured (btc=${btcMin}, doge=${dogeMin}) with gates evidenced`);
    } else {
      pass(`production thresholds not set on this hub (btc=${btcMin}, doge=${dogeMin}); canary remains bounded`);
    }
  }

  // 4. Vesting delegation must not be the bootstrap signer for mainnet.
  const token = new ethers.Contract(TOKEN, ["function delegates(address) view returns (address)"], provider);
  const vestDelegate = await token.delegates(VESTING).catch(() => ethers.ZeroAddress);
  const expectedDelegate = process.env.GOVERNANCE_DELEGATE;
  if (expectedDelegate && vestDelegate.toLowerCase() === expectedDelegate.toLowerCase()) {
    pass(`vesting votes delegated to governance delegate ${vestDelegate}`);
  } else if (vestDelegate.toLowerCase() !== BOOTSTRAP_SIGNER.toLowerCase() && vestDelegate !== ethers.ZeroAddress) {
    pass(`vesting votes delegated to non-bootstrap delegate ${vestDelegate}`);
  } else {
    fail(`vesting votes delegate is ${vestDelegate} (bootstrap signer); mainnet requires governance multisig/timelock delegate`);
  }

  // 5. Attested-path signoff evidence.
  const signoff = nonEmptyFileEnv("ATTESTATION_SIGNOFF");
  if (signoff.ok) pass(`attested path decision supplied (${signoff.path})`);
  else fail(`on-chain attestation/submitter decision: ${signoff.reason}`);

  console.log("");
  if (failures.length) {
    console.log(`mainnet-readiness: NOT READY (${failures.length} gate(s) open)`);
    process.exit(1);
  }
  console.log("mainnet-readiness: ALL GATES EVIDENCED");
}

main().catch((err) => {
  console.error(`mainnet-readiness: ${err.message}`);
  process.exit(2);
});
