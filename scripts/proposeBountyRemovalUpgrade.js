/**
 * proposeBountyRemovalUpgrade.js — upgrade RewardDistributor, LegacyClaimRegistry and
 * DormancyRewardController on the testnet hub to the implementations without the zk dormancy
 * bounty (claim type 8 refused, verifyAndMint / submitZkDormancyClaim* / verifyZkProof* gone).
 *
 * Steps (run with STEP=<step>):
 *   deploy   deploy the three new implementations, check none exposes a retired bounty
 *            selector, and write a manifest
 *   propose  create the governance proposal
 *   vote     cast the signer's vote
 *   queue    queue the succeeded proposal in the timelock
 *   execute  execute the queued proposal, then check every proxy points at the new
 *            implementation and no live implementation exposes a bounty selector
 *
 * Env: STEP, PROPOSAL_ID, UPGRADE_MANIFEST, GAS_LIMIT.
 * Run scripts/checkUpgrades.js first: storage compatibility is checked there.
 * No SP1_VERIFIER_ROLE holder existed on the distributor on 2026-12-17, so the proposal has no
 * revocations; the readiness check's role scan keeps watching that role.
 */

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");
const { RETIRED_BOUNTY_SELECTORS, exposedSelectors } = require("./lib/readinessChecks");

const log = (m) => console.log(`[bounty-removal] ${m}`);
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const PROXIES = {
  RewardDistributor: "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8",
  LegacyClaimRegistry: "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E",
  DormancyRewardController: "0x381866a63B43918B968ddF2F659abbe9c72919aB",
};
const MANIFEST = process.env.UPGRADE_MANIFEST || "deployments/upgrade-bounty-removal-20261217.json";
const DESCRIPTION =
  "Remove the zk dormancy bounty: upgrade RewardDistributor, LegacyClaimRegistry and DormancyRewardController (claim type 8 refused; verifyAndMint and zk claim entry points removed)";
const SELECTORS = Object.values(RETIRED_BOUNTY_SELECTORS);

function manifestPath() {
  return path.join(__dirname, "..", MANIFEST);
}

function loadManifest() {
  if (!fs.existsSync(manifestPath())) throw new Error(`missing ${MANIFEST}; run STEP=deploy`);
  return JSON.parse(fs.readFileSync(manifestPath(), "utf8"));
}

async function bountySelectorsAt(address) {
  return exposedSelectors(await hre.ethers.provider.getCode(address), SELECTORS);
}

async function deploy() {
  const dirty = execSync("git status --porcelain -- contracts").toString().trim();
  if (dirty) throw new Error("contracts/ has uncommitted changes; deploy from a clean commit");
  const [signer] = await hre.ethers.getSigners();
  log(`signer ${signer.address}`);
  const deployments = {};
  for (const [name, proxy] of Object.entries(PROXIES)) {
    const factory = await hre.ethers.getContractFactory(name);
    const impl = await factory.deploy();
    await impl.waitForDeployment();
    const address = await impl.getAddress();
    const exposed = await bountySelectorsAt(address);
    if (exposed.length) throw new Error(`${name} implementation ${address} still exposes ${exposed.join(", ")}`);
    const tx = impl.deploymentTransaction();
    deployments[name] = {
      proxy,
      previous_implementation: await hre.upgrades.erc1967.getImplementationAddress(proxy),
      implementation: address,
      tx: tx ? tx.hash : null,
    };
    log(`${name}: proxy ${proxy} -> implementation ${address} (no bounty selectors)`);
  }
  const out = {
    schema: "resurgence:upgrade-bounty-removal:v1",
    generated_at_utc: new Date().toISOString(),
    git_commit: process.env.GIT_COMMIT || execSync("git rev-parse HEAD").toString().trim(),
    description: DESCRIPTION,
    deployments,
  };
  fs.mkdirSync(path.dirname(manifestPath()), { recursive: true });
  fs.writeFileSync(manifestPath(), JSON.stringify(out, null, 2) + "\n");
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

function recordGovernance(fields) {
  const manifest = loadManifest();
  manifest.governance = { ...(manifest.governance || {}), ...fields };
  fs.writeFileSync(manifestPath(), JSON.stringify(manifest, null, 2) + "\n");
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "proposeBountyRemovalUpgrade",
    reason: "the bounty-removal batch hard-codes the testnet proxy addresses",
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
    recordGovernance({ proposal_id: ev.args[0].toString(), propose_tx: receipt.hash });
    return;
  }

  if (!proposalId) throw new Error("PROPOSAL_ID required");
  const state = Number(await gov.state(proposalId));
  log(`state ${STATE[state]}`);

  if (step === "vote") {
    if (state !== 1) return log("not Active");
    if (await gov.hasVoted(proposalId, signer.address)) return log("already voted");
    const tx = await gov.castVoteWithReason(proposalId, 1, "Remove the zk dormancy bounty", { gasLimit });
    await tx.wait();
    log(`voted ${tx.hash}`);
    recordGovernance({ vote_tx: tx.hash });
    return;
  }

  if (step === "queue") {
    if (state === 5) return log("already Queued");
    if (state !== 4) return log("not Succeeded");
    const tx = await gov.queue(targets, values, calldatas, descHash, { gasLimit });
    await tx.wait();
    log(`queued ${tx.hash}`);
    recordGovernance({ queue_tx: tx.hash });
    return;
  }

  if (step === "execute") {
    if (state === 7) return log("already Executed");
    if (state !== 5) return log("not Queued");
    const tx = await gov.execute(targets, values, calldatas, descHash, { gasLimit });
    await tx.wait();
    log(`executed ${tx.hash}`);
    recordGovernance({ execute_tx: tx.hash, executed_at_utc: new Date().toISOString() });
    let ok = true;
    for (const [name, proxy] of Object.entries(PROXIES)) {
      const current = await hre.upgrades.erc1967.getImplementationAddress(proxy);
      const want = manifest.deployments[name].implementation;
      const exposed = await bountySelectorsAt(current);
      const good = current.toLowerCase() === want.toLowerCase() && exposed.length === 0;
      ok = ok && good;
      log(`${name}: ${current} ${good ? "OK" : `MISMATCH (bounty selectors: ${exposed.join(", ") || "none"})`}`);
    }
    if (!ok) process.exitCode = 1;
    return;
  }

  throw new Error(`unknown STEP ${step}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
