#!/usr/bin/env node
"use strict";

/**
 * monitorOperations.js — read-only checkpoint-freshness and minted-amount monitor.
 *
 * Usage:
 *   RPC_URL=https://arbitrum-sepolia-rpc.publicnode.com \
 *   BAALS_URL=http://127.0.0.1:18080 \
 *   node scripts/monitorOperations.js
 *
 * Exit 0 healthy, 1 alert(s), 2 configuration error. Set ALERT_WEBHOOK_URL to POST alerts.
 * Optional env:
 *   CHAIN=bitcoin, CHECKPOINT_FRESHNESS_WARN_SECONDS=600,
 *   MAX_CHECKPOINT_AGE_CEILING_SECONDS=900, MIN_NONCE_LAG=3,
 *   EXPECTED_VERIFIER_OWNER=<timelock>, MINTED_CAP_WARN_BPS=8000,
 *   MINTED_DELTA_WARN_WEI=<wei>, EXPECTED_PREMINT_WEI=<wei>, MONITOR_STATE_FILE=<path>,
 *   TOKEN_ADDRESS / DISTRIBUTOR_ADDRESS / NATIVE_POOL_ADDRESS / DORMANCY_CONTROLLER_ADDRESS,
 *   V2_VERIFIER_ADDRESS (defaults come from the newest deployment manifest).
 */

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const {
  chainIdWord,
  checkpointDomain,
  buildEvidenceEntry,
} = require("./lib/indexerEvidence");
const { evaluateMonitorSnapshot, toBigInt } = require("./lib/operationsMonitor");

const ROOT = path.resolve(__dirname, "..");
const DEFAULTS = {
  token: "0x235dc81977E6293e0F4a5A57E7f52bE064c9397c",
  distributor: "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8",
  nativePool: "0xe0bD7c128E875fdE3B6c72C1cdC8f194feeF6018",
  dormancyController: "0x381866a63B43918B968ddF2F659abbe9c72919aB",
};

function latestVerifierManifest() {
  const dir = path.join(ROOT, "deployments");
  const files = fs.readdirSync(dir).filter((f) => /^zk-verifier-v2-.*\.json$/.test(f)).sort();
  if (!files.length) throw new Error("no deployments/zk-verifier-v2-*.json manifest");
  return JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8"));
}

function readState(file) {
  if (!file || !fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function writeState(file, data) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

async function sendWebhook(url, payload) {
  if (!url) return;
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) console.error(`monitorOperations: webhook HTTP ${resp.status}`);
  } catch (e) {
    console.error(`monitorOperations: webhook failed: ${e.message}`);
  }
}

