/**
 * deployZkVerifierV2.js — deploy the checkpoint-anchored zk v2 verifier.
 *
 * This is a testnet-only, non-upgradeable deployment. It does NOT enable zk claims and does NOT
 * upgrade the registry/controller; those are separate governance steps after the BaaLS checkpoint
 * feed and a live proof are ready.
 *
 * Required:
 *   CONFIRM_DEPLOY=YES            explicit acknowledgment (prevents accidental spend)
 *
 * Optional:
 *   SP1_VERIFIER_ADDRESS          defaults to the canonical SP1 v3.0.0 Groth16 verifier below
 *                                 (chain 421614). The address is code-checked before deploy.
 *   ZK_PROGRAM_ID_V2              defaults to the recorded 0x003a5fbe...f986d6
 *   CHECKPOINT_SIGNER             EOA/EIP-1271 signer; if unset, the script stops after deploy
 *   ZK_MIN_THRESHOLD_BLOCKS       default 10 (canary)
 *   ZK_MAX_CHECKPOINT_AGE         default 3600 seconds (testnet)
 *   ZK_NONCE_LAG                  default 3
 *   ZK_VERIFIER_OWNER             default: the live timelock (Ownable2Step pending owner)
 *   AUTHORIZED_CALLER             defaults to the live DormancyRewardController
 *
 * Usage:
 *   CONFIRM_DEPLOY=YES CHECKPOINT_SIGNER=0x... \
 *     npx hardhat run scripts/deployZkVerifierV2.js --network arbitrumSepolia
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");

const DEFAULT_PROGRAM_ID_V2 =
  "0x003a5fbe608a3e35ca84ac4fe9a96043e3bc7e85e98d172ac9e86bc237f986d6";
const DEFAULT_CONTROLLER = "0x381866a63B43918B968ddF2F659abbe9c72919aB";
const DEFAULT_TIMELOCK = "0xe404D4A415b956804383b0252C56C4aC8Fd7792B";
// Succinct SP1 v3.0.0 Groth16 verifier on Arbitrum Sepolia (chain 421614). The retired v1
// verifier was deployed with a no-code address inherited from an earlier config; never use it.
const DEFAULT_SP1_VERIFIER_V3_GROTH16 = "0xE780809121774D06aD9B0EEeC620fF4B3913Ced1";
const BITCOIN = hre.ethers.encodeBytes32String("bitcoin");

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function main() {
  if (process.env.CONFIRM_DEPLOY !== "YES") {
    throw new Error("Refusing to deploy without CONFIRM_DEPLOY=YES");
  }

  const network = await hre.ethers.provider.getNetwork();
  if (isMainnetChainId(network.chainId)) {
    throw new Error(`Refusing to deploy the pre-audit zk v2 verifier on mainnet chainId ${network.chainId}`);
  }

  const [deployer] = await hre.ethers.getSigners();
  // Serialize configuration txs with explicit nonces; public RPCs can briefly return a stale
  // pending nonce right after a mined receipt.
  let nextNonce = 0;
  const sendNext = async (label, fn) => {
    const tx = await fn({ nonce: nextNonce });
    const receipt = await tx.wait();
    nextNonce += 1;
    await new Promise((r) => setTimeout(r, 1500));
    console.log(`${label}: tx ${receipt.hash}`);
    return receipt.hash;
  };
  const programId = process.env.ZK_PROGRAM_ID_V2 || DEFAULT_PROGRAM_ID_V2;
  const controller = hre.ethers.getAddress(process.env.AUTHORIZED_CALLER || DEFAULT_CONTROLLER);
  const timelock = hre.ethers.getAddress(process.env.ZK_VERIFIER_OWNER || DEFAULT_TIMELOCK);

  let sp1Verifier = process.env.SP1_VERIFIER_ADDRESS || DEFAULT_SP1_VERIFIER_V3_GROTH16;
  sp1Verifier = hre.ethers.getAddress(sp1Verifier);
  if ((await hre.ethers.provider.getCode(sp1Verifier)) === "0x") {
    throw new Error(`SP1 verifier ${sp1Verifier} has no code on chain ${network.chainId}`);
  }

  console.log(`Deployer:        ${deployer.address}`);
  console.log(`Hub chain:       ${network.chainId}`);
  console.log(`SP1 verifier:    ${sp1Verifier}`);
  console.log(`Program ID v2:   ${programId}`);
  console.log(`Controller:      ${controller}`);

  const Verifier = await hre.ethers.getContractFactory("SP1DormancyVerifierV2");
  const verifier = await Verifier.deploy(sp1Verifier, programId);
  await verifier.waitForDeployment();
  const address = await verifier.getAddress();
  const tx = verifier.deploymentTransaction();
  console.log(`SP1DormancyVerifierV2: ${address} (tx ${tx ? tx.hash : "?"})`);

  const minThreshold = BigInt(process.env.ZK_MIN_THRESHOLD_BLOCKS || "10");
  const maxAge = BigInt(process.env.ZK_MAX_CHECKPOINT_AGE || "3600");
  const nonceLag = BigInt(process.env.ZK_NONCE_LAG || "3");

  await new Promise((r) => setTimeout(r, 2000));
  nextNonce = await hre.ethers.provider.getTransactionCount(deployer.address, "latest");
  await sendNext("minThreshold", (o) => verifier.setMinThresholdBlocks(BITCOIN, minThreshold, o));
  await sendNext("maxCheckpointAge", (o) => verifier.setMaxCheckpointAge(maxAge, o));
  await sendNext("nonceLag", (o) => verifier.setNonceLag(nonceLag, o));
  await sendNext("authorize controller", (o) => verifier.setAuthorizedCaller(controller, true, o));
  console.log(`Configured bitcoin minThreshold=${minThreshold}, maxAge=${maxAge}, nonceLag=${nonceLag}`);

  const checkpointSigner = process.env.CHECKPOINT_SIGNER;
  if (checkpointSigner) {
    const signer = hre.ethers.getAddress(checkpointSigner);
    if (signer.toLowerCase() === deployer.address.toLowerCase()) {
      throw new Error("CHECKPOINT_SIGNER must be a separate key, not the deployer/submitter");
    }
    await sendNext("checkpoint signer", (o) => verifier.setCheckpointSigner(signer, o));
    console.log(`Checkpoint signer: ${signer}`);
  } else {
    console.warn("CHECKPOINT_SIGNER unset: verifier cannot accept proofs until it is set.");
  }

  // Ownable2Step: transfer to the timelock now; governance executes acceptOwnership().
  let ownershipTransferTx = null;
  if ((await verifier.owner()).toLowerCase() === deployer.address.toLowerCase()) {
    if (timelock.toLowerCase() === deployer.address.toLowerCase()) {
      throw new Error("Refusing to leave the deployer as verifier owner; set ZK_VERIFIER_OWNER to the timelock");
    }
    ownershipTransferTx = await sendNext("transfer ownership", (o) =>
      verifier.transferOwnership(timelock, o)
    );
    console.log(`Ownership pending -> timelock ${timelock} (tx ${ownershipTransferTx})`);
  }

  const manifest = {
    network: hre.network.name,
    chainId: Number(network.chainId),
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    sp1DormancyVerifierV2: address,
    deploymentTx: tx ? tx.hash : null,
    sp1Verifier,
    programIdV2: programId,
    bitcoinMinThresholdBlocks: minThreshold.toString(),
    maxCheckpointAge: maxAge.toString(),
    nonceLag: nonceLag.toString(),
    authorizedCaller: controller,
    checkpointSigner: checkpointSigner ? hre.ethers.getAddress(checkpointSigner) : null,
    pendingOwner: timelock,
    ownershipTransferTx,
    ownerAfterDeploy: await verifier.owner(),
    notes:
      "Non-upgradeable testnet deployment. Ownership handoff requires timelock.acceptOwnership through governance. zk remains off until the registry/controller upgrade, zkProofVersion=2, and the canary policy are set.",
  };
  const outDir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `zk-verifier-v2-${Date.now()}.json`);
  fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2));
  console.log(`Manifest: ${outFile}`);

  console.log("\nNext steps (not performed by this script):");
  console.log(`1. Governance must call acceptOwnership on the V2 verifier so the timelock (${timelock}) becomes owner.`);
  console.log("2. Run scripts/rolloutZkV2.js STEP=deploy/propose/vote/queue/execute to upgrade the registry/controller, wire the distributor, set zkProofVersion(bitcoin)=2 and accept V2 ownership.");
  console.log("3. Run scripts/proposeZkCanaryV2.js to enable the 10-block canary policy (zkProofEnabled=true, minDormancySeconds=0).");
  console.log("4. Keep 262,800/2,628,000 blocked until the challenge/independent-indexer and audit gates in docs/mainnet-readiness.md pass.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
