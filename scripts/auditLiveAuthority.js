#!/usr/bin/env node
"use strict";

/**
 * auditLiveAuthority.js — read-only check of the live hub trust model.
 *
 * Why: scripts/checkRoles.js rebuilds *who holds what* from events, but it treats any
 * contract holder as acceptable. That is how the hub sat with its token, pool manager and
 * RESURGE pool administered by an orphaned 60-second timelock while the current governance
 * looked healthy. This script asserts the intended holder for each privileged role instead.
 *
 * It never sends a transaction. Exit code 0 = all hard checks pass; 1 = at least one failed.
 *
 * Usage:
 *   RPC_URL=https://arbitrum-sepolia-rpc.publicnode.com node scripts/auditLiveAuthority.js
 *   CHAIN=arbitrum_sepolia RPC_URL=... node scripts/auditLiveAuthority.js
 *
 * Addresses come from the newest deployments/resurgence-deployment-manifest-*.json.
 * SP1DormancyVerifier is read from RewardDistributor.sp1DormancyVerifier().
 */

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_CHAIN = "arbitrum_sepolia";
const DEPLOYER_EOA = process.env.DEPLOYER_EOA || "0x42060A5Fc138ee019BC3F777B51c6490A1b881f0";
const BOOTSTRAP_SIGNER = process.env.BOOTSTRAP_SIGNER || "0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911";
const VESTING_WALLET = process.env.VESTING_WALLET || "0xC72576ba6f4B3032B9D5ed613026dDBd4781f291";
const LEGACY_TIMELOCK = process.env.LEGACY_TIMELOCK || "0x65ddC4419c34cCe678a9A6D44E05666af2B1D869";

const ACCESS_ABI = [
  "function DEFAULT_ADMIN_ROLE() view returns (bytes32)",
  "function TIMELOCK_ROLE() view returns (bytes32)",
  "function EMERGENCY_PAUSER() view returns (bytes32)",
  "function RATE_SETTER_ROLE() view returns (bytes32)",
  "function PAUSER_ROLE() view returns (bytes32)",
  "function MINTER_ROLE() view returns (bytes32)",
  "function PROPOSER_ROLE() view returns (bytes32)",
  "function EXECUTOR_ROLE() view returns (bytes32)",
  "function CANCELLER_ROLE() view returns (bytes32)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function getMinDelay() view returns (uint256)",
  "function owner() view returns (address)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function getVotes(address) view returns (uint256)",
  "function totalResurgeMinted() view returns (uint256)",
  "function sp1DormancyVerifier() view returns (address)",
];

function latestManifest() {
  const dir = path.join(ROOT, "deployments");
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^resurgence-deployment-manifest-.*\.json$/.test(f))
    .sort();
  if (!files.length) throw new Error("no deployment manifest found");
  return { file: files[files.length - 1], data: JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8")) };
}

function chainContracts(manifest, chainKey) {
  const chain = manifest.chains.find((c) => c.chain_key === chainKey);
  if (!chain) throw new Error(`manifest has no chain_key ${chainKey}`);
  const out = {};
  for (const c of chain.contracts) out[c.name] = c.address;
  return out;
}

function crossChainHubManifest(chainId) {
  const file = path.join(ROOT, "deployments", "crosschain-hub-421614.json");
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    if (data.chain_id !== undefined && Number(data.chain_id) !== Number(chainId)) return null;
    return data;
  } catch {
    return null;
  }
}

