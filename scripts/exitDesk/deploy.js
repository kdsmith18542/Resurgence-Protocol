/**
 * Exit desk deployment.
 *
 * PREVIEW by default: loads the launch values, validates every property the contracts do not
 * enforce themselves, builds the forbidden-token list and prints the deployment plan. Nothing is
 * sent. Set SEND=true to deploy the four UUPS proxies to the timelock.
 *
 * This is the script the review found missing (docs/exit-desk-review.md, finding 1): the
 * registry's forbidden list is an initialize() argument, so unless something builds it, the
 * documented "RESURGE / bridged USDC / WETH can never be listed" guarantee is not wired to
 * anything. Here it is built from params and asserted after deploy.
 *
 * The deployer gets no role — every role goes to the timelock (plus the guardian/emergency
 * pause multisig). Fee assets, buyback limits and the float are therefore configured afterwards
 * through the timelock, as docs/exit-desk.md describes.
 *
 * Usage:
 *   npx hardhat run scripts/exitDesk/deploy.js --network arbitrum        # preview
 *   SEND=true npx hardhat run scripts/exitDesk/deploy.js --network arbitrum
 *
 * Env:
 *   SEND                       default "false" — true deploys
 *   ALLOW_MISSING_INPUTS       default "false" — true lets a preview run without EXIT_DESK_* inputs
 *   EXIT_DESK_TIMELOCK, EXIT_DESK_GUARDIAN, EXIT_DESK_TREASURY, EXIT_DESK_RESURGE_TOKEN,
 *   EXIT_DESK_WETH, EXIT_DESK_SANCTIONS_LIST   deploy-time inputs (see params.arbitrum.js)
 */

const path = require("path");
const hre = require("hardhat");
const {
  buildForbiddenTokens,
  validateLaunchParams,
  buildDeploySteps,
  buildTimelockFollowUps,
  buildExitDeskInitParams,
} = require("../lib/exitDeskDeployPlan");
const { findManifestCovering } = require("../lib/ozManifest");

const SEND = (process.env.SEND || "false").toLowerCase() === "true";
const ALLOW_MISSING_INPUTS = (process.env.ALLOW_MISSING_INPUTS || "false").toLowerCase() === "true";

const PARAMS_BY_CHAIN = {
  42161: "../exitDesk/params.arbitrum",
};

