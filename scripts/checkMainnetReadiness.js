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
 *   INDEXER_EVIDENCE=/path/to/two-indexers.json signed evidence from scripts/collectIndexerEvidence.js
 *   BACKFILL_EVIDENCE=/path/to/backfill.json    complete ChronoNode archive/index coverage + guest hash
 *   ATTESTATION_SIGNOFF=/path/to/signoff.txt    on-chain attestation/submitter decision or signoff
 *   SUBMITTER_ADDRESS=0x...                     BaaLS claim submitter (must differ from checkpoint signer)
 *
 * Address overrides (defaults are the current Arbitrum Sepolia testnet hub):
 *   TOKEN_ADDRESS, VESTING_ADDRESS, REGISTRY_ADDRESS, DISTRIBUTOR_ADDRESS, NATIVE_POOL_ADDRESS,
 *   DORMANCY_CONTROLLER_ADDRESS, TIMELOCK_ADDRESS, GOVERNANCE_DELEGATE,
 *   EXPECTED_MAX_BOOST_BPS, EXPECTED_NATIVE_RATE_WEI
 *
 * The script reads the live hub and the newest zk-verifier-v2 manifest. It never sends transactions.
 */

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const { checkpointDomain, validateIndexerEvidence } = require("./lib/indexerEvidence");
const {
  validateBackfillEvidence,
  validateEvidenceConsistency,
} = require("./lib/mainnetEvidence");
const { validateAttestationSignoff } = require("./lib/attestationResolution");
const { validateLiveVestingDelegate } = require("./lib/vestingDelegate");

const ROOT = path.resolve(__dirname, "..");

const DEFAULTS = {
  token: "0x235dc81977E6293e0F4a5A57E7f52bE064c9397c",
  vesting: "0xC72576ba6f4B3032B9D5ed613026dDBd4781f291",
  registry: "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E",
  distributor: "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8",
  nativePool: "0xe0bD7c128E875fdE3B6c72C1cdC8f194feeF6018",
  dormancyController: "0x381866a63B43918B968ddF2F659abbe9c72919aB",
  timelock: "0xe404D4A415b956804383b0252C56C4aC8Fd7792B",
};
const ADDRESSES = {
  token: process.env.TOKEN_ADDRESS || DEFAULTS.token,
  vesting: process.env.VESTING_ADDRESS || DEFAULTS.vesting,
  registry: process.env.REGISTRY_ADDRESS || DEFAULTS.registry,
  distributor: process.env.DISTRIBUTOR_ADDRESS || DEFAULTS.distributor,
  nativePool: process.env.NATIVE_POOL_ADDRESS || DEFAULTS.nativePool,
  dormancyController: process.env.DORMANCY_CONTROLLER_ADDRESS || DEFAULTS.dormancyController,
  timelock: process.env.TIMELOCK_ADDRESS || DEFAULTS.timelock,
};
const BOOTSTRAP_SIGNER = "0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911";
const EXPOSED_RETIRED_SUBMITTER = "0x201624cBa366250D08bCdA95e6eF64151687A447";
const BITCOIN = ethers.encodeBytes32String("bitcoin");
const DOGECOIN = ethers.encodeBytes32String("dogecoin");
const MIN_MAINNET_TIMELOCK_DELAY = 2n * 24n * 60n * 60n;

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

