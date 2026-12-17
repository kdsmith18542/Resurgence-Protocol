// Storage-layout baselines for proxies deployed outside the OpenZeppelin
// Hardhat plugin (raw ERC1967 proxies), which therefore have no entry in
// .openzeppelin/*.json. A baseline records the storage layout of the source
// that was deployed, so scripts/checkUpgrades.js can check upgrades against it.
//
// Files live in storage-layouts/<ContractName>.json:
//   {
//     "schema": "resurgence:storage-layout-baseline:v1",
//     "contract": "contracts/X.sol:X",
//     "deployed_commit": "<git sha the deployed implementation was built from>",
//     "recorded_at_commit": "<git sha the layout was extracted at>",
//     "upgrades_core": "<@openzeppelin/upgrades-core version>",
//     "deployments": [{ "network": ..., "proxy": ..., "implementation": ..., "evidence": ... }],
//     "layout": <upgrades-core StorageLayout>
//   }

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..");
const BASELINE_DIR = path.join(ROOT, "storage-layouts");
const SCHEMA = "resurgence:storage-layout-baseline:v1";

/** Solidity source with comments removed and whitespace collapsed. String
 * literals are kept intact, so a `//` inside a string is not a comment. */
function stripSolidityComments(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== c) j += source[j] === "\\" ? 2 : 1;
      out += source.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      out += " ";
    } else {
      out += c;
      i++;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Repository-local files a source imports, transitively (relative imports
 * only; node_modules packages are pinned by the lockfile). */
function localSourceClosure(relPath, readSource) {
  const seen = new Set();
  const stack = [relPath];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readSource(file);
    if (text === undefined) continue;
    const re = /import\s+(?:[^"';]*\sfrom\s+)?["']([^"']+)["']/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (!m[1].startsWith(".")) continue;
      stack.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])));
    }
  }
  return [...seen].sort();
}

function gitShow(commit, relPath) {
  try {
    return execFileSync("git", ["show", `${commit}:${relPath}`], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

function readWorkingTree(relPath) {
  const full = path.join(ROOT, relPath);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : undefined;
}

/** Files (relative to the repo root) whose code differs, ignoring comments
 * and whitespace, between `commit` and the working tree, over the union of
 * both sides' local import closures. Empty means the deployed source and the
 * current source compile to the same code. */
function codeChangesSince(commit, sourcePath) {
  const files = new Set([
    ...localSourceClosure(sourcePath, (f) => gitShow(commit, f)),
    ...localSourceClosure(sourcePath, readWorkingTree),
  ]);
  const changed = [];
  for (const file of [...files].sort()) {
    const before = gitShow(commit, file);
    const after = readWorkingTree(file);
    if (before === undefined || after === undefined) {
      changed.push(file);
    } else if (stripSolidityComments(before) !== stripSolidityComments(after)) {
      changed.push(file);
    }
  }
  return changed;
}

function readBaselines() {
  if (!fs.existsSync(BASELINE_DIR)) return [];
  return fs
    .readdirSync(BASELINE_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((file) => ({ file, data: JSON.parse(fs.readFileSync(path.join(BASELINE_DIR, file), "utf8")) }));
}

/** Problems with a baseline file's shape (empty array when well formed). */
function baselineProblems(file, data) {
  const problems = [];
  if (data.schema !== SCHEMA) problems.push(`${file}: schema must be ${SCHEMA}`);
  if (typeof data.contract !== "string" || !/^contracts\/.+\.sol:[A-Za-z0-9_]+$/.test(data.contract)) {
    problems.push(`${file}: contract must be a fully qualified name under contracts/`);
  } else if (path.basename(file, ".json") !== data.contract.split(":")[1]) {
    problems.push(`${file}: file name must match the contract name ${data.contract.split(":")[1]}`);
  }
  for (const key of ["deployed_commit", "recorded_at_commit"]) {
    if (!/^[0-9a-f]{7,40}$/.test(data[key] || "")) problems.push(`${file}: ${key} must be a git sha`);
  }
  if (!Array.isArray(data.deployments) || data.deployments.length === 0) {
    problems.push(`${file}: deployments must list at least one proxy`);
  }
  if (!data.layout || !Array.isArray(data.layout.storage)) problems.push(`${file}: layout.storage missing`);
  return problems;
}

module.exports = {
  BASELINE_DIR,
  SCHEMA,
  stripSolidityComments,
  localSourceClosure,
  codeChangesSince,
  readBaselines,
  baselineProblems,
};
