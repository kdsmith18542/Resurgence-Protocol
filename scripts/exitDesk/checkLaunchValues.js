/**
 * Preflight: check the exit desk launch values against live chain state.
 *
 * docs/exit-desk-launch-values.md says to "check again before use" for the Arbitrum addresses,
 * and every USD amount in params.arbitrum.js assumes 6-decimal USDC. This reads the real chain and
 * verifies both, so a wrong address or a decimals mix-up is caught before anything is deployed.
 *
 * Read-only: no transactions, no state changes.
 *
 * Usage:
 *   npx hardhat run scripts/exitDesk/checkLaunchValues.js --network arbitrum
 *   EXIT_DESK_WETH=0x… EXIT_DESK_RESURGE_TOKEN=0x… EXIT_DESK_TIMELOCK=0x… \
 *   EXIT_DESK_GUARDIAN=0x… EXIT_DESK_TREASURY=0x… \
 *     npx hardhat run scripts/exitDesk/checkLaunchValues.js --network arbitrum
 */

const hre = require("hardhat");
const { evaluateLaunchValueChecks, CANONICAL } = require("../lib/exitDeskLaunchChecks");

const PARAMS_BY_CHAIN = { 42161: "../exitDesk/params.arbitrum" };

const ERC20_ABI = [
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];

const ROUTER_ABI = ["function factory() view returns (address)"];
const SANCTIONS_ABI = ["function isSanctioned(address) view returns (bool)"];

async function resolveToken(address) {
  if (!address || address === "none") return { hasCode: false };
  const code = await hre.ethers.provider.getCode(address);
  if (code === "0x") return { hasCode: false };
  const token = new hre.ethers.Contract(address, ERC20_ABI, hre.ethers.provider);
  const out = { hasCode: true };
  try {
    out.decimals = await token.decimals();
  } catch {
    /* not an ERC-20 or no decimals() */
  }
  try {
    out.symbol = await token.symbol();
  } catch {
    /* optional */
  }
  return out;
}

async function resolveCode(address) {
  if (!address || address === "none") return { hasCode: false };
  const code = await hre.ethers.provider.getCode(address);
  return { hasCode: code !== "0x" };
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  const paramsPath = PARAMS_BY_CHAIN[chainId];
  if (!paramsPath) {
    throw new Error(`No exit desk launch values for chain ${chainId} (${hre.network.name})`);
  }
  // eslint-disable-next-line global-require, import/no-dynamic-require
  const params = require(paramsPath);

  console.log(`[preflight] ${hre.network.name} (chain ${chainId})`);
  console.log(`[preflight] reading live state for ${params.priceToken}, ${params.usdcBridged}, router…`);

  const facts = {
    priceToken: await resolveToken(params.priceToken),
    usdcBridged: await resolveToken(params.usdcBridged),
    weth: await resolveToken(params.inputs?.weth),
    resurge: await resolveToken(params.inputs?.resurgeToken),
    router: await resolveCode(params.buyback?.swapRouter02),
    sanctions: params.inputs?.sanctionsList && params.inputs.sanctionsList !== "none"
      ? await (async () => {
          const code = await hre.ethers.provider.getCode(params.inputs.sanctionsList);
          if (code === "0x") return { hasCode: false, hasIsSanctioned: false };
          const probe = new hre.ethers.Contract(params.inputs.sanctionsList, SANCTIONS_ABI, hre.ethers.provider);
          let hasIsSanctioned = false;
          try {
            await probe.isSanctioned.staticCall("0x0000000000000000000000000000000000000001");
            hasIsSanctioned = true;
          } catch {
            hasIsSanctioned = false;
          }
          return { hasCode: true, hasIsSanctioned };
        })()
      : { hasCode: false, hasIsSanctioned: false },
    timelock: await resolveCode(params.inputs?.timelock),
    guardian: await resolveCode(params.inputs?.guardian),
    treasury: await resolveCode(params.inputs?.treasury),
  };

  // The router must really be Uniswap: ask it for the V3 factory.
  if (facts.router.hasCode) {
    try {
      const router = new hre.ethers.Contract(params.buyback.swapRouter02, ROUTER_ABI, hre.ethers.provider);
      facts.router.factory = await router.factory();
    } catch (err) {
      facts.router.factoryError = err?.shortMessage || err?.message;
    }
  }

  const canon = CANONICAL[chainId];
  if (canon) {
    console.log(`[preflight] canonical USDC ${canon.priceToken}`);
    console.log(`[preflight] canonical WETH ${canon.weth}`);
    console.log(`[preflight] live router factory ${facts.router.factory ?? facts.router.factoryError ?? "n/a"}`);
  }

  const { findings, ok, errors, warnings } = evaluateLaunchValueChecks(params, facts);

  console.log("\nChecks:");
  for (const f of findings) {
    const mark = f.ok ? "PASS" : f.severity === "error" ? "FAIL" : "WARN";
    console.log(`  [${mark}] ${f.id.padEnd(26)} ${f.message}`);
  }

  console.log(`\n${findings.length} checks: ${findings.filter((f) => f.ok).length} pass, ${errors} error(s), ${warnings} warning(s)`);
  if (!ok) {
    console.error("\n[preflight] refusing: fix the inputs or the launch values before deploying.\n");
    process.exit(1);
  }
  console.log("\n[preflight] launch values match live chain state.\n");
}

main().catch((err) => {
  console.error(`[preflight] FAILED: ${err.message}`);
  process.exit(1);
});
