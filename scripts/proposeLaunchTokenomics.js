/**
 * proposeLaunchTokenomics.js — testnet governance rehearsal of the conservative launch policy.
 *
 * Decisions (chosen for safety until an explicit budget vote):
 *   1. Native pool max boost cap = 10,000 bps (1x). This avoids the unbudgeted 3x worst case
 *      (94.6M/yr native emission) until governance reserves and publishes that budget.
 *   2. Native pool reward rate = 0.25 RESURGE/s (bootstrap rate, 7.884M/yr at 1x), not the
 *      1 RESURGE/s deploy default.
 *
 * Steps: STEP=propose|vote|queue|execute (PROPOSAL_ID required after propose).
 * Env: GOVERNANCE_ADDRESS, NATIVE_POOL_ADDRESS, PROPOSAL_ID, GAS_LIMIT.
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const NATIVE_POOL = process.env.NATIVE_POOL_ADDRESS || "0xe0bD7c128E875fdE3B6c72C1cdC8f194feeF6018";
const MAX_BOOST_BPS = 10_000n; // 1x
const NATIVE_RATE = hre.ethers.parseEther("0.25"); // 0.25 RESURGE per second
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[launch-tokenomics] ${m}`);

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  if (isMainnetChainId(network.chainId)) {
    throw new Error("Refusing mainnet: launch tokenomics proposals need the mainnet audit/budget vote");
  }
  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const pool = await hre.ethers.getContractAt("ResurgeStakingPool", NATIVE_POOL, signer);
  const step = process.env.STEP || "propose";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "1500000");

  const targets = [NATIVE_POOL, NATIVE_POOL];
  const values = [0n, 0n];
  const calldatas = [
    pool.interface.encodeFunctionData("setMaxBoost", [MAX_BOOST_BPS]),
    pool.interface.encodeFunctionData("setRewardRate", [NATIVE_RATE]),
  ];
  const description =
    "Launch tokenomics: cap native boost at 1x (10000 bps) and set native bootstrap rate to 0.25 RESURGE/s";
  const descHash = hre.ethers.id(description);
  log(`signer ${signer.address} step ${step}`);
  log(`target ${NATIVE_POOL} maxBoost=${MAX_BOOST_BPS} rewardRate=${NATIVE_RATE.toString()} wei/s`);

  if (step === "propose") {
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } })
      .find((e) => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`proposal ${ev.args[0]}`);
    log(`tx ${receipt.hash}`);
    return;
  }
  if (!proposalId) throw new Error("PROPOSAL_ID required");
  const state = Number(await gov.state(proposalId));
  log(`state ${STATE[state]}`);

  if (step === "vote") {
    if (state !== 1) throw new Error(`not Active (state ${STATE[state]})`);
    if (await gov.hasVoted(proposalId, signer.address)) return log("already voted");
    const tx = await gov.castVoteWithReason(proposalId, 1, "Conservative launch boost cap and bootstrap rate", { gasLimit });
    await tx.wait();
    log(`voted ${tx.hash}`);
    return;
  }
  if (step === "queue") {
    if (state === 5) return log("already Queued");
    if (state !== 4) throw new Error(`not Succeeded (state ${STATE[state]})`);
    const tx = await gov.queue(targets, values, calldatas, descHash, { gasLimit });
    await tx.wait();
    log(`queued ${tx.hash}`);
    return;
  }
  if (step === "execute") {
    if (state === 7) return log("already Executed");
    if (state !== 5) throw new Error(`not Queued (state ${STATE[state]})`);
    const tx = await gov.execute(targets, values, calldatas, descHash, { gasLimit });
    await tx.wait();
    log(`executed ${tx.hash}`);
    const maxBoost = await pool.maxBoostBps();
    const rate = await pool.rewardRatePerSecond();
    log(`maxBoostBps=${maxBoost} rewardRatePerSecond=${rate} (${hre.ethers.formatEther(rate)}/s)`);
    if (maxBoost !== MAX_BOOST_BPS || rate !== NATIVE_RATE) {
      throw new Error("post-execution tokenomics verification failed");
    }
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
