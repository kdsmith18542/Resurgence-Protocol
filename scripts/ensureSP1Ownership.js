// Ensures SP1DormancyVerifier ownership ends up with the timelock — automatically when keys exist.
//
// Modes:
//   Check + auto-transfer (default):
//     npx hardhat run scripts/ensureSP1Ownership.js --network arbitrumSepolia
//   Check-only (CI gate, never sends tx):
//     CHECK_ONLY=1 npx hardhat run scripts/ensureSP1Ownership.js --network arbitrumSepolia
//
// Address resolution (first hit wins):
//   SP1 verifier: $SP1_DORMANCY_VERIFIER > deployments/contracts/sp1-verifier.json > frontend/.env.local
//   Timelock:     $TIMELOCK_ADDRESS > $NEXT_PUBLIC_ARBITRUM_SEPOLIA_TIMELOCK_ADDRESS > hub default 0xf412...
//
// Behaviour:
//   owner == timelock            -> OK, exit 0 (complete)
//   pendingOwner == timelock     -> transfer initiated, needs timelock acceptOwnership via governance, exit 0
//   owner == signer (has key)    -> sends transferOwnership(timelock), exit 0 (accept still via governance)
//   no keys / read-only signer   -> SKIP with clear message, exit 0 (CHECK_ONLY=1 exits 1 if incomplete)
//   owner == stranger            -> WARN, exit 1 in CHECK_ONLY, else exit 0
//
// Safe by construction: Ownable2Step.transferOwnership only sets pendingOwner —
// control moves ONLY after the timelock itself calls acceptOwnership through governance.
// Running this without keys never sends anything.

const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

// Hub timelock on Arbitrum Sepolia (matches frontend/.env.local + checkGovTimelock.js TIMELOCK_B).
const HUB_TIMELOCK_DEFAULT = "0xf412aD48e83a2537f017b0CbeA5A990CCEA9cE87";

function resolveVerifier() {
  if (process.env.SP1_DORMANCY_VERIFIER) return process.env.SP1_DORMANCY_VERIFIER;
  const recordPath = path.join(__dirname, "../deployments/contracts/sp1-verifier.json");
  if (fs.existsSync(recordPath)) {
    const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    if (record.sp1_dormancy_verifier) return record.sp1_dormancy_verifier;
  }
  // Fall back to frontend env (deployed v4 address).
  const envPaths = [
    path.join(__dirname, "../frontend/.env.local"),
    path.join(__dirname, "../frontend/.env"),
  ];
  for (const p of envPaths) {
    if (!fs.existsSync(p)) continue;
    const m = fs.readFileSync(p, "utf8").match(/NEXT_PUBLIC_SP1_DORMANCY_VERIFIER_ADDRESS=(0x[0-9a-fA-F]{40})/);
    if (m) return m[1];
  }
  throw new Error("Cannot resolve SP1DormancyVerifier: set SP1_DORMANCY_VERIFIER or run deploySP1DormancyVerifier.js first.");
}

function resolveTimelock() {
  return (
    process.env.TIMELOCK_ADDRESS ||
    process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_TIMELOCK_ADDRESS ||
    process.env.NEXT_PUBLIC_TIMELOCK_ADDRESS ||
    HUB_TIMELOCK_DEFAULT
  );
}

async function main() {
  const CHECK_ONLY = process.env.CHECK_ONLY === "1";
  const verifierAddr = resolveVerifier();
  const timelockAddr = resolveTimelock();
  console.log(`SP1DormancyVerifier: ${verifierAddr}`);
  console.log(`Timelock:            ${timelockAddr}`);
  console.log(`Mode:                ${CHECK_ONLY ? "CHECK_ONLY (no tx)" : "check + auto-transfer"}`);

  const signers = await hre.ethers.getSigners().catch(() => []);
  const signer = signers[0];
  const provider = hre.ethers.provider;
  const verifier = await hre.ethers.getContractAt("SP1DormancyVerifier", verifierAddr, signer || provider);

  const owner = await verifier.owner();
  let pending = null;
  try {
    pending = await verifier.pendingOwner();
  } catch (_) {
    // Ownable (non-2-step) fallback — shouldn't happen post-fix, but handle it.
  }
  console.log(`owner:               ${owner}`);
  if (pending) console.log(`pendingOwner:        ${pending}`);
  if (signer) console.log(`signer:              ${signer.address}`);

  const eq = (a, b) => a && b && a.toLowerCase() === b.toLowerCase();

  if (eq(owner, timelockAddr)) {
    console.log("OK: timelock is owner — SP1 ownership complete.");
    return;
  }
  if (pending && eq(pending, timelockAddr)) {
    console.log("PENDING: transferOwnership(timelock) already sent.");
    console.log("Next: timelock must call acceptOwnership() via governance proposal, then re-run this script to verify.");
    if (CHECK_ONLY) process.exitCode = 1;
    return;
  }
  if (!signer || eq(signer.address, "0x0000000000000000000000000000000000000000")) {
    console.log("SKIP: no signing key available — cannot transfer. Set DEPLOYER private key in hardhat config to auto-transfer when possible.");
    if (CHECK_ONLY) process.exitCode = 1;
    return;
  }
  if (eq(owner, signer.address)) {
    if (CHECK_ONLY) {
      console.log("INCOMPLETE: signer is owner but CHECK_ONLY=1 — would send transferOwnership(timelock).");
      process.exitCode = 1;
      return;
    }
    console.log(`Sending transferOwnership(${timelockAddr}) from ${signer.address}...`);
    const tx = await verifier.transferOwnership(timelockAddr);
    console.log(`  tx: ${tx.hash} (pendingOwner -> timelock; control moves only after timelock acceptOwnership via governance)`);
    await tx.wait();
    console.log("Sent. Next: propose timelock acceptOwnership() through governance, then re-run to verify owner == timelock.");
    return;
  }
  console.log(`WARN: owner ${owner} is neither timelock nor signer — manual review needed.`);
  if (CHECK_ONLY) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
