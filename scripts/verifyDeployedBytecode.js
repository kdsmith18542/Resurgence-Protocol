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
 * Limitations, stated rather than hidden:
 *   - Contracts with `immutable` values embed them at deploy time and therefore NEVER match the
 *     artifact byte-for-byte. They are reported as IMMUTABLE-SUSPECT only when lengths match, so a
 *     reviewer can inspect the diff instead of trusting a green tick.
 *   - Compiler metadata is part of the bytecode, so a mismatch does not by itself prove the source
 *     differs; it proves the build does. Same length + small diff usually means metadata only.
 *
 * Usage:
 *   RPC_URL=https://polygon-amoy-bor-rpc.publicnode.com node scripts/verifyDeployedBytecode.js
 *   CHAIN=arbitrum-sepolia RPC_URL=... node scripts/verifyDeployedBytecode.js   # other manifests
 */

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ROOT = path.resolve(__dirname, "..");
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

function readManifest(chainHint) {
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
  return { file, entries: out };
}

function artifactFor(name) {
  const candidates = [
    path.join(ROOT, "artifacts", "contracts", `${name}.sol`, `${name}.json`),
    path.join(ROOT, "artifacts", "contracts", "exitdesk", `${name}.sol`, `${name}.json`),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return JSON.parse(fs.readFileSync(c, "utf8"));
  return null;
}

async function main() {
  const rpc = process.env.RPC_URL;
  if (!rpc) {
    console.error("verify-deployed-bytecode: set RPC_URL");
    process.exit(2);
  }
  const provider = new ethers.JsonRpcProvider(rpc);
  const net = await provider.getNetwork();
  const { file, entries } = readManifest(process.env.CHAIN);

  console.log(`verify-deployed-bytecode: chainId ${net.chainId}, addresses from subgraph/${file}`);
  console.log("");

  let checked = 0;
  let matched = 0;
  const problems = [];

  for (const { name, address } of entries) {
    const artifact = artifactFor(name);
    if (!artifact) {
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
    const expected = artifact.deployedBytecode;
    const same = onChain.toLowerCase() === expected.toLowerCase();
    if (same) {
      matched += 1;
      console.log(`ok    ${name.padEnd(28)} impl ${impl}  ${((onChain.length - 2) / 2)} bytes`);
    } else {
      const a = (onChain.length - 2) / 2;
      const b = (expected.length - 2) / 2;
      const kind = a === b ? "IMMUTABLE-SUSPECT (same length)" : `LENGTH DIFFERS ${a} vs ${b}`;
      problems.push(`${name}: ${kind} (${isProxy ? "proxy impl" : "direct deployment"})`);
      console.log(`FAIL  ${name.padEnd(28)} ${isProxy ? "impl" : "addr"} ${impl}  ${kind}`);
    }
  }

    console.log("");
    console.log(`verify-deployed-bytecode: ${matched}/${checked} deployments match this repo's build`);
    if (problems.length > 0) {
      console.log("");
      for (const p of problems) console.log(`  - ${p}`);
      console.log("");
      console.log("A mismatch means the live bytecode differs from this build. This check cannot by");
      console.log("itself tell you why - an older commit, different compiler settings and constructor");
      console.log("immutables all produce it. To identify an older deployment, probe for selectors");
      console.log("that only exist in recent source (see docs/audit-scope.md).");
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("verify-deployed-bytecode failed:", err.message);
  process.exit(2);
});
