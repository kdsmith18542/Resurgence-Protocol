const hre = require("hardhat");

const RD_ADDRESS     = process.env.REWARD_DISTRIBUTOR_ADDRESS || "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8"; // fresh hub
const ORACLE_ADDRESS = process.env.ORACLE_ADDRESS || "0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc"; // rotated key

async function main() {
  const rd = await hre.ethers.getContractAt("RewardDistributor", RD_ADDRESS);
  const DORMANCY_ORACLE_ROLE = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("DORMANCY_ORACLE_ROLE"));
  const has = await rd.hasRole(DORMANCY_ORACLE_ROLE, ORACLE_ADDRESS);
  console.log("RewardDistributor:", RD_ADDRESS);
  console.log("Oracle (ChronoNode):", ORACLE_ADDRESS);
  console.log("DORMANCY_ORACLE_ROLE:", DORMANCY_ORACLE_ROLE);
  console.log("Has role:", has);
  if (has) console.log("✅ Role already granted — K.4 done.");
  else      console.log("❌ Role not yet granted — run governance proposal.");
}
main().catch(console.error);
