/**
 * proposeCheckpointFreshness.js — governance proposal to tighten
 * SP1DormancyVerifierV2.maxCheckpointAge to production bounds (<= 900s).
 *
 * Run after the periodic checkpoint publisher is live:
 *   STEP=propose npx hardhat run scripts/proposeCheckpointFreshness.js --network arbitrumSepolia
 *   STEP=vote PROPOSAL_ID=<id> npx hardhat run ...
 *   STEP=queue PROPOSAL_ID=<id> npx hardhat run ...
 *   STEP=execute PROPOSAL_ID=<id> npx hardhat run ...
 *
 * Env: MAX_CHECKPOINT_AGE (default 600, allowed 300..900), GOVERNANCE_ADDRESS,
 *      V2_VERIFIER_ADDRESS, PROPOSAL_ID, GAS_LIMIT,
 *      ALLOW_MAINNET_GOVERNANCE=1 (required on mainnet after readiness gates).
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { requireMainnetEnvAddresses } = require("./lib/governanceGuard");

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const V2_VERIFIER = process.env.V2_VERIFIER_ADDRESS || "0x22C9ba523096F232ed5bC7130B240f461F90FD6E";
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[checkpoint-freshness] ${m}`);

function resolveAge(raw) {
  const age = Number(raw ?? 600);
  if (!Number.isInteger(age) || age < 300 || age > 900) {
    throw new Error(`MAX_CHECKPOINT_AGE must be an integer in 300..900s (production 10-15 min), got ${raw}`);
  }
  return age;
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  const mainnet = isMainnetChainId(network.chainId);
  if (mainnet && process.env.ALLOW_MAINNET_GOVERNANCE !== "1") {
    throw new Error(
      "Refusing mainnet: set ALLOW_MAINNET_GOVERNANCE=1 only after the mainnet readiness gates pass"
    );
  }
  requireMainnetEnvAddresses({
    mainnet,
    env: process.env,
    keys: ["GOVERNANCE_ADDRESS", "V2_VERIFIER_ADDRESS"],
  });
  const newAge = resolveAge(process.env.MAX_CHECKPOINT_AGE);
  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const verifier = await hre.ethers.getContractAt("SP1DormancyVerifierV2", V2_VERIFIER, signer);
  const step = process.env.STEP || "propose";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "1000000");

  const currentAge = Number(await verifier.maxCheckpointAge());
  const targets = [V2_VERIFIER];
  const values = [0n];
  const calldatas = [verifier.interface.encodeFunctionData("setMaxCheckpointAge", [newAge])];
  const description = `Tighten SP1DormancyVerifierV2 maxCheckpointAge to ${newAge}s (<=900s production freshness)`;
  const descHash = hre.ethers.id(description);

  log(`network ${network.chainId} signer ${signer.address} step ${step}`);
  log(`verifier ${V2_VERIFIER} maxCheckpointAge ${currentAge}s -> ${newAge}s`);

  if (step === "propose") {
    if (currentAge === newAge) {
      log("already set");
      return;
    }
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } })
      .find((e) => e && e.name === "ProposalCreated");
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
    const tx = await gov.castVoteWithReason(
      proposalId,
      1,
      `Tighten checkpoint freshness to ${newAge}s`,
      { gasLimit }
    );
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
    const actual = Number(await verifier.maxCheckpointAge());
    log(`maxCheckpointAge=${actual}s`);
    if (actual !== newAge) throw new Error("post-execution maxCheckpointAge mismatch");
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { resolveAge };
