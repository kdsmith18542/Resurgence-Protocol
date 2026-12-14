// LEGACY v4 script: the addresses/flow below are from the retired v4 hub.
// Do not run against the fresh 2026-12-13 Arbitrum Sepolia hub. Use docs/testnet.md
// and deployments/resurgence-deployment-manifest-20261213T190000Z.json.
const hre = require("hardhat");

const TOKEN_ADDRESS = "0xa95D4aD543BCfCeee94CdF3F4CcFb3826280AfE0";

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const token = await hre.ethers.getContractAt("ResurgeToken", TOKEN_ADDRESS, deployer);

  const clock = await token.clock();
  const mode = await token.CLOCK_MODE();

  console.log("Token Clock:", clock.toString());
  console.log("Token Clock Mode:", mode);
}

main().catch(console.error);
