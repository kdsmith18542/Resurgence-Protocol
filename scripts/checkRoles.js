#!/usr/bin/env node
"use strict";

/**
 * Role check across every deployed contract.
 *
 * TODO.md Phase B requires "a role check across every deployed contract". After a
 * deployment the trust model must be: every privileged role is held by the governance
 * timelock (a contract), and the only EOAs that hold anything are the explicitly
 * approved service keys (e.g. the BaaLS EVMSubmitter for the relay/dormancy roles).
 *
 * AccessControl (non-enumerable) cannot list holders, so this script rebuilds the
 * current holder set from RoleGranted / RoleRevoked logs and then re-verifies every
 * candidate with hasRole().
 *
 * Usage (hardhat's `run` does not forward script arguments, so options are env vars):
 *   npx hardhat run scripts/checkRoles.js --network arbitrumSepolia
 *   ROLE_CHECK_STRICT=1 npx hardhat run scripts/checkRoles.js --network arbitrum
 *   ROLE_CHECK_MANIFEST=deployments/x.json npx hardhat run scripts/checkRoles.js --network arbitrum
 *   ROLE_CHECK_ADDRESSES=0xabc,0xdef npx hardhat run scripts/checkRoles.js --network arbitrumSepolia
 *
 * The `--addresses/--manifest/--chain/--allow/--from-block/--strict` flags below are also
 * accepted when process.argv carries them (for direct invocation in tests or CI wrappers).
 *
 * Options (environment):
 *   ROLE_CHECK_ADDRESSES   Comma-separated contract addresses (instead of a manifest).
 *   ROLE_CHECK_MANIFEST    Path to a deployment manifest JSON.
 *   ROLE_CHECK_CHAIN       chain_key inside the manifest (default: derived from chainId).
 *   ROLE_CHECK_ALLOW       Comma-separated `ROLE=0xaddr` pairs that may be held by an EOA.
 *   ROLE_CHECK_STRICT=1    Exit non-zero when an unexpected EOA holds a role.
 *   ROLE_CHECK_FROM_BLOCK  Override the start block for the event scan.
 *   ROLE_CHECK_HOLDERS     Comma-separated addresses probed directly against every role,
 *                          even if they were granted before the scanned window.
 *   ROLE_CHECK_SKIP_LOGS=1 Skip the event scan and only probe ROLE_CHECK_HOLDERS. Use this on
 *                          slow RPCs or chains whose deployment is far outside the scan window.
 *
 * Notes: the event scan is capped at the most recent 5,000,000 blocks (public RPCs limit the
 * block span of getLogs), so pass ROLE_CHECK_HOLDERS with the deployer and every known service
 * key to catch older grants.
 *
 * Exit codes: 0 = clean (or non-strict findings), 1 = strict violations, 2 = usage/RPC error.
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

const ROLE_CANDIDATES = [
  "DEFAULT_ADMIN_ROLE",
  "TIMELOCK_ROLE",
  "EMERGENCY_PAUSER",
  "MINTER_ROLE",
  "PAUSER_ROLE",
  "RATE_SETTER_ROLE",
  "ORACLE_MANAGER_ROLE",
  "DORMANCY_ORACLE_ROLE",
  "RELAY_MINTER_ROLE",
  "SP1_VERIFIER_ROLE",
  "GUARDIAN_ROLE",
  "RISK_MANAGER_ROLE",
  "UPGRADER_ROLE",
  "PROPOSER_ROLE",
  "EXECUTOR_ROLE",
  "CANCELLER_ROLE",
];

// The role constants are public getters on every AccessControl contract, so they must be in
// the ABI — without them the probe below throws and every contract looks role-less.
const ROLE_ABI = [
  "function hasRole(bytes32 role, address account) view returns (bool)",
  ...ROLE_CANDIDATES.map((name) => `function ${name}() view returns (bytes32)`),
  "event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)",
];

const LOG_CHUNK = 250_000;
/** How far back to scan for RoleGranted/RoleRevoked when a deployment block is known. */
const MAX_SCAN_BLOCKS = 5_000_000;
/** ROLE_CHECK_SKIP_LOGS=1 → probe ROLE_CHECK_HOLDERS only (fast; for slow RPCs). */
const SKIP_LOGS = process.env.ROLE_CHECK_SKIP_LOGS === "1";

