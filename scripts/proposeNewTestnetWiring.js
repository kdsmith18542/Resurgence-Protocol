/**
 * proposeNewTestnetWiring.js — wire a fresh LACE deployment through governance.
 *
 * Calls, in one timelock batch:
 *   - RewardDistributor.authorizeStakingPool(controller)
 *   - RewardDistributor.setSP1DormancyVerifier(verifier)
 *   - RewardDistributor.setSP1RewardAmount(sp1Reward)
 *   - SP1DormancyVerifier.acceptOwnership()
 *   - SP1DormancyVerifier.setAuthorizedCaller(controller, true)
 *   - SP1DormancyVerifier.setAuthorizedCaller(distributor, true)
 *   - TimelockController.updateDelay(newDelay)
 *
 * Usage:
 *   STEP=1 GOVERNANCE_ADDRESS=... ... npx hardhat run scripts/proposeNewTestnetWiring.js --network arbitrumSepolia
 *   STEP=2 PROPOSAL_ID=... ...
 *   STEP=3 PROPOSAL_ID=... ...
 */

const hre = require("hardhat");

const STATE_NAMES = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[${new Date().toISOString().slice(0, 19).replace("T", " ")}] ${m}`);

function env(name, fallback) {
  const v = process.env[name] || fallback;
  if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`${name} must be a 20-byte address`);
  return hre.ethers.getAddress(v);
}

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const step = parseInt(process.env.STEP || "1", 10);
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  const governanceAddress = env("GOVERNANCE_ADDRESS");
  const distributorAddress = env("REWARD_DISTRIBUTOR_ADDRESS");
  const verifierAddress = env("VERIFIER_ADDRESS");
  const controllerAddress = env("CONTROLLER_ADDRESS");
  const timelockAddress = env("TIMELOCK_ADDRESS");
  const sp1Reward = hre.ethers.parseEther(process.env.SP1_REWARD_AMOUNT || "0");
  const newDelay = BigInt(process.env.NEW_TIMELOCK_DELAY || "60");

  const governance = await hre.ethers.getContractAt("ResurgenceGovernance", governanceAddress, signer);
  const distributor = await hre.ethers.getContractAt("RewardDistributor", distributorAddress, signer);
  const verifier = await hre.ethers.getContractAt("SP1DormancyVerifier", verifierAddress, signer);
  const timelock = await hre.ethers.getContractAt("ResurgenceTimelockController", timelockAddress, signer);

  const targets = [
    distributorAddress,
    distributorAddress,
    distributorAddress,
    verifierAddress,
    verifierAddress,
    verifierAddress,
    timelockAddress,
  ];
  const values = targets.map(() => 0n);
  const calldatas = [
    distributor.interface.encodeFunctionData("authorizeStakingPool", [controllerAddress]),
    distributor.interface.encodeFunctionData("setSP1DormancyVerifier", [verifierAddress]),
    distributor.interface.encodeFunctionData("setSP1RewardAmount", [sp1Reward]),
    verifier.interface.encodeFunctionData("acceptOwnership"),
    verifier.interface.encodeFunctionData("setAuthorizedCaller", [controllerAddress, true]),
    verifier.interface.encodeFunctionData("setAuthorizedCaller", [distributorAddress, true]),
    timelock.interface.encodeFunctionData("updateDelay", [newDelay]),
  ];
  const description = [
    "Wire fresh testnet LACE deployment",
    "",
    `Controller: ${controllerAddress}`,
    `Verifier:   ${verifierAddress}`,
    `SP1 reward: ${hre.ethers.formatEther(sp1Reward)} RESURGE (0 keeps the direct path off)`,
    `Timelock delay -> ${newDelay}s`,
  ].join("\n");
  const descHash = hre.ethers.id(description);

  log(`Signer ${signer.address} step ${step}`);
  log(`Governance ${governanceAddress}`);

  if (step === 1) {
    if ((await verifier.pendingOwner()).toLowerCase() !== timelockAddress.toLowerCase()) {
      throw new Error("verifier pendingOwner is not the timelock — transfer it first");
    }
    const votes = await governance.getVotes(signer.address, (await governance.clock()) - 1n).catch(() => 0n);
    const threshold = await governance.proposalThreshold();
    log(`Votes ${hre.ethers.formatEther(votes)} / threshold ${hre.ethers.formatEther(threshold)}`);
    if (votes < threshold) throw new Error("insufficient votes — delegate RESURGE first");

    const tx = await governance.propose(targets, values, calldatas, description, { gasLimit: 1200000 });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => { try { return governance.interface.parseLog(l); } catch { return null; } })
      .find((e) => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`Proposal ID ${ev.args[0]} tx ${receipt.hash}`);
    log(`Next: STEP=2 PROPOSAL_ID=${ev.args[0]} ...`);
    return;
  }

  if (!proposalId) throw new Error("PROPOSAL_ID is required for STEP 2/3");
  let state = Number(await governance.state(proposalId));
  log(`State ${STATE_NAMES[state]} (${state})`);

  if (step === 2) {
    if (state === 4) { log("Already succeeded; run STEP=3."); return; }
    if (state !== 1) { log("Not Active yet; retry shortly."); return; }
    if (await governance.hasVoted(proposalId, signer.address)) { log("Already voted; run STEP=3 later."); return; }
    const tx = await governance.castVoteWithReason(proposalId, 1, "Wire fresh testnet LACE and shorten timelock");
    await tx.wait();
    log(`Voted tx ${tx.hash}`);
    return;
  }

  if (step === 3) {
    if (state === 4) {
      const tx = await governance.queue(targets, values, calldatas, descHash);
      await tx.wait();
      log(`Queued tx ${tx.hash}; execute after the current timelock delay.`);
      return;
    }
    if (state === 5) {
      const tx = await governance.execute(targets, values, calldatas, descHash, { gasLimit: 1500000 });
      const receipt = await tx.wait();
      log(`Executed tx ${receipt.hash}`);
      log(`controller authorized: ${await distributor.authorizedStakingPools(controllerAddress)}`);
      log(`distributor verifier: ${await distributor.sp1DormancyVerifier()}`);
      log(`verifier owner: ${await verifier.owner()}`);
      log(`timelock delay: ${(await timelock.getMinDelay()).toString()}s`);
      return;
    }
    if (state === 7) { log("Already executed."); return; }
    log(`State ${STATE_NAMES[state]} — not ready.`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