async function checkIndexerEvidence(
  domain,
  provider,
  { requireFromGenesis = false, checkpointSigner = null } = {}
) {
  const p = process.env.INDEXER_EVIDENCE;
  if (!p) return { ok: false, reason: "INDEXER_EVIDENCE not set" };
  if (!fs.existsSync(p)) return { ok: false, reason: `INDEXER_EVIDENCE not found: ${p}` };
  let data;
  try {
    data = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    return { ok: false, reason: `INDEXER_EVIDENCE is not JSON: ${e.message}` };
  }
  try {
    const result = await validateIndexerEvidence(data, {
      domain,
      provider,
      maxSkewSeconds: 900,
      requireFromGenesis,
    });
    if (result.entries.length < 2) {
      return { ok: false, reason: "INDEXER_EVIDENCE needs at least two signed entries" };
    }
    if (
      checkpointSigner &&
      checkpointSigner !== ethers.ZeroAddress &&
      !result.entries.some(
        (entry) => String(entry.signer).toLowerCase() === checkpointSigner.toLowerCase()
      )
    ) {
      return {
        ok: false,
        reason:
          `INDEXER_EVIDENCE signers are not bound to the live checkpointSigner ${checkpointSigner}; ` +
          "at least one operator checkpoint must be signed by the configured checkpoint signer",
      };
    }
    const agreement = result.agreement;
    if (agreement.source_chain_id !== "bitcoin") {
      return {
        ok: false,
        reason: `INDEXER_EVIDENCE chain must be bitcoin, got ${agreement.source_chain_id}`,
      };
    }
    return {
      ok: true,
      agreement,
      summary: `${result.entries.length} independent signers agree on ${agreement.source_chain_id} tip ${agreement.tip_height} coverage ${agreement.indexed_from_height}..${agreement.indexed_height} root ${agreement.activity_root}`,
    };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

async function checkBackfillEvidence(
  manifest,
  requiredChains,
  { requireFromGenesis = false, requireCycleCompletedAt = false } = {}
) {
  const file = nonEmptyFileEnv("BACKFILL_EVIDENCE");
  if (!file.ok) return { ok: false, reason: file.reason };
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file.path, "utf8"));
  } catch (e) {
    return { ok: false, reason: `BACKFILL_EVIDENCE is not JSON: ${e.message}` };
  }
  try {
    const result = validateBackfillEvidence(data, {
      expectedProgramId: manifest && manifest.programIdV2,
      expectedElfSha256: manifest && manifest.guestElfSha256,
      requiredChains,
      requireFromGenesis,
      requireCycleCompletedAt,
    });
    const chains = result.chains
      .map((c) => `${c.source_chain_id} ${c.indexed_from_height}..${c.indexed_height}`)
      .join(", ");
    return {
      ok: true,
      chains: result.chains,
      summary: `complete index coverage (${chains}) with guest ${result.programId.slice(0, 10)}… ELF ${result.elfSha256.slice(0, 12)}…`,
    };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

function parseExpectedBigIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer`);
  return BigInt(raw);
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
  const expectedMaxBoostBps = parseExpectedBigIntEnv("EXPECTED_MAX_BOOST_BPS", 10_000n);
  const expectedNativeRate = parseExpectedBigIntEnv(
    "EXPECTED_NATIVE_RATE_WEI",
    250_000_000_000_000_000n
  );

  console.log(`mainnet-readiness: chainId ${net.chainId}`);
  if (!manifest) {
    fail("no deployments/zk-verifier-v2-*.json manifest");
  }

  let btcMin = 0;
  let dogeMin = 0;
  let productionThresholds = false;
  if (manifest) {
    const thresholdVerifier = new ethers.Contract(
      manifest.sp1DormancyVerifierV2,
      ["function minThresholdBlocks(bytes32) view returns (uint64)"],
      provider
    );
    btcMin = Number(await thresholdVerifier.minThresholdBlocks(BITCOIN).catch(() => 0));
    dogeMin = Number(await thresholdVerifier.minThresholdBlocks(DOGECOIN).catch(() => 0));
    productionThresholds = btcMin >= 262800 || dogeMin > 0;
  }

  // 1. External audit report evidence.
  const audit = nonEmptyFileEnv("AUDIT_REPORT");
  if (audit.ok) pass(`external audit report supplied (${audit.path})`);
  else fail(`external audit: ${audit.reason}`);

  // 2. Challenge window or two independent indexers (signed evidence, re-verified here).
  let idx = { ok: false, reason: "V2 verifier manifest missing; cannot verify indexer evidence" };
  if (manifest) {
    const domain = checkpointDomain(net.chainId, manifest.sp1DormancyVerifierV2);
    const signerForBoundCheck = await new ethers.Contract(
      manifest.sp1DormancyVerifierV2,
      ["function checkpointSigner() view returns (address)"],
      provider
    )
      .checkpointSigner()
      .catch(() => ethers.ZeroAddress);
    idx = await checkIndexerEvidence(domain, provider, {
      requireFromGenesis: productionThresholds,
      checkpointSigner: signerForBoundCheck,
    });
  }
  if (idx.ok) pass(`production gate: ${idx.summary}`);
  else fail(`challenge window / two independent indexers: ${idx.reason}`);

  let submitter = null;
  let checkpointSafeOwners = [];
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
    const expectedTimelock = ADDRESSES.timelock;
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
      checkpointSafeOwners = Array.isArray(owners) ? owners.map((o) => String(o).toLowerCase()) : [];
      if (threshold >= 2 && owners.length >= 3) pass(`checkpoint signer ${signer} is EIP-1271 Safe ${threshold}-of-${owners.length}`);
      else fail(`checkpoint signer contract ${signer} is not a >=2-of-3 Safe (threshold=${threshold}, owners=${owners.length})`);
    } else {
      fail(`checkpoint signer ${signer} is an EOA (production requires an EIP-1271 2-of-3 Safe)`);
    }

    // Checkpoint signer and claim submitter must be separate keys/roles, and never the exposed key.
    const submitterRaw = process.env.SUBMITTER_ADDRESS;
    if (!submitterRaw) {
      fail("SUBMITTER_ADDRESS not set; cannot verify checkpoint signer/submitter separation or attested-path roles");
    } else if (!ethers.isAddress(submitterRaw)) {
      fail(`SUBMITTER_ADDRESS is not a valid address: ${submitterRaw}`);
    } else {
      const submitterAddress = ethers.getAddress(submitterRaw);
      const lowerSubmitter = submitterAddress.toLowerCase();
      if (lowerSubmitter === ethers.ZeroAddress.toLowerCase()) {
        fail("SUBMITTER_ADDRESS is the zero address; use a separate production relayer key");
      } else if (lowerSubmitter === EXPOSED_RETIRED_SUBMITTER.toLowerCase()) {
        fail(`claim submitter ${submitterAddress} is the exposed retired key; never reuse it`);
      } else if (lowerSubmitter === BOOTSTRAP_SIGNER.toLowerCase()) {
        fail(`claim submitter ${submitterAddress} is the bootstrap/deployer key; use a separate relayer key`);
      } else if (signer !== ethers.ZeroAddress && lowerSubmitter === signer.toLowerCase()) {
        fail(`claim submitter ${submitterAddress} is the same key as the checkpoint signer`);
      } else if (checkpointSafeOwners.includes(lowerSubmitter)) {
        fail(`claim submitter ${submitterAddress} is an owner of checkpoint Safe ${signer}; use a separate relayer key`);
      } else {
        submitter = submitterAddress;
        pass(`claim submitter ${submitter} is distinct from checkpoint signer ${signer} and its owners`);
      }
    }

    // 3. Never let production thresholds or DOGE open on a canary deployment.
    console.log(`      V2 verifier ${v2} owner=${owner} btcMin=${btcMin} dogeMin=${dogeMin} signer=${signer}`);
    if (productionThresholds) {
      // If production thresholds are set, require the production gate evidence and audit.
      if (!audit.ok || !idx.ok) fail(`production thresholds (btc=${btcMin}, doge=${dogeMin}) are set without audit/indexer gates`);
      else pass(`production thresholds configured (btc=${btcMin}, doge=${dogeMin}) with gates evidenced`);
    } else {
      pass(`production thresholds not set on this hub (btc=${btcMin}, doge=${dogeMin}); canary remains bounded`);
    }
  }

  // 4. Backfill/index coverage + guest ELF hash (gate 5).
  const requiredChains = ["bitcoin"];
  if (dogeMin > 0) requiredChains.push("dogecoin");
  const backfill = await checkBackfillEvidence(manifest, requiredChains, {
    requireFromGenesis: productionThresholds,
    requireCycleCompletedAt: productionThresholds,
  });
  if (backfill.ok) pass(`backfill/index coverage: ${backfill.summary}`);
  else fail(`backfill/index coverage + guest hash: ${backfill.reason}`);
  if (idx.ok && backfill.ok) {
    try {
      const consistent = validateEvidenceConsistency({
        indexerAgreement: idx.agreement,
        backfillChains: backfill.chains,
      });
      pass(
        `indexer/backfill evidence consistent (${consistent.source_chain_id} from ` +
          `${consistent.indexed_from_height}, indexer tip ${consistent.indexer_tip_height}, ` +
          `backfill height ${consistent.backfill_indexed_height})`
      );
    } catch (e) {
      fail(`indexer/backfill evidence inconsistent: ${e.message}`);
    }
  }

  // 5. Tokenomics governance state (gate 6).
  try {
    const pool = new ethers.Contract(
      ADDRESSES.nativePool,
      [
        "function maxBoostBps() view returns (uint256)",
        "function rewardRatePerSecond() view returns (uint256)",
      ],
      provider
    );
    const controller = new ethers.Contract(
      ADDRESSES.dormancyController,
      [
        "function epochDuration() view returns (uint256)",
        "function maxRewardPerWalletPerEpoch() view returns (uint256)",
        "function maxRewardPerChainPerEpoch() view returns (uint256)",
        "function maxRewardGlobalPerEpoch() view returns (uint256)",
      ],
      provider
    );
    const [maxBoost, rate, epochDuration, walletCap, chainCap, globalCap] = await Promise.all([
      pool.maxBoostBps(),
      pool.rewardRatePerSecond(),
      controller.epochDuration(),
      controller.maxRewardPerWalletPerEpoch(),
      controller.maxRewardPerChainPerEpoch(),
      controller.maxRewardGlobalPerEpoch(),
    ]);
    if (maxBoost === expectedMaxBoostBps) {
      pass(`native pool maxBoostBps=${maxBoost} (1x launch policy)`);
    } else {
      fail(`native pool maxBoostBps=${maxBoost}; expected ${expectedMaxBoostBps}`);
    }
    if (rate === expectedNativeRate) {
      pass(`native pool rewardRatePerSecond=${ethers.formatEther(rate)} RESURGE/s`);
    } else {
      fail(
        `native pool rewardRatePerSecond=${ethers.formatEther(rate)} RESURGE/s; expected ${ethers.formatEther(expectedNativeRate)}`
      );
    }
    if (epochDuration >= 3600n && epochDuration <= 365n * 86400n) {
      pass(`dormancy epochDuration=${epochDuration}s`);
    } else {
      fail(`dormancy epochDuration=${epochDuration}s is outside 1h..365d`);
    }
    if (walletCap <= chainCap && chainCap <= globalCap) {
      pass(
        `dormancy claim caps monotone: wallet=${ethers.formatEther(walletCap)} chain=${ethers.formatEther(chainCap)} global=${ethers.formatEther(globalCap)} per epoch`
      );
    } else {
      fail(
        `dormancy claim caps not monotone: wallet=${walletCap} chain=${chainCap} global=${globalCap}`
      );
    }
  } catch (e) {
    fail(`tokenomics checks failed: ${e.message}`);
  }

  // 6. Timelock delay floor (gate 9 operational).
  try {
    const timelock = new ethers.Contract(
      ADDRESSES.timelock,
      ["function getMinDelay() view returns (uint256)"],
      provider
    );
    const delay = await timelock.getMinDelay();
    if (delay >= MIN_MAINNET_TIMELOCK_DELAY) {
      pass(`timelock minDelay=${delay}s (>= 2 days)`);
    } else {
      fail(`timelock minDelay=${delay}s; production requires >= 2 days (172800s)`);
    }
  } catch (e) {
    fail(`timelock minDelay check failed: ${e.message}`);
  }

  // 7. Vesting delegation must be a governance-controlled contract/multisig/timelock,
  //    never the bootstrap signer or an EOA (and must match GOVERNANCE_DELEGATE when supplied).
  try {
    const token = new ethers.Contract(ADDRESSES.token, ["function delegates(address) view returns (address)"], provider);
    const vestDelegate = await token.delegates(ADDRESSES.vesting).catch(() => ethers.ZeroAddress);
    const delegateCode =
      vestDelegate && vestDelegate.toLowerCase() !== ethers.ZeroAddress.toLowerCase()
        ? await provider.getCode(vestDelegate).catch(() => "0x")
        : "0x";
    const checked = validateLiveVestingDelegate({
      delegate: vestDelegate,
      expectedDelegate: process.env.GOVERNANCE_DELEGATE || null,
      timelock: ADDRESSES.timelock,
      isContract: Boolean(delegateCode && delegateCode !== "0x"),
    });
    pass(`vesting votes delegated to governance-controlled delegate ${checked.delegate}`);
  } catch (e) {
    fail(e.message);
  }

  // 8. Attested-path signoff evidence + on-chain roles kept closed.
  if (submitter) {
    try {
      const roleAbi = ["function hasRole(bytes32 role, address account) view returns (bool)"];
      const registry = new ethers.Contract(ADDRESSES.registry, roleAbi, provider);
      const distributor = new ethers.Contract(ADDRESSES.distributor, roleAbi, provider);
      const oracleRole = ethers.keccak256(ethers.toUtf8Bytes("DORMANCY_ORACLE_ROLE"));
      const relayRole = ethers.keccak256(ethers.toUtf8Bytes("RELAY_MINTER_ROLE"));
      const [registryOracle, distributorOracle, distributorRelay] = await Promise.all([
        registry.hasRole(oracleRole, submitter),
        distributor.hasRole(oracleRole, submitter),
        distributor.hasRole(relayRole, submitter),
      ]);
      if (registryOracle || distributorOracle || distributorRelay) {
        fail(
          `attested/relay roles still granted to submitter ${submitter} on-chain (registry.oracle=${registryOracle}, distributor.oracle=${distributorOracle}, distributor.relay=${distributorRelay})`
        );
      } else {
        pass(`attested oracle/relay roles are not granted to submitter ${submitter} on-chain`);
      }
    } catch (e) {
      fail(`attested-path role check failed: ${e.message}`);
    }
  }
  const signoff = nonEmptyFileEnv("ATTESTATION_SIGNOFF");
  if (!signoff.ok) {
    fail(`on-chain attestation/submitter decision: ${signoff.reason}`);
  } else {
    try {
      const validated = validateAttestationSignoff(fs.readFileSync(signoff.path, "utf8"));
      pass(
        `attested path decision supplied (${signoff.path}; ${validated.resolutionId}, ` +
          `${validated.txHashes.length} tx/proposal hash(es), adopted ${validated.date})`
      );
    } catch (e) {
      fail(`on-chain attestation/submitter decision: ATTESTATION_SIGNOFF invalid: ${e.message}`);
    }
  }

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
