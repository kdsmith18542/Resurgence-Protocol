/**
 * proposeClaimHardeningUpgrade.js — upgrade LegacyClaimRegistry and DormancyRewardController
 * to add timelock pause/unpause entrypoints and enforce maxRewardPerClaim on zk claims.
 *
 * Steps (run with STEP=<step>):
 *   deploy   deploy the two new implementations and write a manifest
 *   propose  create the governance proposal
 *   vote     cast the signer's vote
 *   queue    queue the succeeded proposal in the timelock
 *   execute  execute the queued proposal and verify both proxies
 *
 * Env: STEP, PROPOSAL_ID, UPGRADE_MANIFEST, GAS_LIMIT.
 */

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");

const log = (m) => console.log(`[claim-hardening] ${m}`);
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const PROXIES = {
  LegacyClaimRegistry: "0x6fa40E3C126cF2D4d10a4ce46c9093378539303E",
  DormancyRewardController: "0x381866a63B43918B968ddF2F659abbe9c72919aB",
};
const MANIFEST = process.env.UPGRADE_MANIFEST || "deployments/upgrade-claim-hardening-20261216.json";
const DESCRIPTION =
  "Upgrade LegacyClaimRegistry and DormancyRewardController: timelock pause/unpause and enforce maxRewardPerClaim on zk claims";

function manifestPath() {
  return path.join(__dirname, "..", MANIFEST);
}

function loadManifest() {
  if (!fs.existsSync(manifestPath())) throw new Error(`missing ${MANIFEST}; run STEP=deploy`);
  return JSON.parse(fs.readFileSync(manifestPath(), "utf8"));
}

async function deploy() {
  const [signer] = await hre.ethers.getSigners();
  log(`signer ${signer.address}`);
  const deployments = {};
  for (const [name, proxy] of Object.entries(PROXIES)) {
    const factory = await hre.ethers.getContractFactory(name);
    const impl = await factory.deploy();
    await impl.waitForDeployment();
    const address = await impl.getAddress();
    const tx = impl.deploymentTransaction();
    deployments[name] = { proxy, implementation: address, tx: tx ? tx.hash : null };
    log(`${name}: proxy ${proxy} -> implementation ${address}`);
  }
  const out = {
    schema: "resurgence:upgrade-claim-hardening:v1",
    generated_at_utc: new Date().toISOString(),
    git_commit: process.env.GIT_COMMIT || execSync("git rev-parse HEAD").toString().trim(),
    description: DESCRIPTION,
    deployments,
  };
  fs.mkdirSync(path.dirname(manifestPath()), { recursive: true });
  fs.writeFileSync(manifestPath(), JSON.stringify(out, null, 2));
  log(`wrote ${MANIFEST}`);
}

function calls(manifest) {
  const iface = new hre.ethers.Interface([
    "function upgradeToAndCall(address newImplementation, bytes data) payable",
  ]);
  const names = Object.keys(PROXIES);
  return {
    targets: names.map((n) => PROXIES[n]),
    values: names.map(() => 0n),
    calldatas: names.map((n) =>
      iface.encodeFunctionData("upgradeToAndCall", [manifest.deployments[n].implementation, "0x"])
    ),
    description: `${DESCRIPTION}; commit ${manifest.git_commit}`,
  };
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "proposeClaimHardeningUpgrade",
    reason: "the claim-hardening batch hard-codes the testnet proxy addresses",
  });
  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const step = process.env.STEP || "deploy";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "3000000");

  if (step === "deploy") return deploy();

  const manifest = loadManifest();
  const { targets, values, calldatas, description } = calls(manifest);
  const descHash = hre.ethers.id(description);

  if (step === "propose") {
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => {
        try {
          return gov.interface.parseLog(l);
        } catch {
          return null;
        }
      })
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
    if (state !== 1) return log("not Active");
    if (await gov.hasVoted(proposalId, signer.address)) return log("already voted");
    const tx = await gov.castVoteWithReason(proposalId, 1, "Claim hardening: pause + zk per-claim cap", {
      gasLimit,
    });
    await tx.wait();
    log(`voted ${tx.hash}`);
    return;
  }

  if (step === "queue") {
    if (state === 5) return log("already Queued");
    if (state !== 4) return log("not Succeeded");
    const tx = await gov.queue(targets, values, calldatas, descHash, { gasLimit });
    await tx.wait();
    log(`queued ${tx.hash}`);
    return;
  }

  if (step === "execute") {
    if (state === 7) return log("already Executed");
    if (state !== 5) return log("not Queued");
    const tx = await gov.execute(targets, values, calldatas, descHash, { gasLimit });
    await tx.wait();
    log(`executed ${tx.hash}`);
    for (const [name, proxy] of Object.entries(PROXIES)) {
      const current = await hre.upgrades.erc1967.getImplementationAddress(proxy);
      const want = manifest.deployments[name].implementation;
      log(`${name}: ${current} ${current.toLowerCase() === want.toLowerCase() ? "OK" : "MISMATCH"}`);
    }
    return;
  }

  throw new Error(`unknown STEP ${step}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
