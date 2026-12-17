// LEGACY v4 script: addresses/flow are from the retired v4 hub.
// Do not run against the fresh 2026-12-13 hub without reviewing docs/testnet.md.
const hre = require("hardhat");

const GOVERNANCE_ADDRESS  = "0xfb6dD507a5a8e49b49C15CB851A488DB957c269B"; // Governor
const REGISTRY_ADDRESS    = "0xa7FacCdA878b7C25e445f239d44411E33dDf2D3F"; // LegacyClaimRegistry Proxy

const STATE_NAMES = ["Pending","Active","Canceled","Defeated","Succeeded","Queued","Expired","Executed"];

function log(msg) { console.log(`[${new Date().toISOString().slice(0,19).replace("T"," ")}] ${msg}`); }

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const step = parseInt(process.env.STEP || "1");
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  log(`Signer: ${signer.address}  Step: ${step}`);

  const governance = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE_ADDRESS, signer);
  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY_ADDRESS, signer);

  const btcChainId = hre.ethers.encodeBytes32String("bitcoin");
  const dogeChainId = hre.ethers.encodeBytes32String("dogecoin");

  // Struct 1: Default ClaimPolicy
  const defaultPolicy = {
    enabled: true,
    transferToVaultEnabled: true,
    burnProofEnabled: true,
    lockProofEnabled: true,
    signatureProofEnabled: true,
    rpcEvidenceEnabled: true,
    explorerEvidenceEnabled: true,
    zkProofEnabled: false, // claim type 8 (zk dormancy bounty) is retired
    minDormancySeconds: 0n,
    minHistoricalBalance: 0n,
    maxRewardPerClaim: hre.ethers.parseEther("1000000"), // 1M RESURGE
    maxRewardPerEpoch: hre.ethers.parseEther("10000000"), // 10M RESURGE
    minConfidenceTier: 1
  };

  // Struct 2: Campaign 1
  const campaign1 = {
    id: 1n,
    active: true,
    startTime: 0n, // Already started
    endTime: 1893456000n, // Year 2030
    maxTotalRewards: hre.ethers.parseEther("50000000"), // 50M RESURGE
    rewardsMinted: 0n
  };

  const DORMANCY_ORACLE_ROLE = await registry.DORMANCY_ORACLE_ROLE();
  const ORACLE_ADDRESS = process.env.ORACLE_ADDRESS || "0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc"; // rotated key; never the exposed 0x2016…a447

  // Build the list of proposal actions
  const calldatas = [
    registry.interface.encodeFunctionData("setDefaultPolicy", [defaultPolicy]),
    registry.interface.encodeFunctionData("setVaultAddress", [btcChainId, "tb1qj80x5fspw34d28px8szx7d0spw34d28p999999"]),
    registry.interface.encodeFunctionData("setBurnAddress", [btcChainId, "1111111111111111111114oLvT2"]),
    registry.interface.encodeFunctionData("setVaultAddress", [dogeChainId, "ndogeVaultAddressPlaceholder999999"]),
    registry.interface.encodeFunctionData("setBurnAddress", [dogeChainId, "D111111111111111111111111111115zD4T"]),
    registry.interface.encodeFunctionData("setCampaign", [1n, campaign1]),
    registry.interface.encodeFunctionData("grantRole", [DORMANCY_ORACLE_ROLE, ORACLE_ADDRESS])
  ];

  const targets = Array(calldatas.length).fill(REGISTRY_ADDRESS);
  const values = Array(calldatas.length).fill(0n);
  const description = "Configure default claim policy, campaigns, addresses, and grant DORMANCY_ORACLE_ROLE on LegacyClaimRegistry (Phase 15 LACE)";
  const descHash = hre.ethers.id(description);

  if (step === 1) {
    const token = await hre.ethers.getContractAt("ResurgeToken", await governance.token());
    const clock = await token.clock();
    const votes = await governance.getVotes(signer.address, clock - 1n).catch(() => 0n);
    const thresh = await governance.proposalThreshold();
    log(`Votes: ${hre.ethers.formatEther(votes)} / threshold ${hre.ethers.formatEther(thresh)}`);
    if (votes < thresh) throw new Error("Insufficient votes — delegate RESURGE first");

    log("Proposing LegacyClaimRegistry configuration actions (with oracle role grant)...");
    const estimatedGas = await governance.propose.estimateGas(targets, values, calldatas, description).catch(e => {
      log(`Gas estimation failed: ${e.message}`);
      return 1500000n;
    });
    log(`Estimated gas: ${estimatedGas.toString()}`);
    const tx = await governance.propose(targets, values, calldatas, description, { gasLimit: (estimatedGas * 12n) / 10n });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map(l => { try { return governance.interface.parseLog(l); } catch {} })
      .find(e => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated event not found");
    log(`Proposal ID: ${ev.args[0]}`);
    log(`Tx: ${receipt.hash}`);
    log(`\nWait for Active (~2 blocks), then run:`);
    log(`  STEP=2 PROPOSAL_ID=${ev.args[0]} npx hardhat run scripts/proposeLaceConfig.js --network arbitrumSepolia`);

  } else if (step === 2) {
    if (!proposalId) throw new Error("Set PROPOSAL_ID env var");
    const s = Number(await governance.state(proposalId));
    log(`State: ${STATE_NAMES[s]} (${s})`);
    if (s !== 1) { log("Not Active yet — wait and retry"); return; }
    const hasVoted = await governance.hasVoted(proposalId, signer.address);
    if (hasVoted) { log("Already voted — run STEP=3 after voting period ends (~50 blocks)"); return; }
    log("Casting vote For...");
    const tx = await governance.castVoteWithReason(proposalId, 1, "Configure claim registry policies, campaigns, addresses, and oracle role");
    const receipt = await tx.wait();
    log(`Vote tx: ${receipt.hash}`);
    log(`\nWait for Succeeded (~50 blocks), then run:`);
    log(`  STEP=3 PROPOSAL_ID=${proposalId} npx hardhat run scripts/proposeLaceConfig.js --network arbitrumSepolia`);

  } else if (step === 3) {
    if (!proposalId) throw new Error("Set PROPOSAL_ID env var");
    const s = Number(await governance.state(proposalId));
    log(`State: ${STATE_NAMES[s]} (${s})`);

    if (s === 4) { // Succeeded → queue
      log("Queueing in timelock...");
      await (await governance.queue(targets, values, calldatas, descHash)).wait();
      log("Queued. Timelock delay: 3600s (1 hour). Come back in an hour to execute.");
      return;
    }
    if (s === 5) { // Queued → try execute
      log("Executing...");
      const tx = await governance.execute(targets, values, calldatas, descHash);
      const receipt = await tx.wait();
      log(`Executed! tx: ${receipt.hash}`);
      log("✅ LegacyClaimRegistry configured and role granted successfully!");
      return;
    }
    if (s === 7) { log("Already executed."); return; }
    log(`State ${STATE_NAMES[s]} — not ready (need Succeeded=4 to queue, or Queued=5 to execute)`);
  }
}

main().catch(err => { log(`ERROR: ${err.message}`); process.exit(1); });
