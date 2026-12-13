/**
 * finishNewTestnet.js — finish and harden a partially deployed hub.
 *
 * The core deployer leaves a window where its nonce can race a public RPC; this script
 * is idempotent and completes the steps that matter for a fresh testnet:
 *   - optionally deploy a fast-cycle ResurgenceGovernance (testnet is not upgradeable)
 *   - make that governance proposer/executor/canceller on the timelock
 *   - hand token pauser/admin/timelock roles to the timelock
 *   - grant the manager TIMELOCK_ROLE on the distributor
 *   - renounce every deployer role and verify the result
 *
 * Usage:
 *   TOKEN_ADDRESS=... TIMELOCK_ADDRESS=... DISTRIBUTOR_ADDRESS=... MANAGER_ADDRESS=... \
 *   POOL_ADDRESS=... DEPLOY_GOVERNANCE=true VOTING_DELAY=2 VOTING_PERIOD=50 \
 *   npx hardhat run scripts/finishNewTestnet.js --network arbitrumSepolia
 */

const hre = require("hardhat");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[finish] ${m}`);

function addr(name) {
  const value = process.env[name];
  if (!value || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`${name} is required`);
  return hre.ethers.getAddress(value);
}

async function send(label, fn) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const tx = await fn();
      const receipt = await tx.wait();
      log(`${label}: ${receipt.hash}`);
      await sleep(1500);
      return receipt;
    } catch (err) {
      const msg = err?.message || "";
      if (attempt < 4 && /nonce too low|already known|replacement transaction/i.test(msg)) {
        log(`${label}: ${msg.split("\n")[0]} — retrying (${attempt}/4)`);
        await sleep(4000);
        continue;
      }
      throw err;
    }
  }
}

async function ensureRole(contract, role, account, wanted) {
  const has = await contract.hasRole(role, account);
  if (has === wanted) return;
  const fn = wanted ? "grantRole" : "revokeRole";
  await send(`${fn} ${role.slice(0, 10)} ${account}`, () => contract[fn](role, account));
}

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const tokenAddr = addr("TOKEN_ADDRESS");
  const timelockAddr = addr("TIMELOCK_ADDRESS");
  const distributorAddr = addr("DISTRIBUTOR_ADDRESS");
  const managerAddr = addr("MANAGER_ADDRESS");
  const poolAddr = addr("POOL_ADDRESS");
  const oldGovernance = process.env.OLD_GOVERNANCE_ADDRESS
    ? hre.ethers.getAddress(process.env.OLD_GOVERNANCE_ADDRESS)
    : null;

  log(`deployer ${deployer.address}`);
  log(`token ${tokenAddr}`);
  log(`timelock ${timelockAddr}`);

  const token = await hre.ethers.getContractAt("ResurgeToken", tokenAddr, deployer);
  const timelock = await hre.ethers.getContractAt("ResurgenceTimelockController", timelockAddr, deployer);
  const distributor = await hre.ethers.getContractAt("RewardDistributor", distributorAddr, deployer);
  const manager = await hre.ethers.getContractAt("StakingPoolManager", managerAddr, deployer);
  const pool = await hre.ethers.getContractAt("ResurgeStakingPool", poolAddr, deployer);

  let governanceAddress = process.env.GOVERNANCE_ADDRESS
    ? hre.ethers.getAddress(process.env.GOVERNANCE_ADDRESS)
    : null;

  if ((process.env.DEPLOY_GOVERNANCE || "false").toLowerCase() === "true") {
    const votingDelay = Number(process.env.VOTING_DELAY || 2);
    const votingPeriod = Number(process.env.VOTING_PERIOD || 50);
    log(`deploying fast testnet governance (delay=${votingDelay}, period=${votingPeriod})...`);
    const Governance = await hre.ethers.getContractFactory("ResurgenceGovernance");
    const governance = await Governance.deploy(
      tokenAddr,
      timelockAddr,
      poolAddr,
      votingDelay,
      votingPeriod,
      4,
      hre.ethers.parseEther("1000")
    );
    await governance.waitForDeployment();
    governanceAddress = await governance.getAddress();
    log(`governance ${governanceAddress}`);
  }

  if (!governanceAddress) throw new Error("GOVERNANCE_ADDRESS or DEPLOY_GOVERNANCE=true is required");

  const PROPOSER_ROLE = await timelock.PROPOSER_ROLE();
  const EXECUTOR_ROLE = await timelock.EXECUTOR_ROLE();
  const CANCELLER_ROLE = await timelock.CANCELLER_ROLE();
  const DEFAULT_ADMIN_ROLE = await timelock.DEFAULT_ADMIN_ROLE();

  // Governance must be able to schedule, execute and cancel.
  await ensureRole(timelock, PROPOSER_ROLE, governanceAddress, true);
  await ensureRole(timelock, EXECUTOR_ROLE, governanceAddress, true);
  await ensureRole(timelock, CANCELLER_ROLE, governanceAddress, true);
  await ensureRole(timelock, CANCELLER_ROLE, deployer.address, false);
  if (oldGovernance && oldGovernance.toLowerCase() !== governanceAddress.toLowerCase()) {
    await ensureRole(timelock, PROPOSER_ROLE, oldGovernance, false);
    await ensureRole(timelock, EXECUTOR_ROLE, oldGovernance, false);
    await ensureRole(timelock, CANCELLER_ROLE, oldGovernance, false);
  }

  // Token: the timelock must be able to pause and administer; the deployer must not.
  const tokenTimelock = await token.TIMELOCK_ROLE();
  const tokenPauser = await token.PAUSER_ROLE();
  const tokenMinter = await token.MINTER_ROLE();
  await ensureRole(token, DEFAULT_ADMIN_ROLE, timelockAddr, true);
  await ensureRole(token, tokenPauser, timelockAddr, true);
  await ensureRole(token, tokenTimelock, timelockAddr, true);
  await ensureRole(token, tokenMinter, deployer.address, false);
  await ensureRole(token, tokenPauser, deployer.address, false);
  await ensureRole(token, tokenTimelock, deployer.address, false);
  if (await token.hasRole(DEFAULT_ADMIN_ROLE, deployer.address)) {
    await send("renounce token admin", () => token.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address));
  }

  // Distributor: manager needs TIMELOCK_ROLE to authorize pools; deployer leaves.
  const distTimelock = await distributor.TIMELOCK_ROLE();
  await ensureRole(distributor, distTimelock, managerAddr, true);
  await ensureRole(distributor, distTimelock, deployer.address, false);
  if (await distributor.hasRole(DEFAULT_ADMIN_ROLE, deployer.address)) {
    await send("renounce distributor admin", () => distributor.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address));
  }

  // Manager and pool: deployer leaves every role.
  for (const [label, contract] of [["manager", manager], ["pool", pool]]) {
    const t = await contract.TIMELOCK_ROLE();
    await ensureRole(contract, t, deployer.address, false);
    if (await contract.hasRole(DEFAULT_ADMIN_ROLE, deployer.address)) {
      await send(`renounce ${label} admin`, () => contract.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address));
    }
  }

  // Timelock is self-administered; the deployer has no remaining role.
  if (await timelock.hasRole(DEFAULT_ADMIN_ROLE, deployer.address)) {
    await send("renounce timelock admin", () => timelock.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address));
  }

  console.log("\n=== Final state ===");
  for (const [label, contract] of [["token", token], ["distributor", distributor], ["manager", manager], ["pool", pool]]) {
    const roles = ["DEFAULT_ADMIN_ROLE", "TIMELOCK_ROLE", "EMERGENCY_PAUSER", "RATE_SETTER_ROLE"].filter(
      (r) => typeof contract[r] === "function"
    );
    for (const roleName of roles) {
      let role;
      try { role = await contract[roleName](); } catch { continue; }
      const holders = [];
      for (const [name, account] of Object.entries({ deployer: deployer.address, timelock: timelockAddr, governance: governanceAddress })) {
        if (await contract.hasRole(role, account)) holders.push(name);
      }
      if (holders.length) console.log(`${label}.${roleName}: ${holders.join(", ")}`);
    }
  }
  for (const roleName of ["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"]) {
    const role = await timelock[roleName]();
    const holders = [];
    for (const [name, account] of Object.entries({ deployer: deployer.address, timelock: timelockAddr, governance: governanceAddress })) {
      if (await timelock.hasRole(role, account)) holders.push(name);
    }
    console.log(`timelock.${roleName}: ${holders.join(", ") || "(none)"}`);
  }
  console.log(`governance: ${governanceAddress}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
