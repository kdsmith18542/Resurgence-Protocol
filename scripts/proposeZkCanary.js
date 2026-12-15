/**
 * proposeZkCanary.js — enable a small-window SP1 dormancy canary.
 *
 * Actions:
 *   1. SP1DormancyVerifier.setMinThresholdBlocks(bitcoin, 10)
 *   2. LegacyClaimRegistry.setZkRewardPerClaim(bitcoin, 500e18)
 *   3. LegacyClaimRegistry.setClaimPolicy(bitcoin, policy with zkProofEnabled=true)
 *
 * This is deliberately a testnet canary threshold. The production five-year
 * threshold (262,800 blocks) needs a sparse-proof design first; the current
 * ChronoNode prover fetches every block in the dormancy window.
 *
 * Env: GOVERNANCE_ADDRESS, REGISTRY_ADDRESS, VERIFIER_ADDRESS, THRESHOLD, REWARD, STEP, PROPOSAL_ID.
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[zk-canary] ${m}`);

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const REGISTRY = process.env.REGISTRY_ADDRESS || "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E";
const VERIFIER = process.env.VERIFIER_ADDRESS || "0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F";
const THRESHOLD = BigInt(process.env.THRESHOLD || "10");
const REWARD = process.env.REWARD || "500";

function policy() {
  return {
    enabled: true,
    transferToVaultEnabled: true,
    burnProofEnabled: true,
    lockProofEnabled: true,
    signatureProofEnabled: true,
    rpcEvidenceEnabled: true,
    explorerEvidenceEnabled: true,
    zkProofEnabled: true,
    minDormancySeconds: 0n,
    minHistoricalBalance: 0n,
    maxRewardPerClaim: hre.ethers.parseEther("2000"),
    maxRewardPerEpoch: hre.ethers.parseEther("10000"),
    minConfidenceTier: 1,
  };
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "proposeZkCanary",
    reason: "it enables the retired v1 testnet verifier; mainnet uses SP1DormancyVerifierV2 only",
  });
  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY, signer);
  const verifier = await hre.ethers.getContractAt("SP1DormancyVerifier", VERIFIER, signer);
  const step = Number(process.env.STEP || "1");
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const btc = hre.ethers.encodeBytes32String("bitcoin");

  const targets = [VERIFIER, REGISTRY, REGISTRY];
  const values = [0n, 0n, 0n];
  const calldatas = [
    verifier.interface.encodeFunctionData("setMinThresholdBlocks", [btc, THRESHOLD]),
    registry.interface.encodeFunctionData("setZkRewardPerClaim", [btc, hre.ethers.parseEther(REWARD)]),
    registry.interface.encodeFunctionData("setClaimPolicy", [btc, policy()]),
  ];
  const description = `Enable SP1 zk dormancy canary on bitcoin: threshold ${THRESHOLD} blocks, ${REWARD} RESURGE per claim, zk policy on`;
  const descHash = hre.ethers.id(description);

  log(`signer ${signer.address}`);
  if (step === 1) {
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit: 800000 });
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
    const tx = await gov.castVoteWithReason(proposalId, 1, "SP1 zk canary on bitcoin (small window)");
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
      const tx = await gov.execute(targets, values, calldatas, descHash, { gasLimit: 500000 });
      await tx.wait();
      log(`executed ${tx.hash}`);
      log(`verifier minThreshold=${(await verifier.minThresholdBlocks(btc)).toString()}`);
      log(`zkReward=${hre.ethers.formatEther(await registry.zkRewardPerClaim(btc))}`);
      const p = await registry.claimPolicies(btc);
      log(`policy enabled=${p.enabled} zk=${p.zkProofEnabled} max=${hre.ethers.formatEther(p.maxRewardPerClaim)}`);
      return;
    }
    log(`state ${STATE[state]} — not ready`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
