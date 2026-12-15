#!/usr/bin/env node
/**
 * Compares the bytecode deployed behind each core proxy with this repository's compiled
 * artifacts.
 *
 * Why: the audit package (docs/audit-scope.md) describes the source in this repo. If the live
 * deployment was made from an older commit, an auditor would be reviewing code that is not the
 * code running - so this check belongs next to the scope, not in someone's memory.
 *
 * Addresses come from subgraph/subgraph.yaml, which already pins the eight core proxies by name.
 * The proxy's EIP-1967 implementation slot is read from chain, so this also catches a proxy that
 * was upgraded to an implementation built from different source.
 *
 * Immutables and the metadata trailer are handled by scripts/lib/bytecodeCompare.js: immutable
 * ranges come from the build-info's `immutableReferences` and are masked on both sides, and the
 * CBOR metadata trailer is compared separately. Each contract gets one verdict:
 *   ok exact       - byte-for-byte identical
 *   ok immutables  - identical apart from constructor-set immutables (values printed)
 *   ok code        - same executable code; only the metadata trailer differs, which means some
 *                    source text in the compilation differs (comments, NatSpec, file paths)
 *   FAIL           - the executable code differs
 * A UUPS implementation's `__self` immutable must equal its own address; that is checked too.
 *
 * Usage:
 *   RPC_URL=https://polygon-amoy-bor-rpc.publicnode.com node scripts/verifyDeployedBytecode.js
 *   CHAIN=arbitrum-sepolia RPC_URL=... node scripts/verifyDeployedBytecode.js   # other manifests
 */

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const { compareBytecode } = require("./lib/bytecodeCompare");

const ROOT = path.resolve(__dirname, "..");
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

function readManifest(chainHint, chainId) {
  const dir = path.join(ROOT, "subgraph");
  const files = fs.readdirSync(dir).filter((f) => f.startsWith("subgraph") && f.endsWith(".yaml"));
  const preferred = chainHint ? `subgraph.${chainHint}.yaml` : "subgraph.yaml";
  const file = files.includes(preferred) ? preferred : "subgraph.yaml";
  const text = fs.readFileSync(path.join(dir, file), "utf8");

  // Only top-level dataSources carry the core proxies; take the first address after each name.
  const out = [];
  const re = /name:\s*([A-Za-z0-9_]+)[\s\S]{0,200}?address:\s*"(0x[0-9a-fA-F]{40})"/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push({ name: m[1], address: ethers.getAddress(m[2]) });

  // Add active claim-path contracts that are not in the subgraph manifest: the V2 checkpoint
  // verifier and its reward controller. Addresses come from the matching deployment manifests.
  // The retired v1 SP1DormancyVerifier is intentionally not checked here: its non-upgradeable
  // testnet deployment predates the round-1 source change that removed `isWalletClaimed`, and it
  // is unreachable under zkProofVersion=2 (see docs/audit-scope.md §9.1).
  const seen = new Set(out.map((e) => e.address.toLowerCase()));
  const add = (name, address) => {
    if (!address || !ethers.isAddress(address)) return;
    const normalized = ethers.getAddress(address);
    if (seen.has(normalized.toLowerCase())) return;
    seen.add(normalized.toLowerCase());
    out.push({ name, address: normalized });
  };
  const depDir = path.join(ROOT, "deployments");
  const depFiles = fs.existsSync(depDir)
    ? fs.readdirSync(depDir).filter((f) => /^resurgence-deployment-manifest-.*\.json$/.test(f)).sort()
    : [];
  if (depFiles.length && chainId !== undefined) {
    const manifest = JSON.parse(fs.readFileSync(path.join(depDir, depFiles[depFiles.length - 1]), "utf8"));
    for (const chain of manifest.chains || []) {
      if (Number(chain.expected_chain_id) !== Number(chainId)) continue;
      for (const c of chain.contracts || []) {
        if (c.name === "DormancyRewardController") add(c.name, c.address);
      }
    }
  }
  const zkFiles = fs.existsSync(depDir)
    ? fs.readdirSync(depDir).filter((f) => /^zk-verifier-v2-.*\.json$/.test(f)).sort()
    : [];
  if (zkFiles.length && chainId !== undefined) {
    const zk = JSON.parse(fs.readFileSync(path.join(depDir, zkFiles[zkFiles.length - 1]), "utf8"));
    if (Number(zk.chainId) === Number(chainId)) {
      add("SP1DormancyVerifierV2", zk.sp1DormancyVerifierV2);
    }
  }
  return { file, entries: out };
}

function artifactFor(name) {
  const candidates = [
    path.join(ROOT, "artifacts", "contracts", `${name}.sol`, `${name}.json`),
    path.join(ROOT, "artifacts", "contracts", "exitdesk", `${name}.sol`, `${name}.json`),
  ];
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    const artifact = JSON.parse(fs.readFileSync(c, "utf8"));
    const dbg = JSON.parse(fs.readFileSync(c.replace(/\.json$/, ".dbg.json"), "utf8"));
    const buildInfo = loadBuildInfo(path.resolve(path.dirname(c), dbg.buildInfo));
    const out = buildInfo.output.contracts[artifact.sourceName][artifact.contractName];
    return {
      artifact,
      immutableReferences: out.evm.deployedBytecode.immutableReferences || {},
      names: buildInfo.names,
    };
  }
  return null;
}

