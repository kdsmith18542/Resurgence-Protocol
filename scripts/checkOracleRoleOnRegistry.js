const hre = require("hardhat");

async function main() {
  const REGISTRY_ADDRESS = "0xa7FacCdA878b7C25e445f239d44411E33dDf2D3F";
  const ORACLE_ADDRESS = "0x201624cBa366250D08bCdA95e6eF64151687A447"; // BaaLS EVM Submitter EOA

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
