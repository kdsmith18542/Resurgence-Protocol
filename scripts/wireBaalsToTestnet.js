/**
 * wireBaalsToTestnet.js — configure the fresh LegacyClaimRegistry for BaaLS.
 *
 * Grants DORMANCY_ORACLE_ROLE to the BaaLS EVM submitter and sets conservative testnet
 * claim limits. ZK claims stay disabled; only the attested/evidence paths are opened.
 *
 * Usage:
 *   STEP=1 GOVERNANCE_ADDRESS=... REGISTRY_ADDRESS=... CONTROLLER_ADDRESS=... \
 *     BAALS_ORACLE_ADDRESS=... npx hardhat run scripts/wireBaalsToTestnet.js --network arbitrumSepolia
 */

const hre = require("hardhat");

const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[baals-wire] ${m}`);
const env = (n) => {
  const v = process.env[n];
  if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`${n} must be an address`);
  return hre.ethers.getAddress(v);
};

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const governanceAddress = env("GOVERNANCE_ADDRESS");
  const registryAddress = env("REGISTRY_ADDRESS");
  const controllerAddress = env("CONTROLLER_ADDRESS");
  const oracleAddress = env("BAALS_ORACLE_ADDRESS");
  const step = Number(process.env.STEP || "1");
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  const governance = await hre.ethers.getContractAt("ResurgenceGovernance", governanceAddress, signer);
  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", registryAddress, signer);
  const controller = await hre.ethers.getContractAt("DormancyRewardController", controllerAddress, signer);

  const policy = {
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
    maxRewardPerClaim: hre.ethers.parseEther("10000"),
    maxRewardPerEpoch: hre.ethers.parseEther("50000"),
    minConfidenceTier: 1,
  };
  const btc = hre.ethers.encodeBytes32String("bitcoin");
  const doge = hre.ethers.encodeBytes32String("dogecoin");
  const role = await registry.DORMANCY_ORACLE_ROLE();

  const targets = [];
  const values = [];
  const calldatas = [];
  const push = (target, calldata) => { targets.push(target); values.push(0n); calldatas.push(calldata); };

  push(registryAddress, registry.interface.encodeFunctionData("grantRole", [role, oracleAddress]));
  push(registryAddress, registry.interface.encodeFunctionData("setDefaultPolicy", [policy]));
  push(registryAddress, registry.interface.encodeFunctionData("setVaultAddress", [btc, "tb1qj80x5fspw34d28px8szx7d0spw34d28p999999"]));
  push(registryAddress, registry.interface.encodeFunctionData("setBurnAddress", [btc, "1111111111111111111114oLvT2"]));
  push(registryAddress, registry.interface.encodeFunctionData("setVaultAddress", [doge, "ndogeVaultAddressPlaceholder999999"]));
  push(registryAddress, registry.interface.encodeFunctionData("setBurnAddress", [doge, "D111111111111111111111111111115zD4T"]));
  push(controllerAddress, controller.interface.encodeFunctionData("setEpochDuration", [86400n]));
  push(controllerAddress, controller.interface.encodeFunctionData("setMaxRewardPerWalletPerEpoch", [hre.ethers.parseEther("10000")]));
  push(controllerAddress, controller.interface.encodeFunctionData("setMaxRewardPerChainPerEpoch", [hre.ethers.parseEther("20000")]));
  push(controllerAddress, controller.interface.encodeFunctionData("setMaxRewardGlobalPerEpoch", [hre.ethers.parseEther("50000")]));

  const description = [
    "Configure fresh LegacyClaimRegistry for BaaLS",
    "",
    `Oracle: ${oracleAddress}`,
    "Enable attested/evidence claim paths with a 10k per-claim / 50k per-epoch token limit.",
    "ZK claims stay disabled until the ChronoNode public-values fix lands.",
  ].join("\n");
  const descHash = hre.ethers.id(description);

  if (step === 1) {
    const tx = await governance.propose(targets, values, calldatas, description, { gasLimit: 1500000 });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => { try { return governance.interface.parseLog(l); } catch { return null; } })
      .find((e) => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`proposal ${ev.args[0]}`);
    return;
  }
  if (!proposalId) throw new Error("PROPOSAL_ID required");
  let state = Number(await governance.state(proposalId));
  log(`state ${STATE[state]}`);
  if (step === 2) {
    if (state !== 1) { log("not Active; retry"); return; }
    if (await governance.hasVoted(proposalId, signer.address)) { log("already voted"); return; }
    const tx = await governance.castVoteWithReason(proposalId, 1, "Wire BaaLS to fresh claim registry");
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
      const tx = await governance.execute(targets, values, calldatas, descHash, { gasLimit: 1800000 });
      await tx.wait();
      log(`executed ${tx.hash}`);
      log(`oracle role: ${await registry.hasRole(role, oracleAddress)}`);
      log(`default policy enabled: ${(await registry.defaultPolicy()).enabled}`);
      return;
    }
    log(`state ${STATE[state]} — not ready`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
