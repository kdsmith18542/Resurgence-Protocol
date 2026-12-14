// LEGACY v4 script: addresses/flow are from the retired v4 hub.
// Do not run against the fresh 2026-12-13 hub without reviewing docs/testnet.md.
/**
 * revokeDeployerRoles.js
 *
 * Executes the role cleanup recommended by docs/role-check.md, through the CURRENT governance:
 *
 *   1. CrossChainReceiver (active): revoke TIMELOCK_ROLE, DEFAULT_ADMIN_ROLE and (optionally)
 *      EMERGENCY_PAUSER from the deployer EOA. The constructor grants those roles to both the
 *      timelock and msg.sender, and the renounce step was missed for this deployment.
 *   2. RewardDistributor: revoke DORMANCY_ORACLE_ROLE from the BaaLS EVMSubmitter. The only
 *      consumer, submitDormancyProof(), always reverts, so the grant is dead weight.
 *
 * Both contracts keep TIMELOCK_ROLE/DEFAULT_ADMIN_ROLE on the hub timelock, which is who executes
 * this batch, so the proposal can run through the current governance (no legacy detour needed).
 *
 * DRY RUN by default: reads live state, prints the batch, exits.
 *
 * Usage:
 *   npx hardhat run scripts/revokeDeployerRoles.js --network arbitrumSepolia
 *   DRY_RUN=false npx hardhat run scripts/revokeDeployerRoles.js --network arbitrumSepolia
 *
 * Env:
 *   DRY_RUN                    default "true"
 *   PROPOSAL_ID                resume an existing proposal
 *   STOP_AFTER_QUEUE           default "false"
 *   POLL_INTERVAL_MS           default 15000
 *   EMERGENCY_PAUSER_MULTISIG  optional: grant EMERGENCY_PAUSER here before revoking the EOA's
 *   KEEP_DEPLOYER_PAUSER       "true" to leave the deployer's pause role in place
 *   KEEP_DORMANCY_ORACLE       "true" to leave the dead dormancy grant alone
 *   RECEIVER_ADDRESS / DISTRIBUTOR_ADDRESS / DEPLOYER_EOA / DORMANCY_ORACLE_EOA override defaults
 */

const hre = require("hardhat");
const { buildDeployerRoleRevocationPlan, formatPlan, DEFAULT_ADMIN_ROLE } = require("./lib/roleRevocationPlan");

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0xfb6dD507a5a8e49b49C15CB851A488DB957c269B";
const TIMELOCK = process.env.TIMELOCK_ADDRESS || "0xf412aD48e83a2537f017b0CbeA5A990CCEA9cE87";
const RECEIVER = process.env.RECEIVER_ADDRESS || "0x5B807951Ea4B0443b98867E49A2D5d188f1B1A5F";
const DISTRIBUTOR = process.env.DISTRIBUTOR_ADDRESS || "0xCDfd46512dA68e2eD555D1d0Ac09aB1Acf38f2Ed";
const DEPLOYER_EOA = process.env.DEPLOYER_EOA || "0x42060A5Fc138ee019BC3F777B51c6490A1b881f0";
const DORMANCY_ORACLE_EOA = process.env.DORMANCY_ORACLE_EOA || "0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc"; // rotated key; 0x2016…a447 is retired

const DRY_RUN = (process.env.DRY_RUN || "true").toLowerCase() !== "false";
const POLL_MS = parseInt(process.env.POLL_INTERVAL_MS || "15000", 10);
const STOP_AFTER_QUEUE = (process.env.STOP_AFTER_QUEUE || "false").toLowerCase() === "true";
const MULTISIG = process.env.EMERGENCY_PAUSER_MULTISIG || null;
const KEEP_PAUSER = (process.env.KEEP_DEPLOYER_PAUSER || "false").toLowerCase() === "true";
const KEEP_DORMANCY = (process.env.KEEP_DORMANCY_ORACLE || "false").toLowerCase() === "true";

const STATE_NAMES = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const S = { Pending: 0, Active: 1, Canceled: 2, Defeated: 3, Succeeded: 4, Queued: 5, Expired: 6, Executed: 7 };