async function main() {
  const rpc = process.env.RPC_URL;
  if (!rpc) {
    console.error("monitorOperations: set RPC_URL");
    process.exit(2);
  }
  const chain = process.env.CHAIN || "bitcoin";
  const baalsUrl = (process.env.BAALS_URL || "http://127.0.0.1:18080").replace(/\/+$/, "");
  const checkpointUrl = process.env.CHECKPOINT_URL
    || `${baalsUrl}/api/v1/oracle/checkpoint/latest/${encodeURIComponent(chain)}`;
  const manifest = latestVerifierManifest();
  const provider = new ethers.JsonRpcProvider(rpc);
  const net = await provider.getNetwork();

  const tokenAddr = process.env.TOKEN_ADDRESS || DEFAULTS.token;
  const distributorAddr = process.env.DISTRIBUTOR_ADDRESS || DEFAULTS.distributor;
  const poolAddr = process.env.NATIVE_POOL_ADDRESS || DEFAULTS.nativePool;
  const controllerAddr = process.env.DORMANCY_CONTROLLER_ADDRESS || DEFAULTS.dormancyController;
  const verifierAddr = process.env.V2_VERIFIER_ADDRESS || manifest.sp1DormancyVerifierV2;

  const verifier = new ethers.Contract(
    verifierAddr,
    [
      "function checkpointSigner() view returns (address)",
      "function latestNonce(bytes32) view returns (uint64)",
      "function nonceLag() view returns (uint64)",
      "function maxCheckpointAge() view returns (uint64)",
      "function owner() view returns (address)",
    ],
    provider
  );
  const distributor = new ethers.Contract(
    distributorAddr,
    ["function totalResurgeMinted() view returns (uint256)", "function maxMintSupply() view returns (uint256)"],
    provider
  );
  const token = new ethers.Contract(
    tokenAddr,
    [
      "function totalSupply() view returns (uint256)",
      "function cap() view returns (uint256)",
      "function initialCap() view returns (uint256)",
      "function totalBurned() view returns (uint256)",
    ],
    provider
  );
  const pool = new ethers.Contract(
    poolAddr,
    [
      "function rewardRatePerSecond() view returns (uint256)",
      "function maxBoostBps() view returns (uint256)",
      "function totalStakedSupply() view returns (uint256)",
    ],
    provider
  );
  const controller = new ethers.Contract(
    controllerAddr,
    [
      "function epochDuration() view returns (uint256)",
      "function maxRewardPerWalletPerEpoch() view returns (uint256)",
      "function maxRewardPerChainPerEpoch() view returns (uint256)",
      "function maxRewardGlobalPerEpoch() view returns (uint256)",
    ],
    provider
  );

  const [expectedSigner, onchainLatestNonce, nonceLag, maxCheckpointAge, verifierOwner,
    totalResurgeMinted, maxMintSupply, totalSupply, cap, initialCap, totalBurned,
    rewardRatePerSecond, maxBoostBps, totalStakedSupply, epochDuration,
    walletCap, chainCap, globalCap] = await Promise.all([
    verifier.checkpointSigner(),
    verifier.latestNonce(chainIdWord(chain)),
    verifier.nonceLag(),
    verifier.maxCheckpointAge(),
    verifier.owner(),
    distributor.totalResurgeMinted(),
    distributor.maxMintSupply(),
    token.totalSupply(),
    token.cap(),
    token.initialCap().catch(() => null),
    token.totalBurned().catch(() => null),
    pool.rewardRatePerSecond().catch(() => null),
    pool.maxBoostBps().catch(() => null),
    pool.totalStakedSupply().catch(() => null),
    controller.epochDuration().catch(() => null),
    controller.maxRewardPerWalletPerEpoch().catch(() => null),
    controller.maxRewardPerChainPerEpoch().catch(() => null),
    controller.maxRewardGlobalPerEpoch().catch(() => null),
  ]);

  let entry = null;
  let feedError = null;
  try {
    const domain = checkpointDomain(net.chainId, verifierAddr);
    entry = await buildEvidenceEntry({
      operator: "self-monitor",
      location: checkpointUrl,
      expectedSigner,
      domain,
      provider,
    });
  } catch (e) {
    feedError = e.message;
  }

  let signerSafeThreshold = null;
  let signerSafeOwnerCount = null;
  try {
    const signerCode =
      expectedSigner && expectedSigner.toLowerCase() !== ethers.ZeroAddress.toLowerCase()
        ? await provider.getCode(expectedSigner).catch(() => "0x")
        : "0x";
    if (signerCode && signerCode !== "0x") {
      const safe = new ethers.Contract(
        expectedSigner,
        [
          "function getThreshold() view returns (uint256)",
          "function getOwners() view returns (address[])",
        ],
        provider
      );
      const [threshold, owners] = await Promise.all([
        safe.getThreshold().catch(() => null),
        safe.getOwners().catch(() => null),
      ]);
      if (threshold !== null) signerSafeThreshold = threshold.toString();
      if (owners !== null) signerSafeOwnerCount = owners.length.toString();
    }
  } catch {
    // Leave null fields so the pure evaluator fails closed with CHECKPOINT_SIGNER_NOT_SAFE.
  }

  const stateFile = process.env.MONITOR_STATE_FILE || null;
  const state = readState(stateFile);
  const snapshot = {
    nowSeconds: Math.floor(Date.now() / 1000),
    error: feedError,
    checkpoint: entry,
    expectedSigner,
    verifierOwner: verifierOwner ?? null,
    expectedVerifierOwner: process.env.EXPECTED_VERIFIER_OWNER || null,
    signerSafeThreshold,
    signerSafeOwnerCount,
    onchainLatestNonce: onchainLatestNonce.toString(),
    nonceLag: nonceLag.toString(),
    maxCheckpointAge: maxCheckpointAge.toString(),
    previousTotalResurgeMinted: state.totalResurgeMinted ?? null,
    distributor: {
      totalResurgeMinted: totalResurgeMinted.toString(),
      maxMintSupply: maxMintSupply.toString(),
    },
    token: {
      totalSupply: totalSupply.toString(),
      cap: cap.toString(),
      initialCap: initialCap === null ? null : initialCap.toString(),
      totalBurned: totalBurned === null ? null : totalBurned.toString(),
    },
    premintWei: process.env.EXPECTED_PREMINT_WEI || null,
  };
  const thresholds = {
    checkpointFreshnessWarnSeconds: Number(process.env.CHECKPOINT_FRESHNESS_WARN_SECONDS || 600),
    maxCheckpointAgeCeilingSeconds: Number(process.env.MAX_CHECKPOINT_AGE_CEILING_SECONDS || 900),
    minNonceLag: Number(process.env.MIN_NONCE_LAG || 3),
    mintedCapWarnBps: Number(process.env.MINTED_CAP_WARN_BPS || 8000),
    mintedDeltaWarnWei: toBigInt(process.env.MINTED_DELTA_WARN_WEI, null),
    expectedPremintWei: toBigInt(process.env.EXPECTED_PREMINT_WEI, ethers.parseEther("1000000")),
  };
  const result = evaluateMonitorSnapshot(snapshot, thresholds);
  const observed = {
    generated_at_utc: new Date().toISOString(),
    chainId: Number(net.chainId),
    chain,
    verifier: verifierAddr,
    verifierOwner,
    expectedSigner,
    checkpointUrl,
    onchainLatestNonce: onchainLatestNonce.toString(),
    nonceLag: nonceLag.toString(),
    maxCheckpointAge: maxCheckpointAge.toString(),
    checkpointSignerSafe: {
      threshold: signerSafeThreshold,
      owners: signerSafeOwnerCount,
    },
    checkpoint: entry && {
      nonce: entry.nonce,
      checkpoint_time: entry.checkpoint_time,
      tip_height: entry.tip_height,
      indexed_from_height: entry.indexed_from_height,
      indexed_height: entry.indexed_height,
      activity_root: entry.activity_root,
      signer: entry.signer,
      signature_type: entry.signature_type,
      verified: entry.verified,
    },
    minted: {
      totalResurgeMinted: totalResurgeMinted.toString(),
      maxMintSupply: maxMintSupply.toString(),
      totalSupply: totalSupply.toString(),
      cap: cap.toString(),
      totalBurned: totalBurned === null ? null : totalBurned.toString(),
      mintedCapBps: result.info.mintedCapBps ?? null,
    },
    tokenomics: {
      rewardRatePerSecond: rewardRatePerSecond === null ? null : rewardRatePerSecond.toString(),
      maxBoostBps: maxBoostBps === null ? null : maxBoostBps.toString(),
      totalStakedSupply: totalStakedSupply === null ? null : totalStakedSupply.toString(),
      epochDuration: epochDuration === null ? null : epochDuration.toString(),
      walletCapPerEpoch: walletCap === null ? null : walletCap.toString(),
      chainCapPerEpoch: chainCap === null ? null : chainCap.toString(),
      globalCapPerEpoch: globalCap === null ? null : globalCap.toString(),
    },
    result,
  };

  if (stateFile) {
    writeState(stateFile, {
      updated_at_utc: new Date().toISOString(),
      totalResurgeMinted: totalResurgeMinted.toString(),
      checkpointNonce: entry ? entry.nonce : state.checkpointNonce ?? null,
      checkpointTime: entry ? entry.checkpoint_time : state.checkpointTime ?? null,
    });
  }

  console.log(JSON.stringify(observed, null, 2));
  for (const w of result.warnings) console.log(`WARN  [${w}]`);
  for (const a of result.alerts) console.log(`ALERT ${a.code}: ${a.message}`);
  if (result.alerts.length) {
    await sendWebhook(process.env.ALERT_WEBHOOK_URL, {
      source: "resurgence-operations-monitor",
      chain,
      chainId: Number(net.chainId),
      alerts: result.alerts,
      checkpoint: observed.checkpoint,
      minted: observed.minted,
    });
    process.exit(1);
  }
  console.log(`monitorOperations: HEALTHY (${observed.chain} checkpoint age ${result.info.checkpointAgeSeconds ?? "?"}s, minted ${result.info.mintedCapBps ?? "?"} bps of cap)`);
}

main().catch((err) => {
  console.error(`monitorOperations: ${err.message}`);
  process.exit(2);
});
