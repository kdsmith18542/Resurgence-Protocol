/**
 * rolloutZkV2.js — guarded governance rollout for the checkpoint-anchored zk v2 path.
 *
 * Prerequisites:
 *   1. Deploy SP1DormancyVerifierV2 with scripts/deployZkVerifierV2.js (writes
 *      deployments/zk-verifier-v2-*.json and transfers pending ownership to the timelock).
 *   2. Deploy the current LegacyClaimRegistry and DormancyRewardController implementations with
 *      STEP=deploy.
 *
 * The single governance batch:
 *   - upgrades LegacyClaimRegistry and DormancyRewardController proxies
 *   - points RewardDistributor.sp1DormancyVerifier at the V2 verifier
 *   - pins zkProofVersion(bitcoin)=2 and zkRewardPerClaim(bitcoin)=500
 *   - executes acceptOwnership() on the V2 verifier from the timelock
 *
 * It does NOT enable zkProofEnabled; the canary policy is a separate proposal after the
 * upgrade reads back cleanly.
 *
 * Steps:
 *   STEP=deploy   deploy implementations and write deployments/zk-v2-rollout.json
 *   STEP=propose  create the governance proposal
 *   STEP=vote     cast the signer's FOR vote
 *   STEP=queue    queue the Succeeded proposal
 *   STEP=execute  execute after the 60s timelock delay and verify every read-back
 *
 * Env: STEP, PROPOSAL_ID, ZK_VERIFIER_V2, ROLLOUT_MANIFEST, GAS_LIMIT.
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");

const GOVERNANCE = "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const TIMELOCK = "0xe404D4A415b956804383b0252C56C4aC8Fd7792B";
const REGISTRY = "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E";
const CONTROLLER = "0x381866a63B43918B968ddF2F659abbe9c72919aB";
const DISTRIBUTOR = "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8";
const REGISTRY_IMPL = "0x8c2A1678c8C5EB32700A9BcaACaE39acEE4C442A";
const CONTROLLER_IMPL = "0x299C4cfF0925351DA475Bbb30D5eF280B6738be9";
const BITCOIN = hre.ethers.encodeBytes32String("bitcoin");
const CANARY_REWARD = hre.ethers.parseEther("500");
const MANIFEST = process.env.ROLLOUT_MANIFEST || "deployments/zk-v2-rollout.json";
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[zk-v2-rollout] ${m}`);

function manifestPath() {
  return path.join(__dirname, "..", MANIFEST);
}

function loadManifest() {
  if (!fs.existsSync(manifestPath())) throw new Error(`missing ${MANIFEST}; run STEP=deploy`);
  return JSON.parse(fs.readFileSync(manifestPath(), "utf8"));
}

function latestVerifierManifest() {
  const dir = path.join(__dirname, "..", "deployments");
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^zk-verifier-v2-.*\.json$/.test(f))
    .sort();
  if (!files.length) throw new Error("no deployments/zk-verifier-v2-*.json; deploy V2 verifier first");
  return JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8"));
}

async function deploy() {
  const network = await hre.ethers.provider.getNetwork();
  if (isMainnetChainId(network.chainId)) {
    throw new Error(`Refusing pre-audit zk v2 rollout on mainnet chainId ${network.chainId}`);
  }
  const [signer] = await hre.ethers.getSigners();
  const verifier = process.env.ZK_VERIFIER_V2 || latestVerifierManifest().sp1DormancyVerifierV2;
  const verifierManifest = latestVerifierManifest();
  if (verifier.toLowerCase() !== verifierManifest.sp1DormancyVerifierV2.toLowerCase()) {
    throw new Error("ZK_VERIFIER_V2 does not match the newest verifier manifest");
  }
  const deployments = {};
  for (const [name, proxy] of [
    ["LegacyClaimRegistry", REGISTRY],
    ["DormancyRewardController", CONTROLLER],
  ]) {
    const factory = await hre.ethers.getContractFactory(name);
    const impl = await factory.deploy();
    await impl.waitForDeployment();
    const address = await impl.getAddress();
    const tx = impl.deploymentTransaction();
    deployments[name] = { proxy, implementation: address, tx: tx ? tx.hash : null };
    log(`${name} implementation ${address} (tx ${deployments[name].tx})`);
  }
  const out = {
    schema: "resurgence:zk-v2-rollout:v1",
    generated_at_utc: new Date().toISOString(),
    git_commit: process.env.GIT_COMMIT || null,
    chain_id: Number(network.chainId),
    signer: signer.address,
    governance: GOVERNANCE,
    timelock: TIMELOCK,
    distributor: DISTRIBUTOR,
    verifierV2: hre.ethers.getAddress(verifier),
    verifierDeploymentTx: verifierManifest.deploymentTx || null,
    checkpointSigner: verifierManifest.checkpointSigner || null,
    programIdV2: verifierManifest.programIdV2 || null,
    deployments,
    zkRewardPerClaim: CANARY_REWARD.toString(),
    note: "Proposal upgrades registry/controller, wires distributor verifier to V2, sets zkProofVersion(bitcoin)=2, and accepts V2 verifier ownership from the timelock. zkProofEnabled remains unchanged (off).",
  };
  fs.mkdirSync(path.dirname(manifestPath()), { recursive: true });
  fs.writeFileSync(manifestPath(), JSON.stringify(out, null, 2));
  log(`wrote ${MANIFEST}`);
}

function calls(manifest) {
  const regIface = new hre.ethers.Interface([
    "function upgradeToAndCall(address newImplementation, bytes data) payable",
  ]);
  const ctrlIface = new hre.ethers.Interface([
    "function upgradeToAndCall(address newImplementation, bytes data) payable",
  ]);
  const distIface = new hre.ethers.Interface([
    "function setSP1DormancyVerifier(address _sp1Verifier)",
  ]);
  const regSetters = new hre.ethers.Interface([
    "function setZkProofVersion(bytes32 sourceChainId, uint8 version)",
    "function setZkRewardPerClaim(bytes32 sourceChainId, uint256 amount)",
  ]);
  const verifierIface = new hre.ethers.Interface(["function acceptOwnership()"]);

  const targets = [
    REGISTRY,
    CONTROLLER,
    DISTRIBUTOR,
    REGISTRY,
    REGISTRY,
    manifest.verifierV2,
  ];
  const values = targets.map(() => 0n);
  const calldatas = [
    regIface.encodeFunctionData("upgradeToAndCall", [manifest.deployments.LegacyClaimRegistry.implementation, "0x"]),
    ctrlIface.encodeFunctionData("upgradeToAndCall", [manifest.deployments.DormancyRewardController.implementation, "0x"]),
    distIface.encodeFunctionData("setSP1DormancyVerifier", [manifest.verifierV2]),
    regSetters.encodeFunctionData("setZkProofVersion", [BITCOIN, 2]),
    regSetters.encodeFunctionData("setZkRewardPerClaim", [BITCOIN, CANARY_REWARD]),
    verifierIface.encodeFunctionData("acceptOwnership", []),
  ];
  const description =
    `zk v2 rollout: upgrade registry/controller, wire distributor verifier to ${manifest.verifierV2}, ` +
    `set zkProofVersion(bitcoin)=2 and zkRewardPerClaim=500, accept V2 verifier ownership in timelock`;
  return { targets, values, calldatas, description };
}

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const network = await hre.ethers.provider.getNetwork();
  if (isMainnetChainId(network.chainId)) {
    throw new Error(`Refusing pre-audit zk v2 rollout on mainnet chainId ${network.chainId}`);
  }
  const step = process.env.STEP || "deploy";
  if (step === "deploy") return deploy();

  const manifest = loadManifest();
  const { targets, values, calldatas, description } = calls(manifest);
  const descHash = hre.ethers.id(description);
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "3500000");
  log(`signer ${signer.address} step ${step}`);

  if (step === "propose") {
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
    const tx = await gov.castVoteWithReason(proposalId, 1, "zk v2 rollout on Arbitrum Sepolia", { gasLimit });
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
    const receipt = await tx.wait();
    log(`executed ${receipt.hash}`);

    const regImpl = await hre.upgrades.erc1967.getImplementationAddress(REGISTRY);
    const ctrlImpl = await hre.upgrades.erc1967.getImplementationAddress(CONTROLLER);
    const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY);
    const distributor = await hre.ethers.getContractAt("RewardDistributor", DISTRIBUTOR);
    const verifier = await hre.ethers.getContractAt("SP1DormancyVerifierV2", manifest.verifierV2);
    const checks = [
      ["LegacyClaimRegistry impl", regImpl, manifest.deployments.LegacyClaimRegistry.implementation],
      ["DormancyRewardController impl", ctrlImpl, manifest.deployments.DormancyRewardController.implementation],
      ["RewardDistributor verifier", await distributor.sp1DormancyVerifier(), manifest.verifierV2],
      ["V2 verifier owner", await verifier.owner(), TIMELOCK],
      ["V2 verifier pendingOwner", await verifier.pendingOwner(), hre.ethers.ZeroAddress],
    ];
    let failed = 0;
    for (const [label, got, want] of checks) {
      const ok = String(got).toLowerCase() === String(want).toLowerCase();
      if (!ok) failed++;
      log(`${ok ? "OK  " : "FAIL"} ${label}: ${got}${ok ? "" : ` (expected ${want})`}`);
    }
    const version = Number(await registry.zkProofVersion(BITCOIN));
    const reward = await registry.zkRewardPerClaim(BITCOIN);
    const policy = await registry.claimPolicies(BITCOIN);
    log(`zkProofVersion(bitcoin)=${version}`);
    log(`zkRewardPerClaim(bitcoin)=${hre.ethers.formatEther(reward)}`);
    log(`zkProofEnabled(bitcoin)=${policy.zkProofEnabled} (must stay false until canary proposal)`);
    if (failed || version !== 2 || reward !== CANARY_REWARD || policy.zkProofEnabled) {
      throw new Error("post-execution verification failed");
    }
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