const buildInfoCache = new Map();
function loadBuildInfo(file) {
  if (buildInfoCache.has(file)) return buildInfoCache.get(file);
  const buildInfo = JSON.parse(fs.readFileSync(file, "utf8"));
  // AST id -> declaration name, so immutables print as `__self` rather than `9737`.
  const names = {};
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.nodeType === "VariableDeclaration" && node.mutability === "immutable") {
      names[node.id] = { name: node.name, type: node.typeDescriptions && node.typeDescriptions.typeString };
    }
    for (const v of Object.values(node)) if (v && typeof v === "object") walk(v);
  };
  for (const src of Object.values(buildInfo.output.sources)) walk(src.ast);
  buildInfo.names = names;
  buildInfoCache.set(file, buildInfo);
  return buildInfo;
}

async function main() {
  const rpc = process.env.RPC_URL;
  if (!rpc) {
    console.error("verify-deployed-bytecode: set RPC_URL");
    process.exit(2);
  }
  const provider = new ethers.JsonRpcProvider(rpc);
  const net = await provider.getNetwork();
  const { file, entries } = readManifest(process.env.CHAIN, net.chainId);

  console.log(`verify-deployed-bytecode: chainId ${net.chainId}, addresses from subgraph/${file}`);
  console.log("");

  let checked = 0;
  let matched = 0;
  const problems = [];
  const metadataOnly = [];

  for (const { name, address } of entries) {
    const found = artifactFor(name);
    if (!found) {
      console.log(`skip  ${name.padEnd(28)} no artifact`);
      continue;
    }

    // Not every core contract is a proxy: ResurgenceGovernance and the TimelockController are
    // deployed directly, so a zero implementation slot means "compare the address itself",
    // not "broken proxy".
    const raw = await provider.getStorage(address, IMPL_SLOT);
    const slotImpl = ethers.getAddress("0x" + raw.slice(26));
    const isProxy = slotImpl !== ethers.ZeroAddress;
    const impl = isProxy ? slotImpl : address;
    const onChain = await provider.getCode(impl);
    if (onChain === "0x") {
      problems.push(`${name}: no code at implementation ${impl}`);
      console.log(`FAIL  ${name.padEnd(28)} impl ${impl} has no code`);
      continue;
    }

    checked += 1;
    const where = `${isProxy ? "impl" : "addr"} ${impl}`;
    const result = compareBytecode(onChain, found.artifact.deployedBytecode, found.immutableReferences);
    if (result.verdict === "differs") {
      problems.push(`${name}: code differs (${result.reason}) (${isProxy ? "proxy impl" : "direct deployment"})`);
      console.log(`FAIL  ${name.padEnd(28)} ${where}  code differs: ${result.reason}`);
      continue;
    }

    // A UUPS implementation stores its own address in `__self`; anything else means the bytes
    // were copied from a different deployment.
    const selfId = Object.keys(result.immutables).find((id) => found.names[id] && found.names[id].name === "__self");
    if (selfId) {
      const self = ethers.getAddress("0x" + result.immutables[selfId].slice(26));
      if (self !== impl) {
        problems.push(`${name}: __self is ${self}, expected ${impl}`);
        console.log(`FAIL  ${name.padEnd(28)} ${where}  __self ${self} != implementation`);
        continue;
      }
    }

    matched += 1;
    if (result.verdict === "code") metadataOnly.push(name);
    const label = { exact: "exact", immutables: "same code + immutables", code: "same code, metadata differs" }[result.verdict];
    console.log(`ok    ${name.padEnd(28)} ${where}  ${label}`);
    for (const [id, value] of Object.entries(result.immutables)) {
      const decl = found.names[id] || { name: `#${id}`, type: "" };
      const shown = /^address/.test(decl.type || "") || /^contract /.test(decl.type || "")
        ? ethers.getAddress("0x" + value.slice(26))
        : /^uint/.test(decl.type || "") ? BigInt(value).toString() : value;
      console.log(`        ${decl.name.padEnd(26)} ${shown}`);
    }
  }

    console.log("");
    console.log(`verify-deployed-bytecode: ${matched}/${checked} deployments run this repo's code`);
    if (metadataOnly.length > 0) {
      console.log(`  metadata trailer differs (source text, not opcodes): ${metadataOnly.join(", ")}`);
    }
    if (problems.length > 0) {
      console.log("");
      for (const p of problems) console.log(`  - ${p}`);
      console.log("");
      console.log("Immutables and metadata are already masked, so a failure here means the executable");
      console.log("code differs: an older commit or different compiler settings. To identify an older");
      console.log("deployment, probe for selectors that only exist in recent source (see docs/audit-scope.md).");
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("verify-deployed-bytecode failed:", err.message);
  process.exit(2);
});