const log = (m) => console.log(`[${new Date().toISOString().slice(0, 19).replace("T", " ")}] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollUntil(label, fn) {
  log(`Waiting: ${label}`);
  for (;;) {
    const r = await fn();
    if (r != null) return r;
    await sleep(POLL_MS);
  }
}

function rejectTerminal(state) {
  if ([S.Canceled, S.Defeated, S.Expired].includes(state)) {
    throw new Error(`Proposal is in terminal state: ${STATE_NAMES[state]}`);
  }
}

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const receiver = await hre.ethers.getContractAt("CrossChainReceiver", RECEIVER, signer);
  const distributor = await hre.ethers.getContractAt("RewardDistributor", DISTRIBUTOR, signer);

  const roles = {
    receiverTimelock: await receiver.TIMELOCK_ROLE(),
    receiverPauser: await receiver.EMERGENCY_PAUSER(),
    distributorDormancy: await distributor.DORMANCY_ORACLE_ROLE(),
  };

  log(`Signer:      ${signer.address}`);
  log(`Governance:  ${GOVERNANCE}`);
  log(`Timelock:    ${TIMELOCK}`);
  log(`Receiver:    ${RECEIVER}`);
  log(`Distributor: ${DISTRIBUTOR}`);
  log(`Mode:        ${DRY_RUN ? "DRY RUN (no transactions)" : "EXECUTE"}`);

  const before = {
    receiverDeployerTimelock: await receiver.hasRole(roles.receiverTimelock, DEPLOYER_EOA),
    receiverDeployerAdmin: await receiver.hasRole(DEFAULT_ADMIN_ROLE, DEPLOYER_EOA),
    receiverDeployerPauser: await receiver.hasRole(roles.receiverPauser, DEPLOYER_EOA),
    distributorOracleDormancy: await distributor.hasRole(roles.distributorDormancy, DORMANCY_ORACLE_EOA),
    timelockOnReceiver: await receiver.hasRole(roles.receiverTimelock, TIMELOCK),
    adminOnReceiver: await receiver.hasRole(DEFAULT_ADMIN_ROLE, TIMELOCK),
  };

  log("Current state:");
  log(`  receiver TIMELOCK_ROLE      deployer=${before.receiverDeployerTimelock} timelock=${before.timelockOnReceiver}`);
  log(`  receiver DEFAULT_ADMIN_ROLE deployer=${before.receiverDeployerAdmin} timelock=${before.adminOnReceiver}`);
  log(`  receiver EMERGENCY_PAUSER   deployer=${before.receiverDeployerPauser}`);
  log(`  distributor DORMANCY_ORACLE oracle=${before.distributorOracleDormancy}`);

  if (!before.timelockOnReceiver || !before.adminOnReceiver) {
    throw new Error(
      "The hub timelock does not hold TIMELOCK_ROLE and DEFAULT_ADMIN_ROLE on the receiver, " +
      "so this governance batch cannot execute. Investigate with scripts/checkRoles.js first."
    );
  }

  const nothingToDo =
    !before.receiverDeployerTimelock &&
    !before.receiverDeployerAdmin &&
    !before.receiverDeployerPauser &&
    !before.distributorOracleDormancy;
  if (nothingToDo) {
    log("Nothing to revoke — the cleanup is already complete.");
    return;
  }

  const plan = buildDeployerRoleRevocationPlan({
    receiver: { address: RECEIVER, iface: receiver.interface },
    distributor: { address: DISTRIBUTOR, iface: distributor.interface },
    deployerEoa: DEPLOYER_EOA,
    dormancyOracleEoa: DORMANCY_ORACLE_EOA,
    roles,
    revokeEmergencyPauser: !KEEP_PAUSER && before.receiverDeployerPauser,
    emergencyPauserReplacement: MULTISIG,
    revokeDormancyOracle: !KEEP_DORMANCY && before.distributorOracleDormancy,
  });

  log("Batch:");
  console.log(formatPlan(plan));
  console.log(`\nProposal description:\n${plan.description}\n`);

  if (DRY_RUN) {
    log(`Dry run — ${plan.calls.length} call(s) prepared, nothing sent. Re-run with DRY_RUN=false to propose.`);
    if (before.receiverDeployerPauser && !MULTISIG) {
      log("Note: the deployer's EMERGENCY_PAUSER will be revoked with no replacement. Set " +
          "EMERGENCY_PAUSER_MULTISIG (or KEEP_DEPLOYER_PAUSER=true) if a human pauser must remain.");
    }
    return;
  }

  const governance = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const govTimelock = await governance.timelock();
  if (govTimelock.toLowerCase() !== TIMELOCK.toLowerCase()) {
    throw new Error(`Governance points at ${govTimelock}, not ${TIMELOCK} — refusing to propose.`);
  }

  const token = await hre.ethers.getContractAt("ResurgeToken", await governance.token());
  const clockNow = await token.clock();
  const votes = await governance.getVotes(signer.address, clockNow - 1n).catch(() => 0n);
  const threshold = await governance.proposalThreshold();
  log(`Votes: ${hre.ethers.formatEther(votes)} / threshold ${hre.ethers.formatEther(threshold)} RESURGE`);
  if (votes < threshold) throw new Error("Insufficient voting power — delegate RESURGE first.");

  const descHash = hre.ethers.id(plan.description);
  let proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  if (!proposalId) {
    log("Proposing...");
    const tx = await governance.propose(plan.targets, plan.values, plan.calldatas, plan.description, {
      gasLimit: 900000,
    });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => {
        try {
          return governance.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .find((e) => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    proposalId = ev.args[0];
    log(`Proposal ID: ${proposalId}  tx: ${receipt.hash}`);
  } else {
    log(`Resuming proposal ${proposalId}`);
  }

  let st = Number(await governance.state(proposalId));
  log(`Initial state: ${STATE_NAMES[st]}`);
  rejectTerminal(st);

  if (st === S.Pending) {
    await pollUntil("Active", async () => {
      const s = Number(await governance.state(proposalId));
      log(`  state: ${STATE_NAMES[s]}`);
      rejectTerminal(s);
      return s === S.Active ? true : null;
    });
    st = S.Active;
  }

  if (st === S.Active) {
    if (await governance.hasVoted(proposalId, signer.address)) {
      log("Vote already cast — skipping.");
    } else {
      const vtx = await governance.castVoteWithReason(proposalId, 1, "Revoke leftover EOA roles");
      await vtx.wait();
      log(`Vote tx: ${vtx.hash}`);
    }
    await pollUntil("Succeeded", async () => {
      const s = Number(await governance.state(proposalId));
      log(`  state: ${STATE_NAMES[s]}`);
      rejectTerminal(s);
      return s === S.Succeeded ? true : null;
    });
    st = S.Succeeded;
  }

  if (st === S.Succeeded) {
    const qtx = await governance.queue(plan.targets, plan.values, plan.calldatas, descHash);
    await qtx.wait();
    log(`Queued tx: ${qtx.hash}`);
    st = S.Queued;
  }

  if (st === S.Queued) {
    const eta = await governance.proposalEta(proposalId);
    log(`ETA: ${eta.toString()} (${new Date(Number(eta) * 1000).toISOString()})`);
    if (STOP_AFTER_QUEUE) {
      log("STOP_AFTER_QUEUE=true — exiting before execute.");
      return;
    }
    for (;;) {
      try {
        const tx = await governance.execute(plan.targets, plan.values, plan.calldatas, descHash, {
          gasLimit: 700000,
        });
        await tx.wait();
        log(`Executed! tx: ${tx.hash}`);
        break;
      } catch (err) {
        if (/too early|TimelockController|revert/i.test(err?.message || "")) {
          log(`  Not ready yet, retrying in ${POLL_MS / 1000}s...`);
          await sleep(POLL_MS);
        } else {
          throw err;
        }
      }
    }
  } else if (st === S.Executed) {
    log("Proposal already executed.");
  }

  const after = {
    receiverDeployerTimelock: await receiver.hasRole(roles.receiverTimelock, DEPLOYER_EOA),
    receiverDeployerAdmin: await receiver.hasRole(DEFAULT_ADMIN_ROLE, DEPLOYER_EOA),
    receiverDeployerPauser: await receiver.hasRole(roles.receiverPauser, DEPLOYER_EOA),
    distributorOracleDormancy: await distributor.hasRole(roles.distributorDormancy, DORMANCY_ORACLE_EOA),
  };
  log("Final state:");
  log(`  receiver deployer TIMELOCK_ROLE=${after.receiverDeployerTimelock} DEFAULT_ADMIN=${after.receiverDeployerAdmin} PAUSER=${after.receiverDeployerPauser}`);
  log(`  distributor dead DORMANCY_ORACLE=${after.distributorOracleDormancy}`);

  if (!after.receiverDeployerTimelock && !after.receiverDeployerAdmin && !after.distributorOracleDormancy) {
    log("Cleanup applied. Re-run scripts/checkRoles.js to confirm.");
  } else {
    log("Some roles remain — verify manually.");
  }
}

main().catch((err) => {
  log(`FAILED: ${err.message}`);
  process.exit(1);
});
