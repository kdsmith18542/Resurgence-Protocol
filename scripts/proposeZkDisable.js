/**
 * proposeZkDisable.js — switch the zk claim type off for every chain that has it on.
 *
 * Why: the zk dormancy bounty (claim type 8) was removed from the contracts on 2026-12-17.
 * Deployments still running the older code keep it reachable until a governance upgrade lands.
 * This proposal turns the policy flag off in the meantime; after the upgrade the code refuses
 * claim type 8 whatever the flag says.
 *
 * Reads each chain's live policy and re-sets it with only `zkProofEnabled` changed, so caps and
 * the other claim types are untouched.
 *
 * Steps: STEP=0 dry run (default), 1 propose, 2 vote, 3 queue, then 3 again to execute.
 * Env: GOVERNANCE_ADDRESS, REGISTRY_ADDRESS, CHAINS (comma list, default bitcoin,dogecoin), PROPOSAL_ID.
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[zk-disable] ${m}`);

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const REGISTRY = process.env.REGISTRY_ADDRESS || "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E";
const CHAINS = (process.env.CHAINS || "bitcoin,dogecoin").split(",").map((c) => c.trim()).filter(Boolean);
const FIELDS = [
  "enabled", "transferToVaultEnabled", "burnProofEnabled", "lockProofEnabled", "signatureProofEnabled",
  "rpcEvidenceEnabled", "explorerEvidenceEnabled", "zkProofEnabled", "minDormancySeconds",
  "minHistoricalBalance", "maxRewardPerClaim", "maxRewardPerEpoch", "minConfidenceTier",
];

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "proposeZkDisable",
    reason: "it switches off a testnet-only claim type; mainnet ships without the zk dormancy bounty",
  });
  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY, signer);
  const step = Number(process.env.STEP || "0");

  const targets = [];
  const calldatas = [];
  const touched = [];
  for (const chain of CHAINS) {
    const id = hre.ethers.encodeBytes32String(chain);
    const live = await registry.claimPolicies(id);
    const p = Object.fromEntries(FIELDS.map((f) => [f, live[f]]));
    log(`${chain}: enabled=${p.enabled} zk=${p.zkProofEnabled} maxClaim=${hre.ethers.formatEther(p.maxRewardPerClaim)} maxEpoch=${hre.ethers.formatEther(p.maxRewardPerEpoch)}`);
    if (!p.zkProofEnabled) continue;
    p.zkProofEnabled = false;
    targets.push(REGISTRY);
    calldatas.push(registry.interface.encodeFunctionData("setClaimPolicy", [id, p]));
    touched.push(chain);
  }
  const values = targets.map(() => 0n);
  // The description must be identical at every step, so it is built from the fixed chain list,
  // not from which chains still have zk on (that changes after execution).
  const description = `Disable zk dormancy claims (${CHAINS.join(", ")}) until the SP1 guest is anchored to real chain data`;
  const descHash = hre.ethers.id(description);

  log(`signer ${signer.address}`);
  if (step === 0) {
    log(touched.length ? `would set zkProofEnabled=false on: ${touched.join(", ")}` : "nothing to do: zk already off");
    return;
  }
  if (step === 1) {
    if (touched.length === 0) return log("nothing to do: zk already off");
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit: 800000 });
    const receipt = await tx.wait();
    const ev = receipt.logs.map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`proposal ${ev.args[0]}`);
    log(`tx ${receipt.hash}`);
    return;
  }
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  if (!proposalId) throw new Error("PROPOSAL_ID required");
  const state = Number(await gov.state(proposalId));
  log(`state ${STATE[state]}`);
  if (step === 2) {
    if (state !== 1) return log("not Active");
    if (await gov.hasVoted(proposalId, signer.address)) return log("already voted");
    const tx = await gov.castVoteWithReason(proposalId, 1, "zk path off until the guest is anchored");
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
      for (const chain of CHAINS) {
        const p = await registry.claimPolicies(hre.ethers.encodeBytes32String(chain));
        log(`${chain}: enabled=${p.enabled} zk=${p.zkProofEnabled}`);
      }
      return;
    }
    log(`state ${STATE[state]} — not ready`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
