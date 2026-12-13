/**
 * demoPoolProposal.js — create one dead-coin pool on a fresh testnet through governance.
 *
 * Env: GOVERNANCE_ADDRESS, STAKING_MANAGER_ADDRESS, TIMELOCK_ADDRESS, DEAD_COIN_ADDRESS,
 *      REWARD_RATE (wei/sec, default 1e15), STEP, PROPOSAL_ID.
 */

const hre = require("hardhat");
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[demo-pool] ${m}`);

function env(name, fallback) {
  const v = process.env[name] || fallback;
  if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`${name} must be an address`);
  return hre.ethers.getAddress(v);
}

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const governanceAddress = env("GOVERNANCE_ADDRESS");
  const managerAddress = env("STAKING_MANAGER_ADDRESS");
  const timelockAddress = env("TIMELOCK_ADDRESS");
  const coin = env("DEAD_COIN_ADDRESS");
  const rate = BigInt(process.env.REWARD_RATE || "1000000000000000");
  const step = Number(process.env.STEP || "1");
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  const governance = await hre.ethers.getContractAt("ResurgenceGovernance", governanceAddress, signer);
  const manager = await hre.ethers.getContractAt("StakingPoolManager", managerAddress, signer);

  const targets = [managerAddress];
  const values = [0n];
  const calldatas = [
    manager.interface.encodeFunctionData("addStakingPool", [coin, rate, timelockAddress, timelockAddress]),
  ];
  const description = `Create DEADTEST testnet staking pool for ${coin} at ${rate} wei/sec`;
  const descHash = hre.ethers.id(description);

  if (step === 1) {
    const tx = await governance.propose(targets, values, calldatas, description, { gasLimit: 800000 });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => { try { return governance.interface.parseLog(l); } catch { return null; } })
      .find((e) => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`proposal ${ev.args[0]}`);
    log(`next: STEP=2 PROPOSAL_ID=${ev.args[0]}`);
    return;
  }
  if (!proposalId) throw new Error("PROPOSAL_ID required");
  let state = Number(await governance.state(proposalId));
  log(`state ${STATE[state]}`);

  if (step === 2) {
    if (state !== 1) { log("not Active; retry later"); return; }
    if (await governance.hasVoted(proposalId, signer.address)) { log("already voted"); return; }
    const tx = await governance.castVoteWithReason(proposalId, 1, "Create testnet demo pool");
    await tx.wait();
    log(`voted ${tx.hash}`);
    return;
  }

  if (step === 3) {
    if (state === 4) {
      const tx = await governance.queue(targets, values, calldatas, descHash);
      await tx.wait();
      log(`queued ${tx.hash}`);
      return;
    }
    if (state === 5) {
      const tx = await governance.execute(targets, values, calldatas, descHash, { gasLimit: 1200000 });
      await tx.wait();
      log(`executed ${tx.hash}`);
      const pool = await manager.deadCoinToPoolAddress(coin);
      log(`pool ${pool}`);
      return;
    }
    log(`state ${STATE[state]} — not ready`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
