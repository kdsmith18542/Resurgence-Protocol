const hre = require("hardhat");

async function main() {
  const REGISTRY_ADDRESS = process.env.REGISTRY_ADDRESS || "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E"; // fresh hub
  const ORACLE_ADDRESS = process.env.ORACLE_ADDRESS || "0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc"; // rotated BaaLS EVM submitter (never 0x2016…a447)

  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY_ADDRESS);
  const role = await registry.DORMANCY_ORACLE_ROLE();
  const hasRole = await registry.hasRole(role, ORACLE_ADDRESS);

  console.log("Oracle address:", ORACLE_ADDRESS);
  console.log(`Has DORMANCY_ORACLE_ROLE on LegacyClaimRegistry (${REGISTRY_ADDRESS}):`, hasRole);

  const riskRole = await registry.RISK_MANAGER_ROLE();
  const timelockRole = await registry.TIMELOCK_ROLE();
  const adminRole = await registry.DEFAULT_ADMIN_ROLE();

  const deployer = (await hre.ethers.getSigners())[0].address;
  console.log("\nDeployer:", deployer);
  console.log("Deployer has TIMELOCK_ROLE:", await registry.hasRole(timelockRole, deployer));
  console.log("Deployer has DEFAULT_ADMIN_ROLE:", await registry.hasRole(adminRole, deployer));
}

main().catch(console.error);
