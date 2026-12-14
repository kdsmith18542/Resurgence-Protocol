// LEGACY v4 script: the addresses/flow below are from the retired v4 hub.
// Do not run against the fresh 2026-12-13 Arbitrum Sepolia hub. Use docs/testnet.md
// and deployments/resurgence-deployment-manifest-20261213T190000Z.json.
// This migrates the v4 token only; the fresh hub was deployed with the current roles.
/**
 * migrateTokenAuthority.js
 *
 * Moves ResurgeToken.TIMELOCK_ROLE (the UUPS upgrade gate) and DEFAULT_ADMIN_ROLE from the
 * legacy timelock to the governance timelock.
 *
 * Background — see docs/role-check.md:
 *   The token's admin and upgrade roles are held by the legacy timelock 0x65dd…D869 (60 s
 *   delay), not by the timelock that ResurgenceGovernance proposes to (0xf412…cE87). The live
 *   DAO therefore cannot upgrade or re-role the token. Only the LEGACY governance holds
 *   PROPOSER_ROLE + EXECUTOR_ROLE on the legacy timelock, so this proposal has to run there.
 *
 * The script is DRY RUN by default: it reads live state, prints the exact timelock batch, and
 * exits. Set DRY_RUN=false to actually propose, vote, queue and execute on the legacy governance.
 *
 * Usage:
 *   npx hardhat run scripts/migrateTokenAuthority.js --network arbitrumSepolia
 *   DRY_RUN=false npx hardhat run scripts/migrateTokenAuthority.js --network arbitrumSepolia
 *
 * Env:
 *   DRY_RUN          default "true"
 *   PROPOSAL_ID      resume an existing proposal instead of creating one
 *   STOP_AFTER_QUEUE default "false" — exit before execute
 *   POLL_INTERVAL_MS default 15000
 *   MOVE_PAUSER      "true" to also move PAUSER_ROLE to the governance timelock
 *   PAUSER_FROM      address currently holding PAUSER_ROLE (required with MOVE_PAUSER)
 */

const hre = require("hardhat");
const { buildTokenAuthorityPlan, formatPlan, DEFAULT_ADMIN_ROLE } = require("./lib/tokenAuthorityPlan");

const OLD_GOVERNANCE = process.env.OLD_GOVERNANCE || "0x2E3817C70Dc07e1Aa4239dCFfD62af28632b1228";
const OLD_TIMELOCK = process.env.OLD_TIMELOCK || "0x65ddC4419c34cCe678a9A6D44E05666af2B1D869";
const NEW_TIMELOCK = process.env.NEW_TIMELOCK || "0xf412aD48e83a2537f017b0CbeA5A990CCEA9cE87";
const TOKEN = process.env.TOKEN_ADDRESS || "0xa95D4aD543BCfCeee94CdF3F4CcFb3826280AfE0";

const DRY_RUN = (process.env.DRY_RUN || "true").toLowerCase() !== "false";
const POLL_MS = parseInt(process.env.POLL_INTERVAL_MS || "15000", 10);
const STOP_AFTER_QUEUE = (process.env.STOP_AFTER_QUEUE || "false").toLowerCase() === "true";
const MOVE_PAUSER = (process.env.MOVE_PAUSER || "false").toLowerCase() === "true";

const STATE_NAMES = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const S = { Pending: 0, Active: 1, Canceled: 2, Defeated: 3, Succeeded: 4, Queued: 5, Expired: 6, Executed: 7 };

