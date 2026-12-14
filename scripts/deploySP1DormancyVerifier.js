// LEGACY: deploys the retired v1 SP1DormancyVerifier. New deployments must use
// scripts/deployZkVerifierV2.js. Kept for historical reproducibility and tests.
// Run AFTER building chrononode-zkvm-program ELF.
//
// Usage:
//   npx hardhat run scripts/deploySP1DormancyVerifier.js --network arbitrumSepolia
//
// Then run proposeSP1VerifierUpdate.js to wire it into RewardDistributor via governance.

const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

// Canonical Succinct Labs SP1 v3.0.0 Groth16 on-chain verifier (Arbitrum Sepolia, chain 421614).
// The earlier value 0x3e7f60a7…4802 had no code on this chain; see scripts/fixZkV2Sp1Verifier.js.
const SUCCINCT_SP1_VERIFIER = "0xE780809121774D06aD9B0EEeC620fF4B3913Ced1";

// SHA256 of chrononode-zkvm-program ELF (run: sha256sum <elf path>)
// Computed from: crates/chrononode-zkvm-program/target/elf-compilation/riscv64im-succinct-zkvm-elf/release/chrononode-zkvm-program
const DORMANCY_PROGRAM_ID = "0xa7ca8ec44643aba02c153bf81ef85aa01a6f44ce064726c6b7a66393beb734a6";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log(`Deployer: ${deployer.address}`);

  const network = await ethers.provider.getNetwork();
  console.log(`Network: ${network.name} (chainId ${network.chainId})`);

  console.log(`\nDeploying SP1DormancyVerifier...`);
  console.log(`  sp1Verifier (Succinct): ${SUCCINCT_SP1_VERIFIER}`);
  console.log(`  dormancyProgramId:      ${DORMANCY_PROGRAM_ID}`);

  const SP1DormancyVerifier = await ethers.getContractFactory("SP1DormancyVerifier");
  const verifier = await SP1DormancyVerifier.deploy(SUCCINCT_SP1_VERIFIER, DORMANCY_PROGRAM_ID);
  await verifier.waitForDeployment();
  const verifierAddress = await verifier.getAddress();

  console.log(`\nSP1DormancyVerifier deployed at: ${verifierAddress}`);

  // Verify storage is set correctly
  const storedVerifier = await verifier.sp1Verifier();
  const storedProgramId = await verifier.dormancyProgramId();
  console.log(`  sp1Verifier stored:      ${storedVerifier}`);
  console.log(`  dormancyProgramId stored: ${storedProgramId}`);
  console.log(`  owner:                   ${await verifier.owner()}`);

  // Save to deploy/contracts/sp1-verifier.json
  const deploymentsDir = path.join(__dirname, "../deployments");
  const contractsDir = path.join(deploymentsDir, "contracts");
  if (!fs.existsSync(contractsDir)) fs.mkdirSync(contractsDir, { recursive: true });

  const record = {
    network: network.name,
    chainId: Number(network.chainId),
    succinct_sp1_verifier: SUCCINCT_SP1_VERIFIER,
    sp1_dormancy_verifier: verifierAddress,
    dormancy_program_id: DORMANCY_PROGRAM_ID,
    deployed_by: deployer.address,
    deployed_at: new Date().toISOString(),
  };
  const outPath = path.join(contractsDir, "sp1-verifier.json");
  fs.writeFileSync(outPath, JSON.stringify(record, null, 2));
  console.log(`\nSaved deployment record to: ${outPath}`);

  // Auto-transfer ownership to timelock when possible (Ownable2Step: safe, needs timelock accept).
  // Skips cleanly when no TIMELOCK_ADDRESS is set — rerun scripts/ensureSP1Ownership.js once keys exist.
  const TIMELOCK = process.env.TIMELOCK_ADDRESS || "0xf412aD48e83a2537f017b0CbeA5A990CCEA9cE87";
  if (TIMELOCK) {
    const currentOwner = await verifier.owner();
    if (currentOwner.toLowerCase() === TIMELOCK.toLowerCase()) {
      console.log(`  owner already timelock (${TIMELOCK}) — nothing to do.`);
    } else if (currentOwner.toLowerCase() === deployer.address.toLowerCase()) {
      console.log(`\nTransferring ownership to timelock ${TIMELOCK}...`);
      const tx = await verifier.transferOwnership(TIMELOCK);
      console.log(`  transferOwnership tx: ${tx.hash}`);
      await tx.wait();
      console.log(`  pendingOwner -> timelock. Timelock must call acceptOwnership() via governance.`);
      record.pending_owner = TIMELOCK;
      record.ownership_transfer_tx = tx.hash;
      fs.writeFileSync(outPath, JSON.stringify(record, null, 2));
    } else {
      console.log(`  owner is ${currentOwner} (neither deployer nor timelock) — run scripts/ensureSP1Ownership.js to review.`);
    }
  }

  console.log(`
Next steps:
  1. Timelock calls acceptOwnership() via governance, then verify:
     npx hardhat run scripts/ensureSP1Ownership.js --network arbitrumSepolia
  2. Wire into RewardDistributor via governance:
     SP1_DORMANCY_VERIFIER=${verifierAddress} npx hardhat run scripts/proposeSP1VerifierUpdate.js --network arbitrumSepolia
`);
}

main().catch((e) => { console.error(e); process.exit(1); });
