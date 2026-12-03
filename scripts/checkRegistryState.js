const hre = require("hardhat");

async function main() {
  const REGISTRY_ADDRESS = "0xa7FacCdA878b7C25e445f239d44411E33dDf2D3F";
  console.log("Checking LegacyClaimRegistry state at:", REGISTRY_ADDRESS);

  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY_ADDRESS);

  const btcChainId = hre.ethers.encodeBytes32String("bitcoin");
  const dogeChainId = hre.ethers.encodeBytes32String("dogecoin");

  console.log("BTC Chain ID bytes32:", btcChainId);
  console.log("DOGE Chain ID bytes32:", dogeChainId);

  const btcVault = await registry.vaultAddresses(btcChainId);
  const btcBurn = await registry.burnAddresses(btcChainId);
  const dogeVault = await registry.vaultAddresses(dogeChainId);
  const dogeBurn = await registry.burnAddresses(dogeChainId);

  console.log("\n--- Vault & Burn Addresses ---");
  console.log("BTC Vault:", btcVault || "(not set)");
  console.log("BTC Burn :", btcBurn || "(not set)");
  console.log("DOGE Vault:", dogeVault || "(not set)");
  console.log("DOGE Burn :", dogeBurn || "(not set)");

  console.log("\n--- Campaigns ---");
  // Let's check campaigns 0, 1, 2
  for (let i = 0; i <= 2; i++) {
    const campaign = await registry.campaigns(i);
    console.log(`Campaign ${i}: id=${campaign.id.toString()}, active=${campaign.active}, startTime=${campaign.startTime.toString()}, endTime=${campaign.endTime.toString()}, maxTotalRewards=${hre.ethers.formatEther(campaign.maxTotalRewards)}, rewardsMinted=${hre.ethers.formatEther(campaign.rewardsMinted)}`);
  }

  console.log("\n--- Policies ---");
  const defaultPolicy = await registry.defaultPolicy();
  console.log("Default Policy:");
  console.log(`  enabled: ${defaultPolicy.enabled}`);
  console.log(`  transferToVaultEnabled: ${defaultPolicy.transferToVaultEnabled}`);
  console.log(`  burnProofEnabled: ${defaultPolicy.burnProofEnabled}`);
  console.log(`  lockProofEnabled: ${defaultPolicy.lockProofEnabled}`);
  console.log(`  signatureProofEnabled: ${defaultPolicy.signatureProofEnabled}`);
  console.log(`  rpcEvidenceEnabled: ${defaultPolicy.rpcEvidenceEnabled}`);
  console.log(`  explorerEvidenceEnabled: ${defaultPolicy.explorerEvidenceEnabled}`);
  console.log(`  zkProofEnabled: ${defaultPolicy.zkProofEnabled}`);
  console.log(`  minDormancySeconds: ${defaultPolicy.minDormancySeconds.toString()}`);
  console.log(`  minHistoricalBalance: ${defaultPolicy.minHistoricalBalance.toString()}`);
  console.log(`  maxRewardPerClaim: ${hre.ethers.formatEther(defaultPolicy.maxRewardPerClaim)}`);
  console.log(`  maxRewardPerEpoch: ${hre.ethers.formatEther(defaultPolicy.maxRewardPerEpoch)}`);
  console.log(`  minConfidenceTier: ${defaultPolicy.minConfidenceTier}`);

  const btcPolicy = await registry.claimPolicies(btcChainId);
  console.log("BTC Custom Policy enabled:", btcPolicy.enabled);
  const dogePolicy = await registry.claimPolicies(dogeChainId);
  console.log("DOGE Custom Policy enabled:", dogePolicy.enabled);
}

main().catch(console.error);