const log = (msg) => console.log(`[${new Date().toISOString().slice(0, 19).replace("T", " ")}] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollUntil(label, fn) {
  log(`Waiting: ${label}`);
  for (;;) {
    const r = await fn();
    if (r != null) return r;
    await sleep(POLL_MS);
  }
}

function assertTerminal(state) {
  if ([S.Canceled, S.Defeated, S.Expired].includes(state)) {
    throw new Error(`Proposal is in terminal state: ${STATE_NAMES[state]}`);
  }
}

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const token = await hre.ethers.getContractAt("ResurgeToken", TOKEN, signer);

  log(`Signer:        ${signer.address}`);
  log(`Token:         ${TOKEN}`);
  log(`Legacy gov:    ${OLD_GOVERNANCE}`);
  log(`Legacy timelock: ${OLD_TIMELOCK}`);
  log(`New timelock:  ${NEW_TIMELOCK}`);
  log(`Mode:          ${DRY_RUN ? "DRY RUN (no transactions)" : "EXECUTE"}`);
  log(
    "NOTE: this script moves the TOKEN only. StakingPoolManager, ResurgeStakingPool and the " +
    "distributor pauser are also administered by the legacy timelock; see docs/role-check.md " +
    "Finding 1b. Do not treat a successful token migration as a completed authority migration."
  );

  const timelockRole = await token.TIMELOCK_ROLE();
  const pauserRole = MOVE_PAUSER ? await token.PAUSER_ROLE() : undefined;

  const state = {
    oldHasTimelock: await token.hasRole(timelockRole, OLD_TIMELOCK),
    newHasTimelock: await token.hasRole(timelockRole, NEW_TIMELOCK),
    oldHasAdmin: await token.hasRole(DEFAULT_ADMIN_ROLE, OLD_TIMELOCK),
    newHasAdmin: await token.hasRole(DEFAULT_ADMIN_ROLE, NEW_TIMELOCK),
  };

  log("Current token roles:");
  log(`  TIMELOCK_ROLE       legacy=${state.oldHasTimelock}  new=${state.newHasTimelock}`);
  log(`  DEFAULT_ADMIN_ROLE  legacy=${state.oldHasAdmin}  new=${state.newHasAdmin}`);

  if (state.newHasTimelock && state.newHasAdmin && !state.oldHasTimelock && !state.oldHasAdmin) {
    log("Migration already complete — nothing to do.");
    return;
  }

  const plan = buildTokenAuthorityPlan({
    tokenAddress: TOKEN,
    oldTimelock: OLD_TIMELOCK,
    newTimelock: NEW_TIMELOCK,
    timelockRole,
    pauserRole,
    pauserFrom: process.env.PAUSER_FROM,
    iface: token.interface,
  });

  log("Timelock batch:");
  console.log(formatPlan(plan));
  console.log(`\nProposal description:\n${plan.description}\n`);

  if (DRY_RUN) {
    log("Dry run — nothing was sent. Re-run with DRY_RUN=false to propose on the legacy governance.");
    log(`Sanity: batch targets ${plan.targets.length} call(s), all to ${TOKEN}.`);
    return;
  }

  const governance = await hre.ethers.getContractAt("ResurgenceGovernance", OLD_GOVERNANCE, signer);

  // The legacy governance must actually point at the legacy timelock, or the proposal can never execute.
  const govTimelock = await governance.timelock();
  if (govTimelock.toLowerCase() !== OLD_TIMELOCK.toLowerCase()) {
    throw new Error(`Legacy governance points at ${govTimelock}, not ${OLD_TIMELOCK} — refusing to propose.`);
  }

  const clockNow = await token.clock();
  const votes = await governance.getVotes(signer.address, clockNow - 1n).catch(() => 0n);
  const threshold = await governance.proposalThreshold();
  log(`Votes: ${hre.ethers.formatEther(votes)} / threshold ${hre.ethers.formatEther(threshold)} RESURGE`);
  if (votes < threshold) {
    throw new Error("Insufficient voting power on the legacy governance — delegate RESURGE first.");
  }

  const descHash = hre.ethers.id(plan.description);
  let proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  if (!proposalId) {
    log("Proposing on the legacy governance...");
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
    if (!ev) throw new Error("ProposalCreated not found in the receipt");
    proposalId = ev.args[0];
    log(`Proposal ID: ${proposalId}  tx: ${receipt.hash}`);
  } else {
    log(`Resuming proposal ${proposalId}`);
  }

  let st = Number(await governance.state(proposalId));
  log(`Initial state: ${STATE_NAMES[st]}`);
  assertTerminal(st);

  if (st === S.Pending) {
    await pollUntil("Active", async () => {
      const s = Number(await governance.state(proposalId));
      log(`  state: ${STATE_NAMES[s]}`);
      assertTerminal(s);
      return s === S.Active ? true : null;
    });
    st = S.Active;
  }

  if (st === S.Active) {
    if (await governance.hasVoted(proposalId, signer.address)) {
      log("Vote already cast — skipping.");
    } else {
      const vtx = await governance.castVoteWithReason(proposalId, 1, "Move token authority to the governance timelock");
      await vtx.wait();
      log(`Vote tx: ${vtx.hash}`);
    }
    await pollUntil("Succeeded", async () => {
      const s = Number(await governance.state(proposalId));
      log(`  state: ${STATE_NAMES[s]}`);
      assertTerminal(s);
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
          gasLimit: 600000,
        });
        await tx.wait();
        log(`Executed! tx: ${tx.hash}`);
        break;
      } catch (err) {
        const msg = err?.message || "";
        if (/too early|TimelockController|revert/i.test(msg)) {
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

  const final = {
    oldHasTimelock: await token.hasRole(timelockRole, OLD_TIMELOCK),
    newHasTimelock: await token.hasRole(timelockRole, NEW_TIMELOCK),
    oldHasAdmin: await token.hasRole(DEFAULT_ADMIN_ROLE, OLD_TIMELOCK),
    newHasAdmin: await token.hasRole(DEFAULT_ADMIN_ROLE, NEW_TIMELOCK),
  };
  log("Final token roles:");
  log(`  TIMELOCK_ROLE       legacy=${final.oldHasTimelock}  new=${final.newHasTimelock}`);
  log(`  DEFAULT_ADMIN_ROLE  legacy=${final.oldHasAdmin}  new=${final.newHasAdmin}`);

  if (final.newHasTimelock && final.newHasAdmin && !final.oldHasTimelock && !final.oldHasAdmin) {
    log("Token authority migrated. Re-run scripts/checkRoles.js with ROLE_CHECK_STRICT=1.");
  } else {
    log("Role state unexpected — verify manually before doing anything else.");
  }
}

main().catch((err) => {
  log(`FAILED: ${err.message}`);
  process.exit(1);
});
