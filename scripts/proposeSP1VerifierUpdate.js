// Governance proposal: update RewardDistributor.sp1DormancyVerifier to the real SP1DormancyVerifier.
//
// Prerequisites:
//   1. Run deploySP1DormancyVerifier.js first to get the new verifier address.
//   2. Set SP1_DORMANCY_VERIFIER env var (or edit NEW_SP1_VERIFIER below).
//
// Usage (3-step governance lifecycle):
//   STEP=1 npx hardhat run scripts/proposeSP1VerifierUpdate.js --network arbitrumSepolia
//   STEP=2 PROPOSAL_ID=<id> npx hardhat run scripts/proposeSP1VerifierUpdate.js --network arbitrumSepolia
//   STEP=3 PROPOSAL_ID=<id> npx hardhat run scripts/proposeSP1VerifierUpdate.js --network arbitrumSepolia

const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

const GOVERNANCE_ADDRESS = "0xfb6dD507a5a8e49b49C15CB851A488DB957c269B";
const REWARD_DISTRIBUTOR = "0xCDfd46512dA68e2eD555D1d0Ac09aB1Acf38f2Ed";

// SP1 reward per proof — 1000 RESURGE (same as other dormancy reward types)
const SP1_REWARD_AMOUNT = hre.ethers.parseEther("1000");

const STATE_NAMES = ["Pending","Active","Canceled","Defeated","Succeeded","Queued","Expired","Executed"];

function log(msg) { console.log(`[${new Date().toISOString().slice(0,19).replace("T"," ")}] ${msg}`); }

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const step = parseInt(process.env.STEP || "1");
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  // Resolve new verifier address
  let NEW_SP1_VERIFIER = process.env.SP1_DORMANCY_VERIFIER;
  if (!NEW_SP1_VERIFIER) {
    const recordPath = path.join(__dirname, "../deployments/contracts/sp1-verifier.json");
    if (fs.existsSync(recordPath)) {
      const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
      NEW_SP1_VERIFIER = record.sp1_dormancy_verifier;
      log(`Loaded SP1DormancyVerifier address from ${recordPath}: ${NEW_SP1_VERIFIER}`);
    } else {
      throw new Error("Set SP1_DORMANCY_VERIFIER env var or run deploySP1DormancyVerifier.js first.");
    }
  }

  log(`Signer:       ${signer.address}  Step: ${step}`);
  log(`New verifier: ${NEW_SP1_VERIFIER}`);

  const governance = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE_ADDRESS, signer);
  const distributor = await hre.ethers.getContractAt("RewardDistributor", REWARD_DISTRIBUTOR, signer);

  const targets = [REWARD_DISTRIBUTOR, REWARD_DISTRIBUTOR];
  const values  = [0n, 0n];
  const calldatas = [
    distributor.interface.encodeFunctionData("setSP1DormancyVerifier", [NEW_SP1_VERIFIER]),
    distributor.interface.encodeFunctionData("setSP1RewardAmount", [SP1_REWARD_AMOUNT]),
  ];
  const description = `Replace MockSP1DormancyVerifier with real SP1DormancyVerifier (${NEW_SP1_VERIFIER}) and set SP1 reward to 1000 RESURGE.`;
  const descHash = hre.ethers.id(description);

  if (step === 1) {
    log("Step 1: propose...");
    const gas = await governance.propose.estimateGas(targets, values, calldatas, description).catch(() => 500000n);
    const tx = await governance.propose(targets, values, calldatas, description, { gasLimit: (gas * 12n) / 10n });
    const receipt = await tx.wait();
    const ev = receipt.logs.map(l => { try { return governance.interface.parseLog(l); } catch { return null; } }).find(e => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated event not found in receipt.");
    log(`Proposal ID: ${ev.args[0]}`);
    log(`\nNext: vote after voting delay (~2 blocks):`);
    log(`  STEP=2 PROPOSAL_ID=${ev.args[0]} npx hardhat run scripts/proposeSP1VerifierUpdate.js --network arbitrumSepolia`);
    return;
  }

  if (step === 2) {
    if (!proposalId) throw new Error("Set PROPOSAL_ID env var.");
    const s = Number(await governance.state(proposalId));
    log(`Proposal state: ${STATE_NAMES[s]}`);
    if (s !== 1) { log("Need state Active(1) to vote."); return; }
    const hasVoted = await governance.hasVoted(proposalId, signer.address);
    if (hasVoted) { log("Already voted."); } else {
      const tx = await governance.castVoteWithReason(proposalId, 1, "Wire real SP1DormancyVerifier into RewardDistributor");
      await tx.wait();
      log("Vote cast (For).");
    }
    log(`\nNext: queue after voting period (~50 blocks):`);
    log(`  STEP=3 PROPOSAL_ID=${proposalId} npx hardhat run scripts/proposeSP1VerifierUpdate.js --network arbitrumSepolia`);
    return;
  }

  if (step === 3) {
    if (!proposalId) throw new Error("Set PROPOSAL_ID env var.");
    const s = Number(await governance.state(proposalId));
    log(`Proposal state: ${STATE_NAMES[s]}`);

    if (s === 4) {
      log("Queueing...");
      await (await governance.queue(targets, values, calldatas, descHash)).wait();
      log("Queued. Wait 3600s (1 hour) for timelock, then re-run STEP=3.");
      return;
    }

    if (s === 5) {
      log("Executing...");
      const tx = await governance.execute(targets, values, calldatas, descHash);
      const receipt = await tx.wait();
      log(`Executed. Tx: ${receipt.hash}`);

      // Verify
      const verifierNow = await distributor.sp1DormancyVerifier();
      const rewardNow   = await distributor.sp1RewardAmount();
      log(`\nVerification:`);
      log(`  sp1DormancyVerifier = ${verifierNow}`);
      log(`  sp1RewardAmount     = ${hre.ethers.formatEther(rewardNow)} RESURGE`);

      if (verifierNow.toLowerCase() !== NEW_SP1_VERIFIER.toLowerCase()) {
        log("WARNING: verifier address mismatch — execution may have failed.");
      } else {
        log("SUCCESS: RewardDistributor now points to real SP1DormancyVerifier.");
      }
      return;
    }

    if (s === 7) { log("Already executed."); return; }
    log(`State ${STATE_NAMES[s]} — not ready.`);
    return;
  }

  log(`Unknown step: ${step}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
