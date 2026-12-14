/**
 * proposeZkCanaryV2.js — enable the bounded 10-block zk v2 canary on bitcoin.
 *
 * Prerequisites:
 *   - rolloutZkV2.js executed: registry/controller upgraded, distributor verifier points at V2,
 *     zkProofVersion(bitcoin)=2, zkRewardPerClaim(bitcoin)=500, V2 ownership accepted by timelock.
 *
 * Actions (single governance proposal):
 *   1. LegacyClaimRegistry.setZkRewardPerClaim(bitcoin, 500e18) (idempotent pin)
 *   2. LegacyClaimRegistry.setClaimPolicy(bitcoin, policy with zkProofEnabled=true,
 *      minDormancySeconds=0 and the existing testnet caps)
 *
 * This is the testnet canary only. Never raise the threshold above 10 on this proposal; production
 * thresholds need the gates in docs/mainnet-readiness.md.
 *
 * Steps: STEP=propose|vote|queue|execute. Env: PROPOSAL_ID, GOVERNANCE_ADDRESS, REGISTRY_ADDRESS.
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const REGISTRY = process.env.REGISTRY_ADDRESS || "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E";
const REWARD = hre.ethers.parseEther("500");
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[zk-v2-canary] ${m}`);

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
  if (isMainnetChainId(network.chainId)) {
    throw new Error("Refusing mainnet: this enables only the testnet 10-block canary");
  }
  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY, signer);
  const btc = hre.ethers.encodeBytes32String("bitcoin");
  const step = process.env.STEP || "propose";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "1500000");

  const targets = [REGISTRY, REGISTRY];
  const values = [0n, 0n];
  const calldatas = [
    registry.interface.encodeFunctionData("setZkRewardPerClaim", [btc, REWARD]),
    registry.interface.encodeFunctionData("setClaimPolicy", [btc, policy()]),
  ];
  const description =
    "Enable zk v2 bitcoin canary: 10-block threshold, 500 RESURGE fixed bounty, zkProofEnabled=true, minDormancySeconds=0";
  const descHash = hre.ethers.id(description);
  log(`signer ${signer.address} step ${step}`);

  if (step === "propose") {
    if (Number(await registry.zkProofVersion(btc)) !== 2) {
      throw new Error("zkProofVersion(bitcoin) must be 2 before enabling the v2 canary");
    }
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
    const tx = await gov.castVoteWithReason(proposalId, 1, "Enable bounded zk v2 canary on bitcoin", { gasLimit });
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
    const p = await registry.claimPolicies(btc);
    log(`zkProofEnabled=${p.zkProofEnabled} minDormancySeconds=${p.minDormancySeconds} maxRewardPerClaim=${hre.ethers.formatEther(p.maxRewardPerClaim)} maxRewardPerEpoch=${hre.ethers.formatEther(p.maxRewardPerEpoch)}`);
    log(`zkProofVersion=${await registry.zkProofVersion(btc)} zkRewardPerClaim=${hre.ethers.formatEther(await registry.zkRewardPerClaim(btc))}`);
    if (!p.zkProofEnabled || p.minDormancySeconds !== 0n) throw new Error("canary policy verification failed");
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