async function main() {
  const rpc = process.env.RPC_URL;
  if (!rpc) {
    console.error("audit-live-authority: set RPC_URL");
    process.exit(2);
  }
  const provider = new ethers.JsonRpcProvider(rpc);
  const net = await provider.getNetwork();
  const chainKey = process.env.CHAIN || (net.chainId === 421614n ? DEFAULT_CHAIN : DEFAULT_CHAIN);
  const { file, data } = latestManifest();
  const byName = chainContracts(data, chainKey);

  const timelock = byName.TimelockController;
  const governance = byName.ResurgenceGovernance;
  if (!timelock || !governance) throw new Error(`manifest ${file} lacks TimelockController/ResurgenceGovernance`);

  console.log(`audit-live-authority: chainId ${net.chainId}, manifest ${file}`);
  console.log(`  current timelock ${timelock}`);
  console.log(`  current governance ${governance}`);
  console.log(`  legacy timelock ${LEGACY_TIMELOCK}`);
  console.log(`  retired deployer EOA ${DEPLOYER_EOA}`);
  console.log(`  bootstrap signer ${BOOTSTRAP_SIGNER}`);
  console.log("");

  const failures = [];
  const warnings = [];
  const fail = (msg) => { failures.push(msg); console.log(`FAIL  ${msg}`); };
  const warn = (msg) => { warnings.push(msg); console.log(`WARN  ${msg}`); };
  const pass = (msg) => console.log(`ok    ${msg}`);

  async function roleHash(contract, name) {
    try { return await contract[name](); } catch { return null; }
  }
  async function holds(contract, role, account) {
    try { return await contract.hasRole(role, account); } catch { return false; }
  }
  async function checkExpected(label, address, roleNames, expected) {
    const c = new ethers.Contract(address, ACCESS_ABI, provider);
    for (const roleName of roleNames) {
      const role = await roleHash(c, roleName);
      if (!role) { warn(`${label}: no ${roleName} getter`); continue; }
      const expectedHolds = await holds(c, role, expected);
      const legacyHolds = await holds(c, role, LEGACY_TIMELOCK);
      const deployerHolds = await holds(c, role, DEPLOYER_EOA);
      if (expectedHolds && !legacyHolds && !deployerHolds) pass(`${label}.${roleName} → expected holder`);
      else fail(`${label}.${roleName}: expected ${expected} (has=${expectedHolds}), legacy=${legacyHolds}, deployer=${deployerHolds}`);
    }
  }

  // Core proxies: the active timelock must be the only administrator.
  await checkExpected("ResurgeToken", byName.ResurgeToken, ["DEFAULT_ADMIN_ROLE", "TIMELOCK_ROLE"], timelock);
  await checkExpected("StakingPoolManager", byName.StakingPoolManager, ["DEFAULT_ADMIN_ROLE", "TIMELOCK_ROLE", "EMERGENCY_PAUSER", "RATE_SETTER_ROLE"], timelock);
  await checkExpected("ResurgeStakingPool", byName.ResurgeStakingPool, ["DEFAULT_ADMIN_ROLE", "TIMELOCK_ROLE", "EMERGENCY_PAUSER", "RATE_SETTER_ROLE"], timelock);
  await checkExpected("RewardDistributor", byName.RewardDistributor, ["DEFAULT_ADMIN_ROLE", "TIMELOCK_ROLE"], timelock);

  // Receiver v2/fresh hub receiver: no EOA may retain a role after deployment. A
  // hub-only testnet without a receiver warns instead of crashing; the fresh hub's
  // separately recorded CCIP receiver (deployments/crosschain-hub-421614.json) is
  // checked when present.
  const crossHub = crossChainHubManifest(net.chainId);
  const receiverAddress = byName.CrossChainReceiverV2 || (crossHub && crossHub.cross_chain_receiver);
  if (receiverAddress) {
    const receiver = new ethers.Contract(receiverAddress, ACCESS_ABI, provider);
    for (const roleName of ["DEFAULT_ADMIN_ROLE", "TIMELOCK_ROLE", "EMERGENCY_PAUSER"]) {
      const role = await roleHash(receiver, roleName);
      if (!role) continue;
      if (await holds(receiver, role, DEPLOYER_EOA)) fail(`CrossChainReceiverV2.${roleName} still held by deployer EOA`);
      else if (await holds(receiver, role, BOOTSTRAP_SIGNER)) fail(`CrossChainReceiverV2.${roleName} still held by bootstrap signer EOA`);
      else if (await holds(receiver, role, timelock)) pass(`CrossChainReceiverV2.${roleName} → expected holder`);
      else warn(`CrossChainReceiverV2.${roleName}: expected timelock does not hold it`);
    }
  } else {
    warn("manifest has no CrossChainReceiverV2 — hub-only testnet, bridge path not deployed");
  }

  // Timelock cancellers should not be a single EOA.
  for (const [label, address] of [["current timelock", timelock], ["legacy timelock", LEGACY_TIMELOCK]]) {
    const c = new ethers.Contract(address, ACCESS_ABI, provider);
    const role = await roleHash(c, "CANCELLER_ROLE");
    if (!role) { warn(`${label}: no CANCELLER_ROLE getter`); continue; }
    if (await holds(c, role, DEPLOYER_EOA)) warn(`${label}.CANCELLER_ROLE held by deployer EOA (can cancel proposals)`);
    const user = process.env.USER_EOA || "0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E";
    if (await holds(c, role, user)) warn(`${label}.CANCELLER_ROLE held by EOA ${user}`);
  }

  // SP1 verifier ownership: the owner can swap the verifier or program ID.
  const rd = new ethers.Contract(byName.RewardDistributor, ACCESS_ABI, provider);
  let verifierAddress;
  try { verifierAddress = await rd.sp1DormancyVerifier(); } catch { /* older deployment */ }
  if (verifierAddress && verifierAddress !== ethers.ZeroAddress) {
    const v = new ethers.Contract(verifierAddress, ACCESS_ABI, provider);
    const owner = await v.owner().catch(() => null);
    if (!owner) warn(`SP1DormancyVerifier ${verifierAddress}: no owner() getter`);
    else if (owner.toLowerCase() === timelock.toLowerCase()) pass(`SP1DormancyVerifier.owner → timelock`);
    else fail(`SP1DormancyVerifier.owner is ${owner}, not the timelock`);
  } else {
    warn("RewardDistributor.sp1DormancyVerifier is unset or unreadable");
  }

  // Premint disclosure: the retired deployer must be empty; the bootstrap premint now sits in
  // the timelock-owned vesting wallet, with the signer holding only delegated votes.
  const token = new ethers.Contract(byName.ResurgeToken, ACCESS_ABI, provider);
  const retiredBalance = await token.balanceOf(DEPLOYER_EOA).catch(() => null);
  const retiredVotes = await token.getVotes(DEPLOYER_EOA).catch(() => null);
  if (retiredBalance != null && retiredVotes != null) {
    if (retiredBalance > 0n || retiredVotes > 0n) {
      fail(`retired deployer still holds ${ethers.formatEther(retiredBalance)} RESURGE / ${ethers.formatEther(retiredVotes)} votes`);
    } else {
      pass("retired deployer holds 0 RESURGE and 0 votes");
    }
  }

  const vestingBalance = await token.balanceOf(VESTING_WALLET).catch(() => null);
  const vestingOwner = await new ethers.Contract(
    VESTING_WALLET, ["function owner() view returns (address)"], provider
  ).owner().catch(() => null);
  if (vestingBalance != null && vestingOwner != null && vestingBalance > 0n) {
    if (vestingOwner.toLowerCase() !== timelock.toLowerCase()) {
      fail(`vesting wallet ${VESTING_WALLET} is owned by ${vestingOwner}, not the timelock`);
    } else {
      pass(`premint ${ethers.formatEther(vestingBalance)} RESURGE in timelock-owned vesting ${VESTING_WALLET}`);
    }
  } else {
    warn("no funded premint vesting wallet found");
  }

  const signerBalance = await token.balanceOf(BOOTSTRAP_SIGNER).catch(() => null);
  const minted = await rd.totalResurgeMinted().catch(() => null);
  if (signerBalance != null && minted != null) {
    const premintBalance = signerBalance + (vestingBalance || 0n);
    const unmintedGap = premintBalance - minted;
    if (unmintedGap > 0n) {
      warn(`premint accounts hold ${ethers.formatEther(premintBalance)} RESURGE; reward distributor reports only ${ethers.formatEther(minted)} minted (gap ${ethers.formatEther(unmintedGap)})`);
    } else {
      pass("premint + vesting balances are covered by distributor minting");
    }
  }

  console.log("");
  console.log(`${failures.length} failure(s), ${warnings.length} warning(s)`);
  if (failures.length) {
    console.log("The live hub does not match the documented trust model. See docs/role-check.md.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`audit-live-authority: ${err.message}`);
  process.exit(2);
});