function fail(message) {
  console.error(`\n[checkRoles] ${message}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const args = {
    strict: process.env.ROLE_CHECK_STRICT === "1",
    addresses: process.env.ROLE_CHECK_ADDRESSES || undefined,
    manifest: process.env.ROLE_CHECK_MANIFEST || undefined,
    chain: process.env.ROLE_CHECK_CHAIN || undefined,
    allow: process.env.ROLE_CHECK_ALLOW || undefined,
    fromBlock: process.env.ROLE_CHECK_FROM_BLOCK || undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--strict") args.strict = true;
    else if (a === "--addresses") args.addresses = argv[++i];
    else if (a === "--manifest") args.manifest = argv[++i];
    else if (a === "--chain") args.chain = argv[++i];
    else if (a === "--allow") args.allow = argv[++i];
    else if (a === "--from-block") args.fromBlock = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log("See the header of scripts/checkRoles.js for usage.");
      process.exit(0);
    } else fail(`Unknown argument: ${a}`);
  }
  return args;
}

function latestManifest() {
  const dir = path.join(__dirname, "..", "deployments");
  if (!fs.existsSync(dir)) return null;
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^resurgence-deployment-manifest-.*\.json$/.test(f))
    .sort();
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}

function chainKeysFor(chainId) {
  const map = {
    1: ["ethereum", "mainnet"],
    10: ["optimism"],
    56: ["bsc"],
    137: ["polygon"],
    8453: ["base"],
    42161: ["arbitrum"],
    43114: ["avalanche"],
    421614: ["arbitrum_sepolia"],
    80002: ["amoy"],
    84532: ["base_sepolia"],
    11155420: ["optimism_sepolia"],
    97: ["bsc_testnet"],
    11155111: ["sepolia"],
  };
  return map[Number(chainId)] || [];
}

function loadTargets(args, chainId) {
  if (args.addresses) {
    return args.addresses
      .split(",")
      .map((s) => hre.ethers.getAddress(s.trim()))
      .filter(Boolean)
      .map((address) => ({ name: address, address, deploymentBlock: undefined }));
  }

  const manifestPath = args.manifest || process.env.ROLE_CHECK_MANIFEST || latestManifest();
  if (!manifestPath) fail("No addresses given and no deployment manifest found. Pass --addresses or --manifest.");

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const keys = args.chain ? [args.chain] : chainKeysFor(chainId);
  const chain =
    (manifest.chains || []).find((c) => keys.includes(c.chain_key)) ||
    (manifest.chains || [])[0];

  if (!chain) fail(`Manifest ${manifestPath} has no chains[] entries.`);
  if (chain.observed_chain_id && Number(chain.observed_chain_id) !== Number(chainId)) {
    fail(
      `Manifest chain "${chain.chain_key}" is chain ${chain.observed_chain_id} but the connected ` +
      `network is ${chainId}. Use --network or --chain.`
    );
  }

  console.log(`[checkRoles] manifest: ${path.relative(process.cwd(), manifestPath)} (${chain.chain_key})`);
  return (chain.contracts || []).map((c) => ({
    name: c.name,
    address: hre.ethers.getAddress(c.address),
    deploymentBlock: c.deployment_block,
  }));
}

async function discoverRoles(provider, address) {
  const probe = new hre.ethers.Contract(address, ROLE_ABI, provider);
  const found = [];
  for (const name of ROLE_CANDIDATES) {
    try {
      const value = await probe[name]();
      if (typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value)) {
        found.push({ name, hash: value });
      }
    } catch {
      // The contract does not expose this role constant; skip it.
    }
  }
  return found;
}

async function scanRoleEvents(provider, address, fromBlock) {
  const contract = new hre.ethers.Contract(address, ROLE_ABI, provider);
  const latest = await provider.getBlockNumber();

  // Scan a bounded window: a chain like Arbitrum Sepolia is tens of millions of blocks past
  // the deployment, which would be thousands of getLogs calls. Anything granted before the
  // window is still caught by the explicit ROLE_CHECK_HOLDERS probe.
  const earliest = fromBlock === undefined || fromBlock === null || Number.isNaN(Number(fromBlock))
    ? 0
    : Number(fromBlock);
  let start = Math.max(earliest, latest - MAX_SCAN_BLOCKS);

  const granted = new Map(); // roleHash -> Set(lowercased addresses)
  const revoked = new Map();
  const add = (map, role, account) => {
    const key = role.toLowerCase();
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(account.toLowerCase());
  };

  // Public RPCs cap the block span of a single eth_getLogs call, so start wide and back off.
  const MIN_CHUNK = 5_000;
  let step = LOG_CHUNK;
  let from = start;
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
        continue; // retry the same range with a smaller span
      }
      fail(`getLogs failed for ${address} blocks ${from}-${to}: ${err.message}`);
    }
  }

  return { granted, revoked, start, latest };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const provider = hre.ethers.provider;
  const network = await provider.getNetwork();
  const chainId = Number(network.chainId);
  const latest = await provider.getBlockNumber();

  console.log(`[checkRoles] network: ${hre.network.name} (chainId ${chainId}), head ${latest}`);

  const targets = loadTargets(args, chainId);
  if (!targets.length) fail("Nothing to check.");

  const allow = new Map(); // `${ROLE}=${addr}` -> true
  for (const pair of (args.allow || process.env.ROLE_CHECK_ALLOW || "").split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const [role, addr] = trimmed.split("=");
    if (!role || !addr) fail(`Bad --allow entry "${trimmed}" (expected ROLE=0xaddr).`);
    allow.set(`${role.toUpperCase()}=${hre.ethers.getAddress(addr.trim()).toLowerCase()}`, true);
  }

  // Addresses probed directly on every discovered role, regardless of the event window.
  // Grants made before the scanned range would otherwise be invisible.
  const extraHolders = (process.env.ROLE_CHECK_HOLDERS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => hre.ethers.getAddress(s).toLowerCase());

  const findings = [];
  let checkedRoles = 0;
  let scannedContracts = 0;

  for (const target of targets) {
    const code = await provider.getCode(target.address);
    if (code === "0x") {
      findings.push({
        contract: target.name,
        address: target.address,
        role: "-",
        holder: target.address,
        kind: "not-a-contract",
      });
      continue;
    }
    scannedContracts += 1;

    const roles = await discoverRoles(provider, target.address);
    if (!roles.length) {
      console.log(`  ${target.name} (${target.address}): no AccessControl roles exposed`);
      continue;
    }

    const fromBlock = args.fromBlock != null ? Number(args.fromBlock) : target.deploymentBlock;
    const { granted, revoked, start } = SKIP_LOGS
      ? { granted: new Map(), revoked: new Map(), start: "skipped" }
      : await scanRoleEvents(provider, target.address, fromBlock);

    const roleNamesByHash = new Map(roles.map((r) => [r.hash.toLowerCase(), r.name]));
    const roleHashes = new Set([
      ...roles.map((r) => r.hash.toLowerCase()),
      ...granted.keys(),
      ...revoked.keys(),
    ]);

    console.log(`\n${target.name}  ${target.address}  (scanned from block ${start})`);

    const access = new hre.ethers.Contract(target.address, ROLE_ABI, provider);

    for (const roleHash of roleHashes) {
      const roleName = roleNamesByHash.get(roleHash) || `custom(${roleHash.slice(0, 10)}…)`;
      const candidates = new Set([
        ...(granted.get(roleHash) || []),
        ...(revoked.get(roleHash) || []),
        ...extraHolders,
      ]);
      if (candidates.size === 0) continue;

      const holders = [];
      for (const candidate of candidates) {
        const stillHas = await access.hasRole(roleHash, candidate);
        if (!stillHas) continue;
        const holderCode = await provider.getCode(candidate);
        holders.push({ address: candidate, isContract: holderCode !== "0x" });
      }
      if (holders.length === 0) continue;

      checkedRoles += 1;
      console.log(`  ${roleName}:`);
      for (const holder of holders) {
        const kind = holder.isContract ? "contract" : "EOA";
        console.log(`    - ${kind === "EOA" ? "EOA " : "addr"} ${holder.address} (${kind})`);

        if (kind === "EOA") {
          const roleKey = roleName.toUpperCase();
          const holderKey = holder.address.toLowerCase();
          const allowed =
            allow.has(`${roleKey}=${holderKey}`) ||
            allow.has(`*=${holderKey}`) ||
            allow.has(`${roleKey}=*`) ||
            allow.has("*=*");
          if (!allowed) {
            findings.push({
              contract: target.name,
              address: target.address,
              role: roleName,
              holder: holder.address,
              kind: "eoa-holder",
            });
          }
        }
      }
    }
  }

  console.log("\n" + "=".repeat(78));
  console.log(`Scanned ${scannedContracts} contract(s), ${checkedRoles} live role assignment(s).`);

  if (findings.length === 0) {
    console.log("No unexpected EOA role holders found. ✅");
    return;
  }

  console.log(`\n${findings.length} finding(s):`);
  for (const f of findings) {
    if (f.kind === "not-a-contract") {
      console.log(`  ! ${f.contract} (${f.address}) has no code — stale address in the manifest?`);
    } else {
      console.log(`  ! ${f.contract} ${f.role} is held by EOA ${f.holder}`);
    }
  }
  console.log(
    "\nEach EOA above must be either replaced by the timelock or explicitly approved with " +
    "ROLE_CHECK_ALLOW=\"ROLE=0xaddr\" (e.g. the BaaLS EVMSubmitter for DORMANCY_ORACLE_ROLE)."
  );

  if (args.strict) {
    console.error("\n[checkRoles] strict mode: failing due to the findings above.");
    process.exit(1);
  }
}

main().catch((err) => fail(err.stack || err.message));
