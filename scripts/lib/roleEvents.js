"use strict";

// Rebuilds AccessControl role holders from RoleGranted/RoleRevoked logs.
// Used by scripts/checkMainnetReadiness.js, which needs every holder: it scans
// from the deployment block (scripts/checkRoles.js keeps its own bounded scan
// plus explicit holder probes for slow RPCs).

const { ethers } = require("ethers");

const ROLE_EVENTS_ABI = [
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)",
];
const LOG_CHUNK = 250_000;
const MIN_CHUNK = 5_000;

/**
 * Granted/revoked accounts per role hash, from `fromBlock` to the latest block.
 * Public RPCs cap the getLogs span, so the chunk shrinks on errors; a range
 * that still fails at the minimum chunk throws.
 */
async function scanRoleEvents(provider, address, fromBlock) {
  const contract = new ethers.Contract(address, ROLE_EVENTS_ABI, provider);
  const latest = await provider.getBlockNumber();
  const granted = new Map(); // roleHash -> Set(lowercased addresses)
  const revoked = new Map();
  const add = (map, role, account) => {
    const key = role.toLowerCase();
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(account.toLowerCase());
  };
  let step = LOG_CHUNK;
  let from = Number(fromBlock);
  if (!Number.isInteger(from) || from < 0) throw new Error(`invalid fromBlock ${fromBlock}`);
  while (from <= latest) {
    const to = Math.min(latest, from + step - 1);
    try {
      const [g, r] = await Promise.all([
        contract.queryFilter(contract.filters.RoleGranted(), from, to),
        contract.queryFilter(contract.filters.RoleRevoked(), from, to),
      ]);
      for (const ev of g) add(granted, ev.args.role, ev.args.account);
      for (const ev of r) add(revoked, ev.args.role, ev.args.account);
      from = to + 1;
    } catch (err) {
      if (step > MIN_CHUNK) {
        step = Math.max(MIN_CHUNK, Math.floor(step / 4));
        continue;
      }
      throw new Error(`getLogs failed for ${address} blocks ${from}-${to}: ${err.message}`);
    }
  }
  return { granted, revoked, start: Number(fromBlock), latest };
}

/**
 * Every account that holds `roleHash` on `address` now: each account a
 * RoleGranted/RoleRevoked log names since `fromBlock`, confirmed with
 * hasRole. Complete as long as `fromBlock` is at or before the deployment.
 */
async function currentRoleHolders(provider, address, roleHash, fromBlock) {
  const { granted, revoked } = await scanRoleEvents(provider, address, fromBlock);
  const key = roleHash.toLowerCase();
  const candidates = new Set([...(granted.get(key) || []), ...(revoked.get(key) || [])]);
  const contract = new ethers.Contract(address, ROLE_EVENTS_ABI, provider);
  const holders = [];
  for (const candidate of [...candidates].sort()) {
    if (await contract.hasRole(roleHash, candidate)) holders.push(ethers.getAddress(candidate));
  }
  return holders;
}

module.exports = { ROLE_EVENTS_ABI, scanRoleEvents, currentRoleHolders };