const log = (m) => console.log(`[exitdesk] ${m}`);

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  if (SEND && [1, 10, 56, 137, 8453, 42161, 43114].includes(chainId) && process.env.ALLOW_MAINNET_DEPLOY !== "1") {
    throw new Error(
      "Refusing mainnet deploy: set ALLOW_MAINNET_DEPLOY=1 only after the mainnet readiness gates pass and the exit-desk audit/launch values are approved"
    );
  }
  const paramsPath = PARAMS_BY_CHAIN[chainId];

  if (!paramsPath) {
    throw new Error(
      `No exit desk launch values for chain ${chainId} (${hre.network.name}). ` +
      `Known: ${Object.keys(PARAMS_BY_CHAIN).join(", ")}. The desk is Arbitrum-only in phase 1.`
    );
  }

  // eslint-disable-next-line global-require, import/no-dynamic-require
  const params = require(paramsPath);
  log(`network: ${hre.network.name} (chain ${chainId})`);
  log(`params:  ${paramsPath.replace("../", "scripts/")}`);

  const problems = validateLaunchParams(params, { requireInputs: SEND || !ALLOW_MISSING_INPUTS });
  if (problems.length) {
    console.error(`\n[exitdesk] ${problems.length} problem(s) with the launch values:\n`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error("\nRefusing to continue. Fix the params or the environment, then re-run.\n");
    process.exit(1);
  }

  const { tokens: forbidden } = buildForbiddenTokens(params);
  log(`forbidden tokens (${forbidden.length}): ${forbidden.join(", ")}`);
  log(`price ${params.pricePerLot} base units per lot (cap ${params.maxPricePerLot})`);
  log(`items/sale ${params.maxItemsPerSale}, lots/token/day ${params.maxLotsPerTokenPerDay}, burn ${params.burnBps} bps`);

  console.log("\nDeployment plan:");
  for (const s of buildDeploySteps(params, { timelock: params.inputs.timelock })) {
    console.log(`  ${s.step}. ${s.action} — ${s.note}`);
  }

  if (!SEND) {
    console.log(
      "\nPreview only — nothing was sent. Set SEND=true (and the EXIT_DESK_* inputs) to deploy.\n" +
      "After deploying, set the sanctions oracle and configure fee assets, buyback limits and the\n" +
      "float through the timelock.\n"
    );
    return;
  }

  const { timelock, guardian, treasury, resurgeToken } = params.inputs;
  const priceToken = params.priceToken;
  const deployer = (await hre.ethers.getSigners())[0];

  log(`deployer: ${deployer.address} (gets no role)`);

  const Registry = await hre.ethers.getContractFactory("DeadTokenRegistry");
  const registry = await hre.upgrades.deployProxy(Registry, [timelock, guardian, forbidden], { kind: "uups" });
  await registry.waitForDeployment();
  log(`DeadTokenRegistry: ${await registry.getAddress()}`);

  const Vault = await hre.ethers.getContractFactory("DeskVault");
  const vault = await hre.upgrades.deployProxy(Vault, [timelock], { kind: "uups" });
  await vault.waitForDeployment();
  log(`DeskVault:         ${await vault.getAddress()}`);

  const Burner = await hre.ethers.getContractFactory("BuybackBurner");
  const burner = await hre.upgrades.deployProxy(
    Burner,
    [timelock, guardian, resurgeToken, treasury],
    { kind: "uups" }
  );
  await burner.waitForDeployment();
  log(`BuybackBurner:     ${await burner.getAddress()}`);

  const ExitDesk = await hre.ethers.getContractFactory("ExitDesk");
  const initParams = buildExitDeskInitParams(params, {
    registry: await registry.getAddress(),
    vault: await vault.getAddress(),
    buyback: await burner.getAddress(),
  });
  const desk = await hre.upgrades.deployProxy(ExitDesk, [initParams], { kind: "uups" });
  await desk.waitForDeployment();
  log(`ExitDesk:          ${await desk.getAddress()}`);

  // Assert the guarantee that is only as good as the forbidden list handed to the registry.
  for (const token of forbidden) {
    if (!(await registry.forbidden(token))) {
      throw new Error(`forbidden list did not take effect for ${token} — aborting`);
    }
  }
  log("forbidden list verified on-chain for every entry");

  // The deployer must hold nothing anywhere.
  const zeroRole = hre.ethers.ZeroHash;
  const checks = [
    ["DeadTokenRegistry", registry],
    ["DeskVault", vault],
    ["BuybackBurner", burner],
    ["ExitDesk", desk],
  ];
  for (const [label, contract] of checks) {
    if (await contract.hasRole(zeroRole, deployer.address)) {
      throw new Error(`${label}: deployer still holds DEFAULT_ADMIN_ROLE — aborting`);
    }
    const timelockRole = await contract.TIMELOCK_ROLE();
    if (await contract.hasRole(timelockRole, deployer.address)) {
      throw new Error(`${label}: deployer still holds TIMELOCK_ROLE — aborting`);
    }
    if (!(await contract.hasRole(timelockRole, timelock))) {
      throw new Error(`${label}: timelock does not hold TIMELOCK_ROLE — aborting`);
    }
  }
  log("role check verified: timelock holds every admin role, deployer holds none");

  // checkUpgrades.js can only protect these proxies if their OZ manifest is
  // present and committed. Fail closed rather than leave silent warnings.
  const manifestDir = path.join(__dirname, "..", "..", ".openzeppelin");
  const coverage = findManifestCovering(manifestDir, [
    { name: "DeadTokenRegistry", address: await registry.getAddress() },
    { name: "DeskVault", address: await vault.getAddress() },
    { name: "BuybackBurner", address: await burner.getAddress() },
    { name: "ExitDesk", address: await desk.getAddress() },
  ]);
  if (!coverage.ok) {
    throw new Error(
      `OpenZeppelin upgrade manifest does not cover all four exit-desk proxies: ${coverage.missing.join("; ")}. ` +
        "Keep .openzeppelin/ for this chain in the repo so scripts/checkUpgrades.js checks future upgrades, " +
        "or record baselines with scripts/recordStorageLayout.js before handoff."
    );
  }
  log(`upgrade coverage verified: .openzeppelin/${coverage.file} records all four exit-desk proxies`);

  console.log("\nDeployed. Remaining work is timelock-only (docs/exit-desk.md):");
  for (const step of buildTimelockFollowUps(params)) {
    console.log(`  - ${step}`);
  }
  console.log("");
}

main().catch((err) => {
  console.error(`[exitdesk] FAILED: ${err.message}`);
  process.exit(1);
});
