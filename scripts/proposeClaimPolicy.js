/**
 * proposeClaimPolicy.js — set explicit bitcoin/dogecoin claim policies on the fresh registry.
 *
 * The fresh hub currently falls back to the default policy (10,000 RESURGE per claim). For the
 * live ChronoNode canary we want a bounded 400 RESURGE claim, and we want zk claims to stay off
 * for these chains until a real proof exists.
 *
 * Env: GOVERNANCE_ADDRESS, REGISTRY_ADDRESS, STEP, PROPOSAL_ID.
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[claim-policy] ${m}`);

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const REGISTRY = process.env.REGISTRY_ADDRESS || "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E";
const REWARD = process.env.MAX_REWARD || "2000";
const EPOCH_CAP = process.env.MAX_EPOCH || "10000";
const REJECT_CLAIM_ID = process.env.REJECT_CLAIM_ID || "";

function policy() {
  return {
    enabled: true,
    transferToVaultEnabled: true,
    burnProofEnabled: true,
    lockProofEnabled: true,
    signatureProofEnabled: true,
    rpcEvidenceEnabled: true,
    explorerEvidenceEnabled: true,
    zkProofEnabled: false,
    minDormancySeconds: 0n,
    minHistoricalBalance: 0n,
    maxRewardPerClaim: hre.ethers.parseEther(REWARD),
    maxRewardPerEpoch: hre.ethers.parseEther(EPOCH_CAP),
    minConfidenceTier: 1,
  };
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "proposeClaimPolicy",
    reason: "it applies the testnet canary claim policy; mainnet policies use the audited production parameters",
  });
  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY, signer);
  const step = Number(process.env.STEP || "1");
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  const btc = hre.ethers.encodeBytes32String("bitcoin");
  const doge = hre.ethers.encodeBytes32String("dogecoin");
  const p = policy();
  const targets = [REGISTRY, REGISTRY];
  const values = [0n, 0n];
  const calldatas = [
    registry.interface.encodeFunctionData("setClaimPolicy", [btc, p]),
    registry.interface.encodeFunctionData("setClaimPolicy", [doge, p]),
  ];
  if (REJECT_CLAIM_ID) {
    targets.push(REGISTRY);
    values.push(0n);
    calldatas.push(registry.interface.encodeFunctionData("rejectClaim", [REJECT_CLAIM_ID]));
  }
  const description = `Set bitcoin/dogecoin claim policy: ${REWARD} RESURGE per claim, ${EPOCH_CAP} per epoch, zk off${REJECT_CLAIM_ID ? `; reject mis-typed claim ${REJECT_CLAIM_ID}` : ""}`;
  const descHash = hre.ethers.id(description);

  log(`signer ${signer.address}`);
  if (step === 1) {
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit: 700000 });
    const receipt = await tx.wait();
    const ev = receipt.logs.map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`proposal ${ev.args[0]}`);
    log(`tx ${receipt.hash}`);
    return;
  }
  if (!proposalId) throw new Error("PROPOSAL_ID required");
  const state = Number(await gov.state(proposalId));
  log(`state ${STATE[state]}`);

  if (step === 2) {
    if (state !== 1) return log("not Active");
    if (await gov.hasVoted(proposalId, signer.address)) return log("already voted");
    const tx = await gov.castVoteWithReason(proposalId, 1, "Bounded live ChronoNode claim; zk stays off");
    await tx.wait();
    log(`voted ${tx.hash}`);
    return;
  }
  if (step === 3) {
    if (state === 4) {
      const tx = await gov.queue(targets, values, calldatas, descHash);
      await tx.wait();
      log(`queued ${tx.hash}`);
      return;
    }
    if (state === 5) {
      const tx = await gov.execute(targets, values, calldatas, descHash, { gasLimit: 400000 });
      await tx.wait();
      log(`executed ${tx.hash}`);
      const btcPolicy = await registry.claimPolicies(btc);
      log(`bitcoin policy maxRewardPerClaim=${hre.ethers.formatEther(btcPolicy.maxRewardPerClaim)} enabled=${btcPolicy.enabled} zk=${btcPolicy.zkProofEnabled}`);
      return;
    }
    log(`state ${STATE[state]} — not ready`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
