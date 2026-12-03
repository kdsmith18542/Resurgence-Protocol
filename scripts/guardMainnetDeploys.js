// Guard: mocks (MockSP1DormancyVerifier, MockCCIPRouter, MockCrossChainBridge,
// ERC20Mock, ...) must NEVER be deployed to or referenced by mainnet manifests.
//
// Usage in a deploy script that deploys a mock (e.g. scripts/deployLace.js):
//   const { assertMockSafeForNetwork } = require("./guardMainnetDeploys");
//   const network = await ethers.provider.getNetwork();
//   assertMockSafeForNetwork(network, "MockSP1DormancyVerifier"); // throws on mainnet
//
// Standalone CI gate (plain node, no RPC needed):
//   node scripts/guardMainnetDeploys.js
// Scans deployments/ manifests: fails (exit 1) if any record targeting a
// mainnet chain references a mock contract name/artifact.

const fs = require("fs");
const path = require("path");

// Production chains where mocks are forbidden.
const MAINNET_CHAIN_IDS = new Set([1, 10, 56, 137, 8453, 42161, 43114]);
const MAINNET_NAME_HINTS = ["mainnet", "arbitrumone", "arbitrum-one", "optimism", "bnb", "bsc", "polygon", "avalanche", "base"];

const MOCK_NAME_PATTERN = /mock/i;

function isMainnetChainId(chainId) {
  return MAINNET_CHAIN_IDS.has(Number(chainId));
}

function looksLikeMainnetName(name) {
  const n = String(name || "").toLowerCase().replace(/[\s_]+/g, "-");
  return MAINNET_NAME_HINTS.some((h) => n.includes(h)) && !n.includes("sepolia") && !n.includes("testnet") && !n.includes("amoy") && !n.includes("fuji");
}

// Throws if `networkish` (chainId number, or { chainId } / ethers Network) is a
// mainnet chain. Call at the top of any script that deploys a mock contract.
function assertMockSafeForNetwork(networkish, mockName) {
  const chainId =
    typeof networkish === "number" || typeof networkish === "bigint"
      ? Number(networkish)
      : Number(networkish && (networkish.chainId ?? networkish.chain_id));
  if (isMainnetChainId(chainId)) {
    throw new Error(
      `REFUSING to deploy mock ${mockName || "<mock>"} on mainnet chainId ${chainId}. ` +
        `Mocks (incl. MockCrossChainBridge) are test-only; deploy the real contract instead.`
    );
  }
}

function collectManifestFiles(deploymentsDir) {
  const files = [];
  if (!fs.existsSync(deploymentsDir)) return files;
  for (const entry of fs.readdirSync(deploymentsDir)) {
    const full = path.join(deploymentsDir, entry);
    const stat = fs.statSync(full);
    if (stat.isFile() && entry.endsWith(".json")) files.push(full);
    if (stat.isDirectory()) {
      for (const sub of fs.readdirSync(full)) {
        if (sub.endsWith(".json")) files.push(path.join(full, sub));
      }
    }
  }
  return files;
}

function findMockEntriesInManifest(manifestPath) {
  const violations = [];
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    return violations; // Not parseable — not our gate's job.
  }
  const base = path.basename(manifestPath).toLowerCase();
  const manifestIsMainnet = looksLikeMainnetName(base);

  const checkRecord = (record, ctx) => {
    if (!record || typeof record !== "object") return;
    const name = record.name || record.contract || "";
    const artifact = record.artifact || record.artifact_path || "";
    if (!MOCK_NAME_PATTERN.test(String(name)) && !MOCK_NAME_PATTERN.test(String(artifact))) return;
    const chainId = record.chainId ?? record.chain_id ?? ctx.chainId;
    const chainKey = record.chain_key || record.network || ctx.chainKey || "";
    const isMainnet = (chainId != null && isMainnetChainId(chainId)) || looksLikeMainnetName(chainKey) || manifestIsMainnet;
    if (isMainnet) {
      violations.push(`${manifestPath} :: ${ctx.where} :: mock=${name || artifact} chainId=${chainId ?? "?"} chain=${chainKey || "?"}`);
    }
  };

  if (Array.isArray(doc.chains)) {
    for (const chain of doc.chains) {
      const ctx = { chainId: chain.expected_chain_id ?? chain.chainId, chainKey: chain.chain_key || chain.chain_label, where: `chain ${chain.chain_key || chain.chain_label || "?"}` };
      const contracts = chain.contracts || chain.deployments || [];
      for (const c of contracts) checkRecord(c, ctx);
    }
  }
  if (Array.isArray(doc.contracts)) {
    for (const c of doc.contracts) checkRecord(c, { where: "contracts", chainId: doc.chainId, chainKey: doc.network });
  }
  // Flat verifer-style record: { network, chainId, sp1_dormancy_verifier, ... }
  if (doc.sp1_dormancy_verifier || doc.mock || doc.verifier) {
    checkRecord({ name: doc.verifier_name || "", artifact: "", chainId: doc.chainId, network: doc.network }, { where: "root", chainId: doc.chainId, chainKey: doc.network });
  }
  return violations;
}

function runManifestScan() {
  const deploymentsDir = path.join(__dirname, "../deployments");
  const files = collectManifestFiles(deploymentsDir);
  let violations = [];
  for (const f of files) violations = violations.concat(findMockEntriesInManifest(f));
  if (violations.length > 0) {
    console.error("MAINNET MOCK GUARD FAILED — mock contract referenced for a mainnet chain:");
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log(`Mainnet mock guard OK: scanned ${files.length} manifest file(s), no mock addresses on mainnet chains.`);
}

module.exports = { assertMockSafeForNetwork, isMainnetChainId, findMockEntriesInManifest, MAINNET_CHAIN_IDS };

if (require.main === module) runManifestScan();
