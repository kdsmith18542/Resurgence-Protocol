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
 *   ATTESTATION_SIGNOFF=/path/to/signoff.txt    on-chain attestation/submitter decision or signoff
 *   SUBMITTER_ADDRESS=0x...                     BaaLS relayer (must not be a retired or bootstrap key)
 *   ROLE_SCAN_FROM_BLOCK=<n>                    first block for the role-holder log scan (default:
 *                                               the contract's deployment block from deployments/)
 *
 * Address overrides (defaults are the current Arbitrum Sepolia testnet hub):
 *   TOKEN_ADDRESS, VESTING_ADDRESS, REGISTRY_ADDRESS, DISTRIBUTOR_ADDRESS, NATIVE_POOL_ADDRESS,
 *   DORMANCY_CONTROLLER_ADDRESS, TIMELOCK_ADDRESS, GOVERNANCE_ADDRESS, GOVERNANCE_DELEGATE,
 *   EXPECTED_MAX_BOOST_BPS, EXPECTED_NATIVE_RATE_WEI
 *
 * The zk dormancy bounty was removed on 2026-12-17. Its checkpoint, indexer, backfill and guest ELF
 * gates went with it; this script instead fails while a live registry or distributor
 * implementation still exposes a bounty entry point, or anyone besides the timelock holds
 * SP1_VERIFIER_ROLE. It reads the live hub only and never sends transactions.
 */

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const { validateAttestationSignoff } = require("./lib/attestationResolution");
const { validateLiveVestingDelegate } = require("./lib/vestingDelegate");
const {
  unexpectedRoleHolders,
  adoptionExecuted,
  RETIRED_BOUNTY_SELECTORS,
  exposedSelectors,
} = require("./lib/readinessChecks");
const { currentRoleHolders } = require("./lib/roleEvents");

const ROOT = path.resolve(__dirname, "..");

const DEFAULTS = {
  token: "0x235dc81977E6293e0F4a5A57E7f52bE064c9397c",
  vesting: "0xC72576ba6f4B3032B9D5ed613026dDBd4781f291",
  registry: "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E",
  distributor: "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8",
  nativePool: "0xe0bD7c128E875fdE3B6c72C1cdC8f194feeF6018",
  dormancyController: "0x381866a63B43918B968ddF2F659abbe9c72919aB",
  timelock: "0xe404D4A415b956804383b0252C56C4aC8Fd7792B",
  governance: "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3",
};
const ADDRESSES = {
  token: process.env.TOKEN_ADDRESS || DEFAULTS.token,
  vesting: process.env.VESTING_ADDRESS || DEFAULTS.vesting,
  registry: process.env.REGISTRY_ADDRESS || DEFAULTS.registry,
  distributor: process.env.DISTRIBUTOR_ADDRESS || DEFAULTS.distributor,
  nativePool: process.env.NATIVE_POOL_ADDRESS || DEFAULTS.nativePool,
  dormancyController: process.env.DORMANCY_CONTROLLER_ADDRESS || DEFAULTS.dormancyController,
  timelock: process.env.TIMELOCK_ADDRESS || DEFAULTS.timelock,
  governance: process.env.GOVERNANCE_ADDRESS || DEFAULTS.governance,
};
const BOOTSTRAP_SIGNER = "0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911";
const EXPOSED_RETIRED_SUBMITTER = "0x201624cBa366250D08bCdA95e6eF64151687A447";
// EIP-1967 implementation slot: keccak256("eip1967.proxy.implementation") - 1.
const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const MIN_MAINNET_TIMELOCK_DELAY = 2n * 24n * 60n * 60n;

/** Deployment block of `address` from the deployment anchor manifests, or null. */
function deploymentBlockFor(address) {
  const dir = path.join(ROOT, "deployments");
  let best = null;
  for (const file of fs.readdirSync(dir).filter((f) => /^resurgence-deployment-manifest-.*\.json$/.test(f))) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    for (const chain of data.chains || []) {
      for (const c of chain.contracts || []) {
        if (String(c.address).toLowerCase() === address.toLowerCase() && Number.isInteger(c.deployment_block)) {
          best = best === null ? c.deployment_block : Math.min(best, c.deployment_block);
        }
      }
    }
  }
  return best;
}

