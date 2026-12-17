// Records the storage layout of a UUPS contract deployed behind a raw ERC1967
// proxy (no .openzeppelin manifest entry), for scripts/checkUpgrades.js.
//
//   CONTRACT=DeadCoinStakingPool \
//   DEPLOYED_COMMIT=e86fa9d \
//   DEPLOYMENTS='[{"network":"arbitrumSepolia","proxy":"0x...","implementation":"0x...","evidence":"..."}]' \
//   npx hardhat run scripts/recordStorageLayout.js
//
// The layout is extracted from the current source, so the script refuses
// unless that source (and every repository file it imports) has the same
// code as DEPLOYED_COMMIT, ignoring comments and whitespace. Record the
// baseline when the implementation is deployed; check the deployed bytecode
// with scripts/verifyDeployedBytecode.js. An existing baseline is never
// overwritten: a new deployment of the same layout is added by editing its
// `deployments` list.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const hre = require("hardhat");
const core = require("@openzeppelin/upgrades-core");
const { readValidations } = require("@openzeppelin/hardhat-upgrades/dist/utils/validations");
const { BASELINE_DIR, SCHEMA, codeChangesSince, baselineProblems } = require("./lib/storageBaseline");

function git(args) {
  return execFileSync("git", args, { cwd: path.join(__dirname, ".."), encoding: "utf8" }).trim();
}

async function main() {
  const name = process.env.CONTRACT;
  const deployedCommit = process.env.DEPLOYED_COMMIT;
  if (!name || !deployedCommit || !process.env.DEPLOYMENTS) {
    throw new Error("Set CONTRACT, DEPLOYED_COMMIT and DEPLOYMENTS (JSON array of proxies).");
  }
  const deployments = JSON.parse(process.env.DEPLOYMENTS);
  const fullCommit = git(["rev-parse", "--verify", `${deployedCommit}^{commit}`]);

  const fqn = (await hre.artifacts.getAllFullyQualifiedNames()).find(
    (f) => f.endsWith(`:${name}`) && f.startsWith("contracts/") && !f.startsWith("contracts/mocks/"),
  );
  if (!fqn) throw new Error(`No contract named ${name} under contracts/.`);
  const sourcePath = fqn.split(":")[0];

  const changed = codeChangesSince(fullCommit, sourcePath);
  if (changed.length > 0) {
    throw new Error(
      `${name} source differs from ${deployedCommit} (ignoring comments) in: ${changed.join(", ")}.\n` +
        "The current layout may not be the deployed one; record it from a checkout of the deployed commit.",
    );
  }

  const out = path.join(BASELINE_DIR, `${name}.json`);
  if (fs.existsSync(out)) throw new Error(`${path.relative(process.cwd(), out)} exists; edit its deployments list instead.`);

  const factory = await hre.ethers.getContractFactory(fqn);
  const validations = await readValidations(hre);
  const layout = core.getStorageLayout(validations, core.getVersion(factory.bytecode));

  const baseline = {
    schema: SCHEMA,
    contract: fqn,
    deployed_commit: fullCommit,
    recorded_at_commit: git(["rev-parse", "HEAD"]),
    upgrades_core: require("@openzeppelin/upgrades-core/package.json").version,
    deployments,
    layout,
  };
  const problems = baselineProblems(`${name}.json`, baseline);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  fs.mkdirSync(BASELINE_DIR, { recursive: true });
  fs.writeFileSync(out, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`Recorded ${layout.storage.length} storage slots for ${fqn} -> ${path.relative(process.cwd(), out)}`);
}

main().catch((e) => {
  console.error(e.message || e);
  process.exitCode = 1;
});
