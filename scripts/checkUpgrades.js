// Upgrade-safety gate for the UUPS contracts (run by CI; no RPC needed).
//
//   npx hardhat run scripts/checkUpgrades.js
//
// 1. Every UUPS implementation under contracts/ (mocks excluded) must pass
//    OpenZeppelin's implementation checks: no constructor logic other than
//    _disableInitializers(), no immutables or initial values without an
//    explicit allow, no selfdestruct or delegatecall, upgrade function present.
// 2. Every implementation recorded in .openzeppelin/*.json (the contracts
//    already deployed behind proxies) must be storage-compatible with the
//    current source of the same contract, so those proxies can be upgraded
//    to it without corrupting state.
//
// Any problem fails the run (exit 1). Nothing is skipped silently.

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers, upgrades } = hre;
const core = require("@openzeppelin/upgrades-core");
const { readValidations } = require("@openzeppelin/hardhat-upgrades/dist/utils/validations");

const MANIFEST_DIR = path.join(__dirname, "..", ".openzeppelin");

function isProjectSource(fqn) {
  return fqn.startsWith("contracts/") && !fqn.startsWith("contracts/mocks/");
}

async function findUupsImplementations() {
  const names = await hre.artifacts.getAllFullyQualifiedNames();
  const result = [];
  for (const fqn of names) {
    if (!isProjectSource(fqn)) continue;
    const artifact = await hre.artifacts.readArtifact(fqn);
    if (!artifact.bytecode || artifact.bytecode === "0x") continue; // abstract / interface
    const fns = new Set(artifact.abi.filter((x) => x.type === "function").map((x) => x.name));
    if (fns.has("proxiableUUID") && fns.has("upgradeToAndCall")) result.push(fqn);
  }
  return result.sort();
}

// The most-derived contract that declares storage in a recorded layout.
function contractNameOfLayout(layout) {
  const storage = layout.storage || [];
  if (storage.length === 0) return undefined;
  return storage[storage.length - 1].contract;
}

// upgrades-core's own loader for a recorded implementation: it brings older
// manifest layouts up to the current layout format when it can. It wants a
// Manifest, so give it a read-only view of the parsed file (any update it
// makes is kept in memory and never written back to disk).
function readOnlyManifest(data) {
  return {
    read: async () => data,
    write: async () => {},
    lockedRun: async (fn) => fn(),
  };
}

async function main() {
  const failures = [];
  const warnings = [];

  // ---- 1. implementation checks -------------------------------------------
  const impls = await findUupsImplementations();
  if (impls.length === 0) {
    throw new Error("No UUPS implementations found under contracts/. Did compilation run?");
  }
  const factoryByName = new Map();
  for (const fqn of impls) {
    const name = fqn.split(":")[1];
    const factory = await ethers.getContractFactory(fqn);
    if (factoryByName.has(name)) {
      failures.push(`Two UUPS contracts are named ${name}; manifest matching would be ambiguous.`);
    }
    factoryByName.set(name, factory);
    try {
      await upgrades.validateImplementation(factory, { kind: "uups" });
      console.log(`ok    implementation  ${fqn}`);
    } catch (e) {
      failures.push(`${fqn}: ${e.message}`);
      console.log(`FAIL  implementation  ${fqn}`);
    }
  }

  // ---- 2. storage compatibility with deployed implementations --------------
  const manifests = fs.existsSync(MANIFEST_DIR)
    ? fs.readdirSync(MANIFEST_DIR).filter((f) => f.endsWith(".json")).sort()
    : [];
  if (manifests.length > 0) {
    const validations = await readValidations(hre);
    const opts = core.withValidationDefaults({ kind: "uups" });

    for (const file of manifests) {
      const data = JSON.parse(fs.readFileSync(path.join(MANIFEST_DIR, file), "utf8"));
      for (const impl of Object.values(data.impls || {})) {
        const where = `${file} ${impl.address}`;
        const name = contractNameOfLayout(impl.layout);
        if (!name) {
          failures.push(`${where}: recorded layout has no storage entries, cannot tell which contract it is.`);
          continue;
        }
        const factory = factoryByName.get(name);
        if (!factory) {
          warnings.push(`${where}: ${name} is no longer a UUPS contract in contracts/, so its proxies cannot be upgraded from this source.`);
          console.log(`warn  storage         ${name} (${where}) no current source`);
          continue;
        }
        const original = await core.getStorageLayoutForAddress(readOnlyManifest(data), validations, impl.address);
        const updated = core.getStorageLayout(validations, core.getVersion(factory.bytecode));
        const report = core.getStorageUpgradeReport(original, updated, opts);
        if (report.ok) {
          console.log(`ok    storage         ${name} vs ${where}`);
        } else {
          failures.push(`${name} is not storage-compatible with ${where}:\n${report.explain()}`);
          console.log(`FAIL  storage         ${name} vs ${where}`);
        }
      }
    }
  }

  for (const w of warnings) console.log(`::warning::${w}`);
  if (failures.length > 0) {
    console.error(`\n${failures.length} upgrade-safety problem(s):\n`);
    for (const f of failures) console.error(`- ${f}\n`);
    process.exitCode = 1;
    return;
  }
  console.log(`\nUpgrade safety OK: ${impls.length} implementations, ${manifests.length} manifest(s).`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