function nonEmptyFileEnv(name) {
  const p = process.env[name];
  if (!p) return { ok: false, reason: `${name} not set` };
  if (!fs.existsSync(p)) return { ok: false, reason: `${name} file not found: ${p}` };
  const stat = fs.statSync(p);
  if (!stat.isFile() || stat.size < 32) return { ok: false, reason: `${name} file is empty/too small` };
  return { ok: true, path: p };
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
  const failures = [];
  const pass = (m) => console.log(`PASS  ${m}`);
  const fail = (m) => { failures.push(m); console.log(`FAIL  ${m}`); };
  const expectedMaxBoostBps = parseExpectedBigIntEnv("EXPECTED_MAX_BOOST_BPS", 10_000n);
  const expectedNativeRate = parseExpectedBigIntEnv(
    "EXPECTED_NATIVE_RATE_WEI",
    250_000_000_000_000_000n
  );

  console.log(`mainnet-readiness: chainId ${net.chainId}`);

  // 1. External audit report evidence.
  const audit = nonEmptyFileEnv("AUDIT_REPORT");
  if (audit.ok) pass(`external audit report supplied (${audit.path})`);
  else fail(`external audit: ${audit.reason}`);

  // 2. The retired zk dormancy bounty is gone from the live implementations.
  for (const [label, proxy] of [
    ["LegacyClaimRegistry", ADDRESSES.registry],
    ["RewardDistributor", ADDRESSES.distributor],
  ]) {
    try {
      const slot = await provider.getStorage(proxy, IMPLEMENTATION_SLOT);
      const impl = ethers.getAddress(ethers.dataSlice(slot, 12));
      const code = await provider.getCode(impl);
      if (!code || code === "0x") {
        fail(`${label} ${proxy}: implementation ${impl} has no code`);
        continue;
      }
      const found = exposedSelectors(code, Object.values(RETIRED_BOUNTY_SELECTORS));
      if (found.length === 0) {
        pass(`${label} implementation ${impl} has no zk dormancy bounty entry point`);
      } else {
        const names = Object.entries(RETIRED_BOUNTY_SELECTORS)
          .filter(([, sel]) => found.includes(sel))
          .map(([sig]) => sig.split("(")[0]);
        fail(`${label} implementation ${impl} still exposes the retired bounty (${names.join(", ")}); upgrade it`);
      }
    } catch (e) {
      fail(`${label} retired-bounty check failed: ${e.message}`);
    }
  }

  // 3. The BaaLS relayer key must be a fresh, separate key.
  let submitter = null;
  const submitterRaw = process.env.SUBMITTER_ADDRESS;
  if (!submitterRaw) {
    fail("SUBMITTER_ADDRESS not set; cannot verify the relayer key or attested-path roles");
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
    } else {
      submitter = submitterAddress;
      pass(`claim submitter ${submitter} is a separate relayer key`);
    }
  }

  // 4. Tokenomics governance state.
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

  // 5. Timelock delay floor.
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

  // 6. Vesting delegation must be a governance-controlled contract/multisig/timelock,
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

  // 7. Attested-path signoff evidence + on-chain roles kept closed.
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
  // Option A: nobody but the timelock may hold the attested/relay mint roles.
  // Rebuild every holder from the role logs instead of probing one address.
  {
    const oracleRole = ethers.keccak256(ethers.toUtf8Bytes("DORMANCY_ORACLE_ROLE"));
    const relayRole = ethers.keccak256(ethers.toUtf8Bytes("RELAY_MINTER_ROLE"));
    // SP1_VERIFIER_ROLE gated the removed bounty mint; nobody should still hold it.
    const sp1Role = ethers.keccak256(ethers.toUtf8Bytes("SP1_VERIFIER_ROLE"));
    const targets = [
      ["LegacyClaimRegistry", ADDRESSES.registry, "DORMANCY_ORACLE_ROLE", oracleRole],
      ["RewardDistributor", ADDRESSES.distributor, "DORMANCY_ORACLE_ROLE", oracleRole],
      ["RewardDistributor", ADDRESSES.distributor, "RELAY_MINTER_ROLE", relayRole],
      ["RewardDistributor", ADDRESSES.distributor, "SP1_VERIFIER_ROLE", sp1Role],
    ];
    for (const [label, address, roleName, roleHash] of targets) {
      const fromBlock = process.env.ROLE_SCAN_FROM_BLOCK
        ? Number(process.env.ROLE_SCAN_FROM_BLOCK)
        : deploymentBlockFor(address);
      if (fromBlock === null || !Number.isInteger(fromBlock)) {
        fail(`${label}.${roleName}: deployment block of ${address} unknown; set ROLE_SCAN_FROM_BLOCK to enumerate holders`);
        continue;
      }
      try {
        const holders = await currentRoleHolders(provider, address, roleHash, fromBlock);
        const extra = unexpectedRoleHolders(holders, [ADDRESSES.timelock]);
        if (extra.length === 0) {
          pass(`${label}.${roleName}: no holder besides the timelock (${holders.length} holder(s), logs from block ${fromBlock})`);
        } else {
          fail(`${label}.${roleName} is held by ${extra.join(", ")}; Option A keeps attested/relay minting closed and the bounty role unheld`);
        }
      } catch (e) {
        fail(`${label}.${roleName}: role-holder scan failed: ${e.message}`);
      }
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
      const receipts = {};
      for (const hash of validated.txHashes) {
        receipts[hash] = await provider.getTransactionReceipt(hash).catch(() => null);
      }
      const adopted = adoptionExecuted(receipts, [ADDRESSES.governance, ADDRESSES.timelock]);
      if (adopted.ok) pass(`attestation resolution adoption executed on chain (${adopted.executed.join(", ")})`);
      else fail(`attestation resolution adoption: ${adopted.reason}`);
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
